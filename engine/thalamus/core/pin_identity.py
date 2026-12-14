"""THALAMUS core: immutable pin identity, LRU eviction preview, and response annotation (G97).

Extracted from vetka_live_03/src/thalamus/core/pin_identity.py (commit 790dcb183).
Class 1 (core) — pure stdlib + SQLite, zero external imports.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from . import pin_chain as _chain
from . import pin_soft_delete as _pin_soft

MAX_PINS_PER_ROLE = 5


def new_pin_id() -> str:
    return f"pin_{uuid.uuid4().hex[:12]}"


def _rows(db: Any, role_id: str) -> List[Dict[str, Any]]:
    cur = db.execute(
        "SELECT pin_id, task_id, pinned_at FROM task_pins WHERE role_id = ? "
        "AND unpinned_at IS NULL ORDER BY pinned_at DESC",
        (role_id,),
    ).fetchall()
    return [{"pin_id": r[0], "task_id": r[1], "pinned_at": r[2]} for r in cur]


def resolve(db: Any, role_id: str, task_id: str) -> Tuple[str, bool, Optional[str]]:
    """Return `(pin_id, replaced, previous_pinned_at)`.

    An active pin preserves its `pin_id` on re-pin; a previously unpinned row is
    archived to `task_pin_versions` and a fresh `pin_id` is minted.
    """
    _pin_soft.ensure_unpinned_at(db)
    row = db.execute(
        "SELECT pin_id, pinned_at FROM task_pins WHERE role_id = ? AND task_id = ? "
        "AND unpinned_at IS NULL",
        (role_id, task_id),
    ).fetchone()
    if row:
        return row[0], True, row[1]
    _pin_soft.archive_unpinned(db, role_id, task_id, datetime.now(timezone.utc).isoformat())
    return new_pin_id(), False, None


def to_evict(
    db: Any, role_id: str, incoming_task_id: str, keep: int = MAX_PINS_PER_ROLE
) -> List[Dict[str, Any]]:
    """Preview active pins that will be soft-evicted past `keep`."""
    return _chain.victims(db, role_id, incoming_task_id, keep)


def annotate(
    out: Dict[str, Any],
    db: Any,
    role_id: str,
    task_id: str,
    replaced: bool,
    previous_pinned_at: Optional[str],
    evicted: List[Dict[str, Any]],
) -> Dict[str, Any]:
    out["replaced"] = replaced
    if replaced:
        out["previous_pinned_at"] = previous_pinned_at
    gone = {e["pin_id"] for e in evicted}
    out["other_pins"] = [
        r for r in _rows(db, role_id) if r["task_id"] != task_id and r["pin_id"] not in gone
    ]
    if evicted:
        out["evicted"] = evicted
    return out


def removed(rows: List[Any]) -> List[Dict[str, Any]]:
    return [{"pin_id": r[0], "task_id": r[1], "pinned_at": r[2]} for r in rows]
