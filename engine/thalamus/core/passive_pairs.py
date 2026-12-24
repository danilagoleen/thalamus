"""THALAMUS core: passive calibration pairs (`passive_pairs` table & `extra.dedup_pair`).

Extracted from vetka_live_03 `src/thalamus/core/passive_votes.py` (Class 1 core,
stdlib-only). Records solver score distributions (including `< 0.50` misses) and
links pre-creation checks (`precheck_dedup`, `add_refused`) to subsequent task
creation (`tasks.extra.dedup_pair.prior`), plus `list -> claim` position attribution.

Architectural cleanup vs `vetka_live_03`: `ensure_schema()` creates `passive_pairs`
unconditionally without gating on `reflex_events` (Class 2 REFLEX telemetry lives
in its own pluggable module).
"""

from __future__ import annotations

import json
import logging
import re
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

logger = logging.getLogger(__name__)

ADOPT_WINDOW_H = 24
LIST_WINDOW_H = 6
KEEP_DAYS = 14
_MAX_LIST_IDS = 100

_LIST_BLOCKS = (
    ("tasks", "tasks"),
    ("mine", "my_tasks"),
    ("my_tasks", "my_tasks"),
    ("others", "other_tasks"),
    ("other_tasks", "other_tasks"),
)


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")


def _ago(*, hours: float = 0.0, days: float = 0.0) -> str:
    return (datetime.now(timezone.utc) - timedelta(hours=hours, days=days)).strftime(
        "%Y-%m-%dT%H:%M:%S.%f"
    )


def title_key(title: str) -> str:
    return " ".join(re.sub(r"[^\w\s]", " ", (title or "").lower()).split())


def _loads(raw: Any, default: Any) -> Any:
    try:
        val = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
    except (TypeError, ValueError):
        return default
    return val if isinstance(val, type(default)) else default


def ensure_schema(db: sqlite3.Connection) -> bool:
    """Idempotently create `passive_pairs` and its lookup index."""
    try:
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS passive_pairs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                kind TEXT NOT NULL,
                role TEXT DEFAULT '',
                task_id TEXT DEFAULT '',
                key TEXT DEFAULT '',
                payload TEXT DEFAULT '{}',
                ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now'))
            )
            """
        )
        db.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_passive_pairs_kind_role
            ON passive_pairs(kind, role, ts)
            """
        )
        db.commit()
        return True
    except Exception as exc:
        logger.warning("[THALAMUS] passive_pairs schema init failed: %s", exc)
        return False


def _prune(db: sqlite3.Connection, row_id: int) -> None:
    if row_id and row_id % 50 == 0:
        db.execute("DELETE FROM passive_pairs WHERE ts < ?", (_ago(days=KEEP_DAYS),))


def _put_pair(
    db: sqlite3.Connection,
    kind: str,
    role: str,
    task_id: str,
    key: str,
    payload: Dict[str, Any],
) -> int:
    ensure_schema(db)
    cur = db.execute(
        "INSERT INTO passive_pairs (kind, role, task_id, key, payload, ts) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (
            kind,
            role or "",
            task_id or "",
            key or "",
            json.dumps(payload, ensure_ascii=False),
            _now(),
        ),
    )
    _prune(db, cur.lastrowid or 0)
    db.commit()
    return cur.lastrowid or -1


def _merge_extra(board: Any, task_id: str, patch: Dict[str, Any]) -> bool:
    """Atomically patch `tasks.extra` without overwriting concurrent task updates."""
    db = board.db
    row = db.execute("SELECT extra FROM tasks WHERE id = ?", (task_id,)).fetchone()
    if row is None:
        return False
    extra = _loads(row[0] or "{}", {})
    extra.update(patch)
    with db:
        db.execute(
            "UPDATE tasks SET extra = ? WHERE id = ?",
            (json.dumps(extra, ensure_ascii=False), task_id),
        )
    cached = getattr(board, "tasks", {}).get(task_id)
    if isinstance(cached, dict):
        cached.update(patch)
    return True


def dedup_observation(
    board: Any,
    title: str,
    description: str,
    surface: str,
    *,
    exclude_task_id: Optional[str] = None,
    parent_task_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Capture what the dedup solver saw (including sub-threshold coverage buckets)."""
    from .dedup import (
        HARD_DEDUP_COVERAGE,
        SOFT_DEDUP_COVERAGE,
        dedup_ancestor_ids,
        recall_query_terms,
        term_coverage,
    )

    is_add = surface == "add"
    terms = recall_query_terms(title, description if is_add else "")
    if not terms:
        return None

    hits = board.search_fts(" OR ".join(terms), limit=24)
    excluded = dedup_ancestor_ids(board, parent_task_id) if is_add else set()
    scored: List[Dict[str, Any]] = []
    for h in hits or []:
        tid = h.get("task_id")
        if not tid or tid == exclude_task_id or tid in excluded:
            continue
        cand = board.get_task(tid) or {}
        scored.append(
            {
                "task_id": tid,
                "coverage": round(term_coverage(terms, str(cand.get("title") or "")), 3),
            }
        )
    scored.sort(key=lambda r: -r["coverage"])
    top = scored[0]["coverage"] if scored else 0.0
    decision = (
        "hard"
        if top >= HARD_DEDUP_COVERAGE
        else "soft"
        if top >= SOFT_DEDUP_COVERAGE
        else "none"
    )
    return {
        "v": 1,
        "surface": surface,
        "decision": decision,
        "top_coverage": top,
        "n_hits": len(scored),
        "shown": scored[:5],
        "thresholds": {"hard": HARD_DEDUP_COVERAGE, "soft": SOFT_DEDUP_COVERAGE},
        "ts": _now(),
    }


def adopt_dedup_seen(
    db: sqlite3.Connection,
    role: str,
    title: str,
    task_id: str,
) -> List[Dict[str, Any]]:
    """Link prior `dedup_seen` observations from the same author/title within 24 h."""
    ensure_schema(db)
    rows = db.execute(
        "SELECT id, payload FROM passive_pairs WHERE kind='dedup_seen' "
        "AND task_id='' AND role=? AND key=? AND ts >= ? ORDER BY id",
        (role or "", title_key(title), _ago(hours=ADOPT_WINDOW_H)),
    ).fetchall()
    adopted: List[Dict[str, Any]] = []
    for row_id, raw_payload in rows:
        parsed = _loads(raw_payload, {})
        adopted.append(
            {k: parsed.get(k) for k in ("surface", "decision", "top_coverage", "ts")}
        )
        db.execute("UPDATE passive_pairs SET task_id=? WHERE id=?", (task_id, row_id))
    if rows:
        db.commit()
    return adopted


def record_dedup_seen(
    board: Any,
    role: str,
    title: str,
    payload: Dict[str, Any],
) -> int:
    """Persist a pre-creation `dedup_seen` pair (from `precheck_dedup` or `add_refused`)."""
    return _put_pair(board.db, "dedup_seen", role, "", title_key(title), payload)


def record_add_dedup_pair(
    board: Any,
    *,
    task_id: str,
    role: str,
    title: str,
    description: str = "",
    force_create: bool = False,
    parent_task_id: Optional[str] = None,
) -> Dict[str, Any]:
    """Record `tasks.extra.dedup_pair` and adopt prior `dedup_seen` rows on task creation."""
    obs = dedup_observation(
        board,
        title,
        description,
        "add",
        exclude_task_id=task_id,
        parent_task_id=parent_task_id,
    )
    if obs is None:
        obs = {
            "v": 1,
            "surface": "add",
            "decision": "none",
            "top_coverage": 0.0,
            "n_hits": 0,
            "shown": [],
            "ts": _now(),
            "note": "no significant terms in title",
        }
    obs["force_create"] = bool(force_create)
    obs["prior"] = adopt_dedup_seen(board.db, role, title, task_id)
    _merge_extra(board, task_id, {"dedup_pair": obs})
    return obs


def record_list_issue(
    db: sqlite3.Connection,
    *,
    role: str,
    arguments: Dict[str, Any],
    result: Dict[str, Any],
) -> Optional[int]:
    rows: List[Dict[str, Any]] = []
    for key, block in _LIST_BLOCKS:
        for task in result.get(key) or []:
            rows.append({"id": task.get("id"), "block": block})
    rows = rows[:_MAX_LIST_IDS]
    if not role or not rows:
        return None
    return _put_pair(
        db,
        "list_issue",
        role,
        "",
        "",
        {
            "issue_id": uuid.uuid4().hex[:12],
            "filter_status": arguments.get("filter_status") or arguments.get("status"),
            "project_id": arguments.get("project_id"),
            "count": result.get("count"),
            "rows": rows,
        },
    )


def record_claim_source(board: Any, task_id: str, role: str) -> Dict[str, Any]:
    """Attribute a claimed task back to the most recent `list` view that showed it."""
    db = board.db
    ensure_schema(db)
    source: Dict[str, Any] = {
        "issue_id": None,
        "reason": f"no list output contained this task within {LIST_WINDOW_H}h",
    }
    rows = db.execute(
        "SELECT payload, ts FROM passive_pairs WHERE kind='list_issue' AND role=? "
        "AND ts >= ? ORDER BY id DESC",
        (role or "", _ago(hours=LIST_WINDOW_H)),
    ).fetchall()
    for raw_payload, ts in rows:
        parsed = _loads(raw_payload, {})
        ids = [x.get("id") for x in parsed.get("rows") or []]
        if task_id in ids:
            pos = ids.index(task_id)
            source = {
                "issue_id": parsed.get("issue_id"),
                "position": pos + 1,
                "block": parsed["rows"][pos].get("block"),
                "of": len(ids),
                "count": parsed.get("count"),
                "filter_status": parsed.get("filter_status"),
                "project_id": parsed.get("project_id"),
                "issued_at": ts,
            }
            break
    _merge_extra(board, task_id, {"claim_source": source})
    return source


def observe(
    board: Any,
    arguments: Dict[str, Any],
    result: Any,
    role: Optional[str] = None,
) -> None:
    """Single passive-observation hook for board door responses. Never raises."""
    try:
        if not isinstance(result, dict):
            return
        action = arguments.get("action")
        if action not in ("add", "precheck_dedup", "list", "claim"):
            return
        if not ensure_schema(board.db):
            return
        actor = role or ""
        title = str(arguments.get("title") or "")
        if action == "list" and result.get("success"):
            record_list_issue(board.db, role=actor, arguments=arguments, result=result)
        elif action == "claim" and result.get("success") and arguments.get("task_id"):
            record_claim_source(board, str(arguments["task_id"]), actor)
        elif action == "precheck_dedup" and result.get("success") and title.strip():
            # A role: query has no title text to compare; word: loses its prefix.
            text = (result.get("interpretation") or {}).get("text_query", title)
            obs = dedup_observation(board, text, "", "precheck") if text else None
            if obs:
                record_dedup_seen(board, actor, text, obs)
        elif action == "add" and not result.get("success") and result.get("duplicate_warning"):
            tasks = (result["duplicate_warning"] or {}).get("tasks") or []
            cov = [{"task_id": t.get("task_id"), "coverage": t.get("coverage")} for t in tasks]
            top = max([c["coverage"] or 0.0 for c in cov] or [0.0])
            record_dedup_seen(
                board,
                actor,
                title,
                {
                    "v": 1,
                    "surface": "add_refused",
                    "decision": "hard",
                    "top_coverage": top,
                    "n_hits": len(cov),
                    "shown": cov[:5],
                    "ts": _now(),
                },
            )
        elif action == "add" and result.get("success") and result.get("task_id"):
            record_add_dedup_pair(
                board,
                task_id=str(result["task_id"]),
                role=actor,
                title=title,
                description=str(arguments.get("description") or ""),
                force_create=bool(arguments.get("force_create")),
                parent_task_id=arguments.get("parent_task_id"),
            )
    except Exception as exc:
        logger.warning("[THALAMUS] passive_pairs.observe failed: %s", exc)


__all__ = [
    "ADOPT_WINDOW_H",
    "KEEP_DAYS",
    "LIST_WINDOW_H",
    "adopt_dedup_seen",
    "dedup_observation",
    "ensure_schema",
    "observe",
    "record_add_dedup_pair",
    "record_claim_source",
    "record_dedup_seen",
    "record_list_issue",
    "title_key",
]
