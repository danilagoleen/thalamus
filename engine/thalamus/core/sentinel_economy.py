"""THALAMUS core: Sentinel economy helpers (auto-seen, compact hold tokens, project filter).

Extracted from vetka_live_03 `src/thalamus/core/sentinel_economy.py` (Class 1 core,
stdlib-only). Preserves full Sentinel strictness (an explicit author verdict is still
required) while removing repetitive token overhead:
  (a) `split_auto_seen`: explicit parent, author's fresh tasks (<= 30 min), author's own
      arc siblings, and `[DEBRIEF]` observation records move from `required_ids` to
      `auto_seen` (still presented, not required to enumerate).
  (b) `mint_hold_token` / `read_hold_token` / `with_token_seen`: compact base64url JSON
      token bound to the normalized `(title, description)` SHA-256 fingerprint and
      intersected with fresh `required_ids` on retry.
  (c) `same_project_open`: cross-project open recall rows stay visible with a
      `reference_only` note instead of bloating `required_ids`.
"""

from __future__ import annotations

import base64
import hashlib
import json
from datetime import datetime, timezone
from typing import Any, Dict, Iterable, List, Optional, Tuple

OWN_FRESH_MINUTES = 30


def _parse_created(value: object) -> Optional[datetime]:
    try:
        dt = datetime.fromisoformat(str(value))
    except (ValueError, TypeError):
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _is_fresh(created: object, window_min: int, now: datetime) -> bool:
    dt = _parse_created(created)
    if dt is None:
        return False
    try:
        return 0 <= (now - dt).total_seconds() <= window_min * 60
    except Exception:
        return False


def _is_arc_sibling(task: Dict[str, Any], parent_id: str) -> bool:
    """True when `task` shares the caller's explicit `parent_task_id`."""
    return bool(parent_id) and str(task.get("parent_task_id") or "").strip() == parent_id


def _is_debrief(task: Dict[str, Any]) -> bool:
    """Observation records (`[DEBRIEF]` or tag `debrief`) are never open-work duplicates."""
    if str(task.get("title") or "").lstrip().upper().startswith("[DEBRIEF]"):
        return True
    tags = task.get("tags") or []
    if isinstance(tags, str):
        tags = [tags]
    return any(str(t).strip().lower() == "debrief" for t in tags)


def split_auto_seen(
    board: Any,
    required_ids: Optional[Iterable[Any]],
    author: object,
    parent_id: object = None,
    window_min: int = OWN_FRESH_MINUTES,
) -> Tuple[List[str], List[str]]:
    """Partition `required_ids` into `(still_required, auto_seen)`.

    Fail-closed on doubt: unknown authors or unreadable tasks stay in `still_required`.
    Explicit `parent_id` is always auto-seen; title-inferred arcs are NOT passed here.
    """
    req = [str(r) for r in (required_ids or []) if str(r).strip()]
    parent = str(parent_id or "").strip()
    auto_seed = [parent] if parent and parent in req else []
    req = [r for r in req if r != parent]
    author_str = str(author or "").strip()
    if not req or not author_str or author_str.lower() == "unknown":
        return req, auto_seed
    try:
        now = datetime.now(timezone.utc)
    except Exception:
        return req, []

    kept: List[str] = []
    auto: List[str] = list(auto_seed)
    for rid in req:
        try:
            task = board.get_task(rid) or {}
        except Exception:
            task = {}
        mine = str(task.get("created_by") or "").strip() == author_str
        if (
            (mine and _is_fresh(task.get("created_at"), window_min, now))
            or (mine and _is_arc_sibling(task, parent))
            or _is_debrief(task)
        ):
            auto.append(rid)
        else:
            kept.append(rid)
    return kept, auto


def _norm(value: object) -> str:
    """Collapse whitespace so transport trimming between hold and retry keeps the fingerprint."""
    return " ".join(str(value or "").split())


def _fingerprint(title: object, description: object) -> str:
    body = f"{_norm(title)}\n{_norm(description)}".encode("utf-8", "replace")
    return hashlib.sha256(body).hexdigest()[:16]


def mint_hold_token(
    required_ids: Optional[Iterable[Any]],
    arc_id: object,
    title: object,
    description: object,
) -> str:
    """Encode a compact retry token for Sentinel holds. Never raises."""
    try:
        payload = {
            "v": 1,
            "req": [str(r) for r in (required_ids or [])],
            "arc": str(arc_id or ""),
            "fp": _fingerprint(title, description),
        }
        return base64.urlsafe_b64encode(
            json.dumps(payload, separators=(",", ":")).encode("utf-8")
        ).decode("ascii")
    except Exception:
        return ""


def read_hold_token(
    token: object,
    title: object,
    description: object,
    arc_id: object,
) -> Optional[List[str]]:
    """Decode and verify a hold token against `(title, description, arc_id)`."""
    try:
        if not isinstance(token, str) or not token.strip():
            return None
        payload = json.loads(base64.urlsafe_b64decode(token.strip().encode("ascii")))
        if not isinstance(payload, dict) or payload.get("v") != 1:
            return None
        if str(payload.get("arc") or "") != str(arc_id or ""):
            return None
        if str(payload.get("fp") or "") != _fingerprint(title, description):
            return None
        req = payload.get("req")
        if not isinstance(req, list):
            return None
        return [str(r) for r in req if str(r).strip()]
    except Exception:
        return None


def with_token_seen(
    arguments: Dict[str, Any],
    required_ids: Optional[Iterable[Any]],
) -> Dict[str, Any]:
    """Expand a valid `hold_token` into `arguments['seen']`, intersected with fresh `required_ids`."""
    try:
        if not isinstance(arguments, dict):
            return arguments
        tok = arguments.get("hold_token")
        if not isinstance(tok, str) or not tok.strip():
            return arguments
        payload = json.loads(base64.urlsafe_b64decode(tok.strip().encode("ascii")))
        if not isinstance(payload, dict) or payload.get("v") != 1:
            return arguments
        if str(payload.get("fp") or "") != _fingerprint(
            arguments.get("title"), arguments.get("description")
        ):
            return arguments
        fresh = {str(r) for r in (required_ids or []) if str(r).strip()}
        req = [str(r) for r in (payload.get("req") or []) if str(r).strip()]
        hit = [r for r in req if r in fresh]
        out = dict(arguments)
        out["seen"] = hit or req
        return out
    except Exception:
        return arguments


def same_project_open(
    board: Any,
    rows: Optional[Iterable[Any]],
    arc_id: object,
    open_statuses: Iterable[str],
) -> List[Dict[str, Any]]:
    """Filter open recall rows to the arc's project; mark other projects `reference_only`."""
    open_set = set(open_statuses)
    all_rows = [r for r in (rows or []) if isinstance(r, dict)]
    try:
        arc = board.get_task(str(arc_id or "")) or {}
        proj = str(arc.get("project_id") or "").strip().lower()
    except Exception:
        proj = ""

    out: List[Dict[str, Any]] = []
    for row in all_rows:
        if str(row.get("status") or "") not in open_set:
            continue
        if proj:
            try:
                rp = str((board.get_task(row.get("task_id")) or {}).get("project_id") or "").strip()
            except Exception:
                rp = ""
            if rp and rp.lower() != proj:
                row["reference_only"] = (
                    f"different project ({rp}): shown for reference, not required in seen"
                )
                continue
        out.append(row)
    return out


__all__ = [
    "OWN_FRESH_MINUTES",
    "mint_hold_token",
    "read_hold_token",
    "same_project_open",
    "split_auto_seen",
    "with_token_seen",
]
