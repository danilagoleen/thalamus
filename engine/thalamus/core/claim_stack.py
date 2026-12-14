"""THALAMUS core: single-claim and descendant claim-stack enforcement.

Extracted from vetka_live_03/src/thalamus/core/claim_stack.py (commit 790dcb183).
Class 1 (core) — pure stdlib, zero external imports.

Rule (MARKER_208.SINGLE_CLAIM + MARKER_CLAIM_STACK):
An agent may hold at most one active task at a time, EXCEPT when the newly
claimed task is a lineage descendant (`parent_task_id` chain) of every active
task currently held by that agent.
"""

from __future__ import annotations

from typing import Any, Dict, Optional, Set

_MAX_HOPS = 25


def _ancestors(board: Any, task: Dict[str, Any]) -> Set[str]:
    seen: Set[str] = set()
    parent = str(task.get("parent_task_id") or "").strip()
    hops = 0
    while parent and parent not in seen and hops < _MAX_HOPS:
        seen.add(parent)
        try:
            row = board.get_task(parent) or {}
        except Exception:
            break
        parent = str(row.get("parent_task_id") or "").strip()
        hops += 1
    return seen


def refusal(
    board: Any,
    agent_name: str,
    task_id: str,
    task: Dict[str, Any],
) -> Optional[Dict[str, Any]]:
    """Return a refusal dict if `agent_name` holds an unrelated active task, else None."""
    rows = board.db.execute(
        "SELECT id, title FROM tasks WHERE assigned_to = ? AND status IN ('claimed', 'running')",
        (agent_name,),
    ).fetchall()
    others = [r for r in rows if r[0] != task_id]
    if not others:
        return None
    ancestors = _ancestors(board, task)
    blocking = [r for r in others if r[0] not in ancestors]
    if not blocking:
        return None
    active = blocking[0][0]
    return {
        "success": False,
        "error": (
            f"You already have active task {active} — complete it first. "
            f"Exception: a child task ({task_id}) can be claimed while {active} "
            f"is active if it is a lineage descendant (parent_task_id). "
            f"Create child fixes with action=add while {active} is claimed."
        ),
        "active_task_id": active,
    }
