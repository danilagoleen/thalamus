"""THALAMUS core: dependency gating, capsule visibility, and queue eligibility.

Extracted from vetka_live_03/src/thalamus/core/deps_gate.py (commit 790dcb183).
Class 1 (core) — pure stdlib, zero external imports.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, Optional, Tuple

from .clock import now_utc, parse_ts
from .contract import (
    DEPENDENCY_MODES,
    dependency_mode_of,
    deps_satisfied,
    is_goal_task,
)


def unselected_history(updates: Dict[str, Any], arguments: Dict[str, Any]) -> Dict[str, str]:
    """Build history metadata when a task transitions to `unselected` with a reason."""
    reason = str(arguments.get("reason") or "").strip()
    if updates.get("status") != "unselected" or not reason:
        return {}
    return {
        "_history_event": "status_unselected",
        "_history_reason": reason,
    }


def validate_dependency_mode(dependency_mode: Any) -> Dict[str, str]:
    """Validate explicit `all` | `any` dependency mode; fail-loud on invalid values."""
    if dependency_mode is None:
        return {}
    mode = str(dependency_mode).strip().lower()
    if mode not in DEPENDENCY_MODES:
        raise ValueError(
            f"dependency_mode must be one of {list(DEPENDENCY_MODES)}, "
            f"got {dependency_mode!r}"
        )
    return {"dependency_mode": mode}


def check_dependencies(
    task: Dict[str, Any],
    resolve_status: Callable[[str], str],
) -> Dict[str, Any]:
    """Evaluate all/any dependency satisfaction using fresh per-dependency statuses."""
    deps = task.get("dependencies") or []
    if isinstance(deps, str):
        deps = [d.strip() for d in deps.split(",") if d.strip()]
    mode, explicit = dependency_mode_of(task)
    statuses: Dict[str, str] = {}
    for dep_id in deps:
        try:
            statuses[dep_id] = resolve_status(dep_id)
        except Exception:
            statuses[dep_id] = "MISSING"
    satisfied, unsat = deps_satisfied(statuses, mode)
    return {
        "satisfied": satisfied,
        "mode": mode,
        "explicit": explicit,
        "unsatisfied": unsat,
    }


def capsule_unrevealed(task: Dict[str, Any]) -> bool:
    """Return True if the task carries a future `capsule.reveal_at` timestamp."""
    cap = task.get("capsule")
    if not isinstance(cap, dict):
        extra = task.get("extra")
        cap = extra.get("capsule") if isinstance(extra, dict) else None
    if not isinstance(cap, dict):
        return False
    try:
        at = parse_ts(cap.get("reveal_at"))
    except Exception:
        return False
    if at is None:
        return False
    try:
        return at > now_utc()
    except Exception:
        return False


def claim_gate(
    task_id: str,
    chk: Dict[str, Any],
    bypass_deps: Any,
    bypass_reason: Optional[str],
) -> Tuple[Optional[str], str]:
    """Dependency gate for `claim_task`: returns `(refusal_error_or_None, bypass_note)`.

    Enforced when `dependency_mode` is explicitly set on the task. Explicit
    bypass requires a non-empty reason recorded in `status_history`.
    """
    if not chk["explicit"] or chk["satisfied"]:
        return (None, "")
    unsat = ", ".join(chk["unsatisfied"]) or "?"
    if (
        isinstance(bypass_deps, str)
        and bypass_deps.strip()
        and not str(bypass_reason or "").strip()
    ):
        bypass_reason, bypass_deps = bypass_deps, True
    if not bypass_deps:
        return (
            f"Task {task_id} waits on unfinished dependencies "
            f"(mode={chk['mode']}): {unsat}. "
            f"Wait for {unsat} to reach done_main, drop the dependency with "
            "action=update, or bypass explicitly: action=claim "
            "bypass_deps='<reason>' or bypass_deps=true + bypass_reason='<reason>'.",
            "",
        )
    reason = str(bypass_reason or "").strip()
    if not reason:
        return (
            f"bypass_deps=true on {task_id} requires bypass_reason — record why "
            f"you are claiming despite unfinished dependencies ({unsat}).",
            "",
        )
    return (
        None,
        f"; dep-bypass(mode={chk['mode']}, unsatisfied={unsat}): {reason[:300]}",
    )


def wake_eligible(
    task_id: str,
    dep_task: Dict[str, Any],
    resolve_status: Callable[[str], str],
) -> bool:
    """Return True if completing `task_id` satisfies `dep_task`'s dependencies."""
    deps = dep_task.get("dependencies") or []
    if isinstance(deps, str):
        deps = [d.strip() for d in deps.split(",") if d.strip()]
    if task_id not in deps:
        return False
    try:
        return bool(check_dependencies(dep_task, resolve_status)["satisfied"])
    except Exception:
        return True


def next_eligible(
    task: Dict[str, Any],
    resolve_status: Callable[[str], str],
) -> Optional[Dict[str, Any]]:
    """Return dependency check dict if pending `task` is eligible for `get_next_task`."""
    if is_goal_task(task):
        return None
    if capsule_unrevealed(task):
        return None
    chk = check_dependencies(task, resolve_status)
    return chk if chk["satisfied"] else None
