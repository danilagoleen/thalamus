"""THALAMUS core: anti-duplicate decision engine (`precheck_dedup`, hard dedup, Sentinel).

Extracted from vetka_live_03 `src/thalamus/core/add_door_checks.py` (Class 1 core,
stdlib-only). Exact decision logic is documented in `docs/ANTI_DUPLICATE_DECISION_LOGIC.md`.

Layers:
  1. Significant-term extraction (`recall_query_terms`) & corpus-independent
     `term_coverage` (G112).
  2. Hard dedup gate (`hard_dedup_check`, `HARD_DEDUP_COVERAGE = 0.75`).
  3. Soft dedup + semantic precheck (`precheck_dedup`, `SOFT_DEDUP_COVERAGE = 0.50`
     + SQLite/Qdrant cosine `>= 0.55` with automatic FTS5 zero-model fallback).
  4. Sentinel pre-creation gate (`sentinel_check`, `strong_twin_hold`,
     `sentinel_verdict_error`, `sentinel_hold_head`, `semantic_skip_note`).
"""

from __future__ import annotations

import json
import logging
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Set, Tuple

from . import embeddings as _emb
from . import sentinel_economy as _sent_eco
from .lineage_root import normalize_parent

logger = logging.getLogger(__name__)

# Calibrated thresholds (G112, G62.4, G184.8.17, tb_1794726090_44881_1)
HARD_DEDUP_COVERAGE = 0.75
SOFT_DEDUP_COVERAGE = 0.50

RECALL_LIMIT = 8
RECALL_MIN_TERM_LEN = 4
RECALL_MAX_TERMS = 12
RECALL_FTS_FETCH = 24

SENTINEL_MAX_SHOWN = 12
STRONG_TWIN_THRESHOLD = _emb.STRONG_TWIN_THRESHOLD
_STRONG_TWIN_LIMIT = 5

SENTINEL_OPEN_STATUSES = frozenset(
    {
        "pending",
        "queued",
        "claimed",
        "running",
        "done_worktree",
        "need_qa",
        "needs_fix",
    }
)
SENTINEL_EDGE_PREDICATES = frozenset(
    {
        "duplicate_of",
        "supersedes",
        "depends_on",
        "related_to",
        "regression_of",
    }
)

RECALL_STOPWORDS = frozenset(
    {
        # Russian function words (len >= 4)
        "после", "через", "чтобы", "когда", "может", "этого", "этом", "если",
        "была", "было", "были", "есть", "надо", "нужно", "только", "также",
        "более", "менее", "очень", "всех", "всего", "нет", "себя", "того",
        "которая", "который", "которые", "либо", "даже", "уже", "ещё", "еще",
        # English function words
        "with", "from", "that", "this", "have", "into", "when", "then", "than",
        "does", "must", "will", "should", "would", "there", "their", "which",
        "while", "been", "being", "not", "for", "and",
        # High-frequency board jargon
        "task", "tasks", "таск", "таска", "задача", "задачи", "задачу",
        "board", "борд", "борда",
    }
)

_NON_WORD_RE = re.compile(r"[^\w\s]")
_PRIORITY_TOKEN_RE = re.compile(r"[pр][0-9]")
_ARC_PREFIX_RE = re.compile(r"^G(\d+(?:\.\d+)*)\b")
_ID_SPLIT_RE = re.compile(r"[\s,;]+")


def term_coverage(query_terms: List[str], candidate_title: str) -> float:
    """Fraction of significant query terms present in `candidate_title` (0.0–1.0).

    Deterministic and corpus-independent (G112): identical titles score identically
    on 10 tasks and on 10,000 tasks. Never raises.
    """
    try:
        if not query_terms:
            return 0.0
        toks = set(_NON_WORD_RE.sub(" ", candidate_title or "").lower().split())
        hits = sum(1 for t in query_terms if str(t).lower() in toks)
        return hits / len(query_terms)
    except Exception:
        return 0.0


def recall_query_terms(title: str, description: str = "") -> List[str]:
    """Extract significant subject terms for FTS5 OR-queries and coverage scoring.

    Rules:
      * drop stopwords, pure digits, and priority tags (`P0`..`P9` / Cyrillic `Р0`..`Р9`);
      * keep words of length >= 4, OR mixed alpha+digit identifiers (e.g. `G94`, `UI5`);
      * harvest description[:300] ONLY if title yielded fewer than 4 unique terms;
      * cap at `RECALL_MAX_TERMS` (12).
    """

    def _harvest(text: str) -> List[str]:
        out: List[str] = []
        for raw in _NON_WORD_RE.sub(" ", text or "").split():
            low = raw.lower()
            if low in RECALL_STOPWORDS:
                continue
            if low.isdigit():
                continue
            if _PRIORITY_TOKEN_RE.fullmatch(low):
                continue
            has_digit = any(ch.isdigit() for ch in low)
            has_alpha = any(ch.isalpha() for ch in low)
            if len(low) < RECALL_MIN_TERM_LEN and not (has_digit and has_alpha):
                continue
            out.append(low)
        return out

    terms: List[str] = []
    seen = set()
    for term in _harvest(title):
        if term not in seen:
            seen.add(term)
            terms.append(term)
    if len(terms) < 4:
        for term in _harvest((description or "")[:300]):
            if term not in seen:
                seen.add(term)
                terms.append(term)
            if len(terms) >= RECALL_MAX_TERMS:
                break
    return terms[:RECALL_MAX_TERMS]


def soft_dedup_lookup(
    board: Any,
    title: str,
    *,
    exclude_task_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """FTS5 OR-prefetch over significant terms gated by `SOFT_DEDUP_COVERAGE` (0.50)."""
    try:
        terms = recall_query_terms(title, "")
        if not terms:
            return []
        fts_hits = board.search_fts(" OR ".join(terms), limit=24)
        out: List[Dict[str, Any]] = []
        for h in fts_hits or []:
            tid = h.get("task_id")
            if not tid or tid == exclude_task_id:
                continue
            try:
                cand = board.get_task(tid) or {}
                cov = term_coverage(terms, str(cand.get("title") or ""))
            except Exception:
                continue
            if cov >= SOFT_DEDUP_COVERAGE:
                out.append(
                    {
                        "task_id": tid,
                        "snippet": str(h.get("snippet") or "")[:120],
                        "coverage": round(cov, 3),
                        "rank": h.get("rank"),
                    }
                )
        out.sort(key=lambda r: (-r["coverage"], r["rank"] if r["rank"] is not None else 0.0))
        return out
    except Exception:
        return []


def dedup_ancestor_ids(board: Any, parent_task_id: Optional[str]) -> Set[str]:
    """The declared arc: a child is not a duplicate of its own parent chain."""
    parent_id = normalize_parent(parent_task_id)
    if not parent_id:
        return set()
    excluded = {parent_id}
    try:
        excluded.update(a["id"] for a in board.get_ancestors(parent_id))
    except Exception as exc:
        logger.warning("Dedup could not read ancestors of %s: %s", parent_id, exc)
    return excluded


def hard_dedup_check(
    board: Any,
    title: str,
    description: str = "",
    *,
    parent_task_id: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Hard duplicate gate for `add` (`HARD_DEDUP_COVERAGE = 0.75`, corpus-independent).

    Prefetches via FTS5 OR-query over significant terms (limit 24) and checks
    `term_coverage >= 0.75`. Returns top 5 strong duplicates sorted by
    `(-coverage, bm25_rank)`. Never raises.
    """
    try:
        terms = recall_query_terms(title, description)
        if not terms:
            return []

        candidates: Dict[str, Dict[str, Any]] = {}
        try:
            fts_hits = board.search_fts(" OR ".join(terms), limit=24)
            excluded = dedup_ancestor_ids(board, parent_task_id)
            for h in fts_hits or []:
                tid = h.get("task_id")
                if not tid or tid in excluded:
                    continue
                try:
                    cand = board.get_task(tid) or {}
                except Exception:
                    continue
                cov = term_coverage(terms, str(cand.get("title") or ""))
                if cov >= HARD_DEDUP_COVERAGE:
                    candidates[tid] = {
                        "task_id": tid,
                        "snippet": str(h.get("snippet") or "")[:120],
                        "coverage": round(cov, 3),
                        "bm25_rank": h.get("rank"),
                        "cosine_score": None,
                    }
        except Exception:
            pass

        if not candidates:
            return []

        results = list(candidates.values())
        results.sort(
            key=lambda x: (
                -(x["coverage"] or 0.0),
                x["bm25_rank"] if x["bm25_rank"] is not None else 0.0,
            )
        )
        return results[:5]
    except Exception:
        return []


def recall_for_new_task(
    board: Any,
    title: str,
    description: str = "",
    *,
    exclude_task_id: Optional[str] = None,
    limit: int = RECALL_LIMIT,
    context: str = "created",
) -> Dict[str, Any]:
    """Read-only ranked recall ("what the board already knows") for `add` and Sentinel hold."""
    try:
        terms = recall_query_terms(title, description)
        if not terms:
            return {}
        query = " OR ".join(terms)
        hits = _emb.recall_hits(
            board,
            query,
            title,
            fetch=RECALL_FTS_FETCH,
            exclude_task_id=exclude_task_id,
        )
        if not hits:
            return {}

        now = datetime.now(timezone.utc)
        rows: List[Dict[str, Any]] = []
        for hit in hits:
            tid = hit.get("task_id")
            if not tid or tid == exclude_task_id:
                continue
            try:
                task = board.get_task(tid)
            except Exception:
                task = None
            if not task:
                continue
            created = str(task.get("created_at") or "")[:19]
            age_days = None
            if created:
                try:
                    dt = datetime.fromisoformat(created)
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=timezone.utc)
                    age_days = max(0, (now - dt).days)
                except Exception:
                    age_days = None
            rows.append(
                {
                    "task_id": tid,
                    "title": str(task.get("title") or "")[:140],
                    "status": str(task.get("status") or ""),
                    "created": created[:10],
                    "age_days": age_days,
                    "rank": hit.get("rank"),
                    **({"score": hit["score"]} if hit.get("score") is not None else {}),
                }
            )
            if len(rows) >= limit:
                break
        if not rows:
            return {}

        if context == "hold":
            message = (
                f"Board already knows {len(rows)} related record(s) (ordered by relevance; "
                "status and age shown per row). Pre-creation hold: task NOT created yet. "
                "If a row already covers your work, claim it or pass it as parent_task_id."
            )
        else:
            message = (
                f"Board already knows {len(rows)} related record(s) (ordered by relevance; "
                "status and age shown per row). Context only: task was created. "
                "If a row overlaps, link it or pass it as parent_task_id."
            )
        return {"message": message, "query": query, "tasks": rows}
    except Exception:
        return {}


def sentinel_arc_of(
    board: Any,
    title: str,
    parent_task_id: Optional[str],
) -> Optional[Dict[str, str]]:
    """Resolve the arc for a candidate task via explicit `parent_task_id` or `^G<N>` title prefix."""
    try:
        if parent_task_id:
            try:
                parent = board.get_task(parent_task_id)
            except Exception:
                parent = None
            if parent:
                return {
                    "arc_id": str(parent_task_id),
                    "arc_title": str(parent.get("title") or "")[:140],
                    "via": "parent",
                }
        match = _ARC_PREFIX_RE.match((title or "").strip())
        if not match:
            return None
        parts = match.group(1).split(".")
        for i in range(len(parts), 0, -1):
            prefix = "G" + ".".join(parts[:i])
            try:
                rows = board.db.execute(
                    "SELECT id, title FROM tasks WHERE title GLOB ? "
                    "ORDER BY created_at LIMIT 1",
                    (prefix + " *",),
                ).fetchall()
            except Exception:
                continue
            if rows:
                return {
                    "arc_id": str(rows[0][0]),
                    "arc_title": str(rows[0][1] or "")[:140],
                    "via": "title",
                }
        return None
    except Exception:
        return None


def sentinel_open_children(
    board: Any,
    arc_id: str,
    title: str = "",
    description: str = "",
) -> List[Dict[str, Any]]:
    """Return open children of `arc_id`, stably sorted by `term_coverage` desc."""
    try:
        briefs = board.get_subtasks(arc_id)
    except Exception:
        return []
    try:
        terms = recall_query_terms(title or "", description or "")
    except Exception:
        terms = []

    out: List[Dict[str, Any]] = []
    for brief in briefs or []:
        if str(brief.get("status") or "") not in SENTINEL_OPEN_STATUSES:
            continue
        holder = None
        try:
            full = board.get_task(brief.get("id"))
            holder = (full or {}).get("assigned_to") or None
        except Exception:
            holder = None
        close = term_coverage(terms, str(brief.get("title") or "")) if terms else 0.0
        out.append(
            {
                "task_id": str(brief.get("id")),
                "title": str(brief.get("title") or "")[:140],
                "status": str(brief.get("status") or ""),
                "assigned_to": holder,
                "_closeness": round(close, 3),
            }
        )
    out.sort(key=lambda item: -item.pop("_closeness"))
    return out


def coerce_id_list(value: Any) -> List[str]:
    """Coerce list / JSON list string / comma-or-space delimited IDs into `List[str]`."""
    if value is None:
        return []
    if isinstance(value, list):
        return [str(v) for v in value]
    if isinstance(value, str):
        s = value.strip()
        if not s:
            return []
        try:
            parsed = json.loads(s)
            if isinstance(parsed, list):
                return [str(v) for v in parsed]
        except Exception:
            pass
        return [p for p in _ID_SPLIT_RE.split(s) if p]
    return []


def strong_twin_hold(
    board: Any,
    title: str,
    description: str = "",
    *,
    diagnostics: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    """Sentinel check for tasks WITHOUT an arc: hold only on strong semantic twin (`>= 0.90`).

    Fail-open with explicit diagnostics: when no embedding provider is configured or the
    embedder fails, returns `None` and sets `diagnostics['semantic']` to the exact status.
    """
    del description
    diag = diagnostics if diagnostics is not None else {}
    try:
        sem = _emb.semantic_search(
            board,
            title,
            limit=_STRONG_TWIN_LIMIT,
            exclude_task_id=None,
            min_score=STRONG_TWIN_THRESHOLD,
            fallback_to_fts=False,  # Never promote lexical fallback into a 0.90 semantic-twin hold
        )
    except Exception:
        sem = {"status": "error", "rows": []}

    status = str((sem or {}).get("status") or "error")
    diag["semantic"] = status
    if status != "ok":
        return None

    twins = [
        r
        for r in (sem.get("rows") or [])
        if float(r.get("score") or 0.0) >= STRONG_TWIN_THRESHOLD
    ]
    if not twins:
        return None
    top = twins[0]
    ids = [str(r.get("task_id")) for r in twins]
    return {
        "arc": {
            "arc_id": ids[0],
            "arc_title": str(top.get("title") or "")[:140],
            "via": "semantic_twin",
        },
        "open_children": [],
        "truncated": False,
        "hidden_count": 0,
        "recall": {},
        "presented_ids": ids,
        "required_ids": ids,
        "auto_seen": [],
        "reason": f"strong twin {top.get('task_id')} cos={float(top.get('score')):.2f}",
    }


def sentinel_hold_head(sentinel_info: Dict[str, Any], verdict_err: str = "") -> str:
    """Format the leading error message for a `SENTINEL_HOLD` refusal."""
    arc = (sentinel_info or {}).get("arc") or {}
    if arc.get("via") == "semantic_twin":
        head = (
            f"SENTINEL_HOLD: strong semantic twin — {sentinel_info.get('reason', '')}. "
            "Task not created; review the twin first. "
        )
    else:
        head = (
            f"SENTINEL_HOLD: task in arc '{str(arc.get('arc_title') or '')[:80]}' "
            "not created — review what the board already knows first. "
        )
    return head + (verdict_err or "")


def semantic_skip_note(diagnostics: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Return loud `semantic_check` note whenever semantic twin check was skipped."""
    status = (diagnostics or {}).get("semantic")
    if status not in ("no_provider", "embed_failed", "error"):
        return None
    return {
        "status": status,
        "note": (
            "semantic duplicate check skipped (embedding provider unavailable): "
            "only lexical matching was performed"
        ),
    }


def sentinel_check(
    board: Any,
    title: str,
    description: str = "",
    *,
    parent_task_id: Optional[str] = None,
    author: Optional[str] = None,
    diagnostics: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    """Run Sentinel pre-creation check. Returns hold payload or `None` (no friction)."""
    try:
        arc = sentinel_arc_of(board, title, parent_task_id)
        if not arc:
            return strong_twin_hold(board, title, description or "", diagnostics=diagnostics)

        kids = sentinel_open_children(board, arc["arc_id"], title, description or "")
        recall = recall_for_new_task(board, title, description or "", context="hold")
        rec_rows = (recall or {}).get("tasks", []) if recall else []
        if not kids and not rec_rows:
            return None

        shown = kids[:SENTINEL_MAX_SHOWN]
        hidden = len(kids) - len(shown)
        open_rec = _sent_eco.same_project_open(
            board, rec_rows, arc["arc_id"], SENTINEL_OPEN_STATUSES
        )

        required: List[str] = []
        for k in shown:
            if k["task_id"] not in required:
                required.append(k["task_id"])
        for r in open_rec:
            tid = r.get("task_id")
            if tid and tid not in required:
                required.append(tid)

        required, auto_seen = _sent_eco.split_auto_seen(
            board, required, author, parent_task_id
        )
        presented = list(required)
        presented.extend(a for a in auto_seen if a not in presented)
        for r in rec_rows:
            tid = r.get("task_id")
            if tid and tid not in presented:
                presented.append(tid)

        return {
            "arc": arc,
            "open_children": shown,
            "truncated": bool(hidden),
            "hidden_count": hidden,
            "recall": recall or {},
            "presented_ids": presented,
            "required_ids": required,
            "auto_seen": auto_seen,
            "hold_token": _sent_eco.mint_hold_token(
                required, arc["arc_id"], title, description or ""
            ),
        }
    except Exception:
        return None


def sentinel_verdict_error(
    board: Any,
    arguments: Dict[str, Any],
    required_ids: List[str],
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """Validate author's Sentinel retry verdict: returns `(verdict_dict, None)` or `(None, error)`."""
    try:
        args = _sent_eco.with_token_seen(arguments, required_ids)
        seen = coerce_id_list(args.get("seen"))
        seen_set = set(seen)
        missing = [str(rid) for rid in (required_ids or []) if str(rid) not in seen_set]
        if missing:
            return None, (
                "SENTINEL: caller did not acknowledge all required IDs — missing from seen: "
                + ", ".join(missing[:12])
                + ". Retry with complete seen or hold_token."
            )

        narrowed = args.get("narrowed") or ""
        new_reason = args.get("new") or ""
        linked_raw = args.get("linked") or []
        if isinstance(linked_raw, str):
            try:
                parsed = json.loads(linked_raw.strip())
                linked = parsed if isinstance(parsed, list) else []
            except Exception:
                linked = []
        else:
            linked = linked_raw

        voices = sum(
            [
                1 if str(narrowed).strip() else 0,
                1 if str(new_reason).strip() else 0,
                1 if linked else 0,
            ]
        )
        if voices == 0:
            return None, (
                "SENTINEL: explicit verdict required — supply exactly one of "
                "narrowed=<scope>, linked=[{task_id, predicate}], or new=<reason> "
                "alongside seen/hold_token."
            )
        if voices > 1:
            return None, (
                "SENTINEL: verdict must be exactly one of narrowed, linked, or new — "
                "never a mixture."
            )

        if linked:
            if not isinstance(linked, list):
                return None, "SENTINEL: linked must be a list of {task_id, predicate}."
            allowed = getattr(board, "TASK_EDGE_PREDICATES", SENTINEL_EDGE_PREDICATES)
            for edge in linked:
                if not isinstance(edge, dict) or not edge.get("task_id"):
                    return None, "SENTINEL: each linked item must be {task_id, predicate}."
                pred = edge.get("predicate")
                if pred not in allowed:
                    return None, (
                        f"SENTINEL: unknown predicate '{pred}'. Allowed: {sorted(allowed)}."
                    )
                try:
                    tgt = board.get_task(edge["task_id"])
                except Exception:
                    tgt = None
                if not tgt:
                    return None, f"SENTINEL: linked target task not found: {edge['task_id']}."
            return {
                "verdict": "linked",
                "text": "",
                "seen": list(seen),
                "edges": [
                    {"task_id": str(e["task_id"]), "predicate": e["predicate"]}
                    for e in linked
                ],
            }, None

        if str(narrowed).strip():
            return {
                "verdict": "narrowed",
                "text": str(narrowed).strip()[:2000],
                "seen": list(seen),
                "edges": [],
            }, None

        return {
            "verdict": "new",
            "text": str(new_reason).strip()[:2000],
            "seen": list(seen),
            "edges": [],
        }, None
    except Exception as exc:
        return None, f"SENTINEL: verdict validation failed: {exc}."


def precheck_dedup(
    board: Any,
    title: str,
    *,
    project_id: Optional[str] = None,
    limit: int = 8,
    min_semantic_score: float = _emb.SEMANTIC_SEARCH_MIN_SCORE_RAW,
) -> Dict[str, Any]:
    """Read-only duplicate precheck combining FTS5 term coverage + semantic/FTS5 fallback."""
    if not title or not title.strip():
        return {"success": False, "error": "title is required for precheck_dedup"}

    dupes: List[Dict[str, Any]] = [
        dict(d, match_type="keyword") for d in soft_dedup_lookup(board, title)
    ]
    seen_ids = {d["task_id"] for d in dupes}

    sem_diag: Dict[str, Any] = {}
    sem = _emb.semantic_search(
        board,
        title,
        limit=5,
        filter_project_id=project_id,
        min_score=min_semantic_score,
        fallback_to_fts=True,
        diagnostics=sem_diag,
    )
    for row in sem.get("rows") or []:
        tid = row["task_id"]
        if tid not in seen_ids:
            dupes.append(
                {
                    "task_id": tid,
                    "snippet": str(row.get("title") or "")[:120],
                    "score": row.get("score"),
                    "match_type": row.get("match_type") or "semantic",
                }
            )
            seen_ids.add(tid)

    if dupes:
        mode_desc = (
            "keyword + semantic"
            if sem.get("mode") == "semantic"
            else "keyword + fts5_fallback"
        )
        return {
            "success": True,
            "mode": sem.get("mode"),
            "semantic": sem_diag,
            "possible_duplicates": {
                "message": (
                    f"PRECHECK_DEDUP: {len(dupes)} similar existing task(s) found "
                    f"({mode_desc}). Consider claiming an existing task or passing "
                    "its id as parent_task_id."
                ),
                "tasks": dupes[:limit],
            },
        }
    return {
        "success": True,
        "mode": sem.get("mode"),
        "semantic": sem_diag,
        "possible_duplicates": None,
        "message": "PRECHECK_DEDUP: no similar existing tasks found — safe to create.",
    }


__all__ = [
    "dedup_ancestor_ids",
    "HARD_DEDUP_COVERAGE",
    "RECALL_FTS_FETCH",
    "RECALL_LIMIT",
    "RECALL_MAX_TERMS",
    "RECALL_MIN_TERM_LEN",
    "RECALL_STOPWORDS",
    "SENTINEL_EDGE_PREDICATES",
    "SENTINEL_MAX_SHOWN",
    "SENTINEL_OPEN_STATUSES",
    "SOFT_DEDUP_COVERAGE",
    "STRONG_TWIN_THRESHOLD",
    "coerce_id_list",
    "hard_dedup_check",
    "precheck_dedup",
    "recall_for_new_task",
    "recall_query_terms",
    "semantic_skip_note",
    "sentinel_arc_of",
    "sentinel_check",
    "sentinel_hold_head",
    "sentinel_open_children",
    "sentinel_verdict_error",
    "soft_dedup_lookup",
    "strong_twin_hold",
    "term_coverage",
]
