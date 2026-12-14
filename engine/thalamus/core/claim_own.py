"""THALAMUS core: idempotent re-claim of an agent's own held task.

Extracted from vetka_live_03/src/thalamus/core/claim_own.py (commit 790dcb183).
Class 1 (core) — pure stdlib, zero external imports.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

HELD_STATUSES = ("claimed", "running", "in_progress")


def answer(task: Dict[str, Any], agent_name: str) -> Optional[Dict[str, Any]]:
    """Return an idempotent `already_yours` response when `agent_name` already holds `task`."""
    status = str(task.get("status") or "")
    owner = str(task.get("assigned_to") or "")
    if status not in HELD_STATUSES or not agent_name or owner != agent_name:
        return None
    return {
        "success": True,
        "task_id": task.get("id"),
        "assigned_to": owner,
        "already_yours": True,
        "status": status,
        "message": (
            f"Task {task.get('id')} is already yours ({status}): claim is intact "
            "on the board; status unchanged."
        ),
    }


def active_claims(db: Any, role: str) -> List[str]:
    """Return task IDs currently held by `role`, most recently assigned first."""
    if not role:
        return []
    marks = ",".join("?" for _ in HELD_STATUSES)
    rows = db.execute(
        f"SELECT id FROM tasks WHERE assigned_to = ? AND status IN ({marks}) "
        "ORDER BY assigned_at DESC",
        (role, *HELD_STATUSES),
    ).fetchall()
    return [str(r[0]) for r in rows]


def restore_protocol(protocol: Dict[str, Any], claims: List[str]) -> Dict[str, Any]:
    """Hydrate session protocol status from persisted board claims."""
    if not claims:
        return protocol
    out = dict(protocol)
    out["task_claimed"] = True
    out["no_task_claimed"] = False
    out["claim_source"] = "board"
    if len(claims) == 1:
        out["claimed_task_id"] = claims[0]
    else:
        out["claimed_task_id"] = None
        out["board_claims"] = list(claims)
        out["board_claims_note"] = (
            f"role holds {len(claims)} claimed tasks on the board; "
            "not choosing one automatically — specify task_id explicitly"
        )
    for step in out.get("protocol_checklist") or []:
        if isinstance(step, dict) and step.get("step") == "claim_task":
            step["done"] = True
    return out
