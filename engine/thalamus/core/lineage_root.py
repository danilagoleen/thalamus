"""THALAMUS core: explicit root spelling and parent existence validation on add/update.

Extracted from vetka_live_03/src/thalamus/core/lineage_root.py (commit 790dcb183).
Class 1 (core) — pure stdlib, zero external imports.
"""

from __future__ import annotations

from typing import Any, Dict, Optional

ROOT_SPELLINGS = frozenset({"", '""', "''", "none", "null", "root"})


def normalize_parent(value: Any) -> Optional[str]:
    """Return None when omitted, '' for an explicit root, or the stripped parent ID."""
    if value is None:
        return None
    raw = str(value).strip()
    if raw.lower() in ROOT_SPELLINGS:
        return ""
    return raw


def is_explicit_root(value: Any) -> bool:
    """True when the caller intentionally asked for a root task with no parent."""
    return normalize_parent(value) == ""


def require_existing_parent(board: Any, parent_id: Optional[str]) -> None:
    """Reject an unknown parent_task_id against persisted SQLite rows."""
    if (
        parent_id
        and board.db.execute(
            "SELECT 1 FROM tasks WHERE id = ?", (parent_id,)
        ).fetchone()
        is None
    ):
        raise ValueError(
            f"parent_task_id={parent_id!r} does not name an existing task"
        )


def normalize_update(board: Any, updates: Dict[str, Any]) -> None:
    """Normalize and validate a requested parent_task_id update before mutation."""
    if "parent_task_id" in updates:
        parent_id = normalize_parent(updates["parent_task_id"]) or ""
        require_existing_parent(board, parent_id)
        updates["parent_task_id"] = parent_id


def extra(raw_parent: Any, resolved_parent: Optional[str]) -> Dict[str, str]:
    """Record the lineage resolution mode in the task's `created` history event."""
    if raw_parent is None:
        mode = "inferred" if resolved_parent else "unset"
    elif is_explicit_root(raw_parent):
        mode = "root"
    else:
        mode = "explicit"
    return {"lineage_mode": mode}


def answer(board: Any, task_id: str) -> Dict[str, Any]:
    """Read back the lineage summary block for an `add` response."""
    task = board.get_task(task_id) or {}
    created = next(
        (e for e in task.get("status_history") or [] if e.get("event") == "created"),
        {},
    )
    info = created.get("extra") or {}
    if info.get("lineage_mode") == "root":
        return {"lineage": {"parent_task_id": "", "root": True}}
    if info.get("lineage_mode") == "inferred":
        return {
            "lineage": {
                "parent_task_id": info.get("parent_task_id") or "",
                "inferred": True,
                "inherited": list(info.get("lineage_inherited") or []),
            }
        }
    return {}
