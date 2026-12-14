"""THALAMUS core: role pin history DAG (`task_pin_steps`) and `next_after` queue chains.

Extracted from vetka_live_03/src/thalamus/core/pin_chain.py (commit 790dcb183).
Class 1 (core) — pure stdlib + SQLite, zero external imports.
"""

from __future__ import annotations

import uuid
from typing import Any, Dict, List, Optional

from . import pin_soft_delete as _pin_soft
from .clock import now_utc_iso

__all__ = [
    "NEXT_AFTER",
    "KINDS",
    "record",
    "steps",
    "queue",
    "protected_task_ids",
    "victims",
    "current_pin_id",
    "pin_fields",
]

NEXT_AFTER = "next_after"
KINDS = frozenset({"pin", "unpin", "evict", "capsule_return"})
_CLOSED = ("done_main", "cancelled")

_DDL = (
    "CREATE TABLE IF NOT EXISTS task_pin_steps ("
    "step_id TEXT PRIMARY KEY, role_id TEXT NOT NULL, pin_id TEXT, task_id TEXT NOT NULL, "
    "prev_step_id TEXT, kind TEXT NOT NULL, reason TEXT, at TEXT NOT NULL)"
)
_DDL_INDEX = (
    "CREATE INDEX IF NOT EXISTS idx_task_pin_steps_role ON task_pin_steps(role_id, at)"
)


def current_pin_id(db: Any, role_id: str, task_id: str) -> str:
    """Return the active `pin_id` of `(role, task)`, or `''` if unpinned."""
    _pin_soft.ensure_unpinned_at(db)
    row = db.execute(
        "SELECT pin_id FROM task_pins WHERE role_id = ? AND task_id = ? AND unpinned_at IS NULL",
        (role_id, task_id),
    ).fetchone()
    return str(row[0]) if row else ""


def record(
    db: Any,
    role_id: str,
    task_id: str,
    kind: str,
    reason: str = "",
    pin_id: Optional[str] = None,
    at: Optional[str] = None,
) -> str:
    """Append one step to the role's pin history DAG and return `step_id`."""
    if kind not in KINDS:
        raise ValueError(f"pin step kind must be one of {sorted(KINDS)}, got {kind!r}")
    db.execute(_DDL)
    db.execute(_DDL_INDEX)
    prev = db.execute(
        "SELECT step_id FROM task_pin_steps WHERE role_id = ? ORDER BY at DESC, rowid DESC LIMIT 1",
        (role_id,),
    ).fetchone()
    step_id = f"step_{uuid.uuid4().hex[:12]}"
    pid = current_pin_id(db, role_id, task_id) if pin_id is None else str(pin_id)
    db.execute(
        "INSERT INTO task_pin_steps (step_id, role_id, pin_id, task_id, prev_step_id, kind, reason, at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (
            step_id,
            role_id,
            pid,
            task_id,
            prev[0] if prev else None,
            kind,
            str(reason or "")[:300],
            at or now_utc_iso(),
        ),
    )
    db.commit()
    return step_id


def steps(db: Any, role_id: str) -> List[Dict[str, Any]]:
    """Return the role's pin history oldest-first."""
    exists = db.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        ("task_pin_steps",),
    ).fetchone()
    if not exists:
        return []
    rows = db.execute(
        "SELECT step_id, pin_id, task_id, prev_step_id, kind, reason, at FROM task_pin_steps "
        "WHERE role_id = ? ORDER BY at, rowid",
        (role_id,),
    ).fetchall()
    return [
        {
            "step_id": r[0],
            "pin_id": r[1],
            "task_id": r[2],
            "prev_step_id": r[3],
            "kind": r[4],
            "reason": r[5],
            "at": r[6],
        }
        for r in rows
    ]


def queue(db: Any, head_task_id: str, limit: int = 50) -> List[str]:
    """Walk the `next_after` edge chain from `head_task_id` (cycle-safe)."""
    order = [head_task_id]
    seen = {head_task_id}
    cur = head_task_id
    while len(order) < limit:
        row = db.execute(
            "SELECT target_id FROM task_edges WHERE source_id = ? AND predicate = ? "
            "ORDER BY created_at, rowid LIMIT 1",
            (cur, NEXT_AFTER),
        ).fetchone()
        if not row or row[0] in seen:
            break
        cur = str(row[0])
        order.append(cur)
        seen.add(cur)
    return order


def pin_fields(db: Any, task_id: str) -> Dict[str, Any]:
    """Return `{'next_in_queue': [...]}` when `task_id` leads a `next_after` chain."""
    try:
        after = queue(db, task_id)[1:]
    except Exception:
        return {}
    return {"next_in_queue": after} if after else {}


def protected_task_ids(db: Any) -> set:
    """Open tasks participating in a `next_after` edge (shielded from LRU eviction)."""
    edges = db.execute(
        "SELECT source_id, target_id FROM task_edges WHERE predicate = ?", (NEXT_AFTER,)
    ).fetchall()
    ids = {str(x) for e in edges for x in e}
    if not ids:
        return set()
    marks = ",".join("?" * len(ids))
    rows = db.execute(
        f"SELECT id FROM tasks WHERE id IN ({marks}) AND status NOT IN (?, ?)",
        (*sorted(ids), *_CLOSED),
    ).fetchall()
    return {str(r[0]) for r in rows}


def victims(
    db: Any, role_id: str, exclude_task_id: str = "", keep: int = 5
) -> List[Dict[str, Any]]:
    """Active pins past the LRU cap of `keep`, excluding shielded `next_after` chains."""
    _pin_soft.ensure_unpinned_at(db)
    rows = db.execute(
        "SELECT pin_id, task_id, pinned_at FROM task_pins WHERE role_id = ? AND unpinned_at IS NULL "
        "ORDER BY pinned_at DESC",
        (role_id,),
    ).fetchall()
    live = [r for r in rows if r[1] != exclude_task_id]
    budget = keep - 1 if exclude_task_id else keep
    tail = live[max(budget, 0) :]
    shield = protected_task_ids(db)
    return [
        {"pin_id": r[0], "task_id": r[1], "pinned_at": r[2]}
        for r in tail
        if r[1] not in shield
    ]
