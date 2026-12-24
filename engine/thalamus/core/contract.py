"""THALAMUS core: canonical task contract, lifecycle FSM, and field rules.

Extracted from vetka_live_03/src/thalamus/core/contract.py (commit 33c4b6d0e).
Class 1 (core) — pure stdlib, zero external imports.
"""

from __future__ import annotations

import re
from typing import Any, Dict, Optional, Tuple

# Priority levels
PRIORITY_CRITICAL = 1
PRIORITY_HIGH = 2
PRIORITY_MEDIUM = 3
PRIORITY_LOW = 4
PRIORITY_SOMEDAY = 5

# Valid task statuses
VALID_STATUSES = {
    "pending",
    "queued",
    "claimed",
    "in_progress",
    "done_worktree",
    "need_qa",
    "done_main",
    "failed",
    "cancelled",
    "superseded",
    "hold",
    "pending_user_approval",
    "verified",
    "merging",
    "needs_fix",
    "recon_done",
    "scout_recon",
    "done",       # Legacy alias for done_main
    "running",    # Legacy alias for in_progress
    "blocked",
    "unselected",
}

# MARKER_LIFECYCLE: Canonical task lifecycle state machine.
# Each key maps to the set of statuses legal to transition TO.
LIFECYCLE_TRANSITIONS: Dict[str, set] = {
    "pending": {
        "in_progress", "claimed", "queued", "cancelled", "hold",
        "recon_done", "scout_recon", "pending_user_approval",
        "running", "blocked", "unselected", "superseded",
    },
    "queued": {"in_progress", "claimed", "cancelled", "blocked"},
    "claimed": {
        "in_progress", "pending", "done_worktree", "need_qa",
        "done_main", "done", "cancelled", "blocked", "superseded",
    },
    "in_progress": {
        "done_worktree", "pending", "need_qa", "done_main", "done",
        "needs_fix", "cancelled", "failed", "hold", "blocked",
    },
    "done_worktree": {
        "need_qa", "verified", "needs_fix", "done_main", "done",
        "blocked", "merging",
    },
    "need_qa": {"verified", "needs_fix", "done_main", "done", "blocked"},
    "verified": {"merging", "done_main", "done", "needs_fix", "need_qa", "blocked"},
    "merging": {"done_main", "verified", "done", "needs_fix", "cancelled", "blocked"},
    "needs_fix": {
        "claimed", "in_progress", "cancelled", "failed", "blocked", "superseded",
    },
    "done_main": {"needs_fix", "cancelled", "superseded"},
    "done": {"needs_fix", "cancelled", "superseded"},
    "running": {
        "done_worktree", "pending", "need_qa", "done_main", "done",
        "needs_fix", "cancelled", "failed", "hold", "blocked",
    },
    "failed": {"claimed", "in_progress", "blocked"},
    "cancelled": {"in_progress", "blocked"},
    "superseded": set(),
    "hold": {"in_progress", "cancelled", "blocked", "superseded", "pending"},
    "pending_user_approval": {"in_progress", "done_worktree", "cancelled", "blocked"},
    "recon_done": {"in_progress", "claimed", "cancelled", "blocked", "superseded"},
    "scout_recon": {"in_progress", "claimed", "cancelled", "blocked"},
    "unselected": {"pending", "cancelled"},
    "blocked": {"in_progress", "claimed", "cancelled", "needs_fix"},
}

# MARKER_G64_LAWFUL_EXITS: actionable way back into work from non-pending states.
LAWFUL_EXITS: Dict[str, str] = {
    "verified": (
        "action=update status=needs_fix, then action=claim. To merge again "
        "as-is (rebase, flaky gate), call action=merge_request instead — "
        "verified is the state a failed merge returns to."
    ),
    "need_qa": "action=update status=needs_fix, then action=claim.",
    "merging": (
        "wait for the merge (merge_request wait=true), or action=update "
        "status=needs_fix, then action=claim."
    ),
    "done_worktree": (
        "do NOT re-claim a handed-off task — repeat action=complete with the "
        "fix inside the task scope (amends under the same task_id), or "
        "action=update status=needs_fix, then action=claim."
    ),
    "done_main": (
        "action=update status=needs_fix, then action=claim (reopens delivered "
        "work — say why in the reason)."
    ),
    "done": "action=update status=needs_fix, then action=claim.",
    "failed": "action=claim (a pipeline failure is retryable by its owner).",
    "hold": "action=update status=in_progress.",
    "blocked": "action=update status=needs_fix, then action=claim.",
    "cancelled": "action=update status=in_progress.",
    "pending_user_approval": "action=update status=in_progress.",
    "scout_recon": (
        "action=claim (Scout only annotated the task with code markers; "
        "it is claimable as is)."
    ),
    "unselected": "action=update status=pending (make selection), then action=claim.",
}

VALID_PHASE_TYPES = {"build", "fix", "research", "test"}

# MARKER_T8.EXECUTION_MODE: Team topology axis.
VALID_EXECUTION_MODES = {"solo", "duo", "fleet"}
DEFAULT_EXECUTION_MODE = "solo"
MODES_REQUIRING_VERIFIER = frozenset({"duo", "fleet"})
assert MODES_REQUIRING_VERIFIER <= VALID_EXECUTION_MODES, (
    "a mode requires a verifier but is not a declared mode"
)
LEGACY_EXECUTION_MODE_ALIASES = {"ralph": "solo", "g3": "duo"}

# MARKER_ONE_CALL_ARGUMENT_LEAK (G71): refuse XML tool-call tail leaks.
_CALL_TAIL_MARKERS = ('<parameter name="', "</parameter>")
_LEAK_PRONE_FIELDS = (
    "title",
    "description",
    "implementation_hints",
    "commit_message",
    "notes",
    "message",
    "context_summary",
    "next_steps",
    "result_summary",
    "q1_bugs",
    "q2_worked",
    "q3_idea",
    "q4_handoff",
    "q5_hot_files",
    "q6_project",
    "upd_note",
)


def _find_call_argument_leak(field: str, value: Any) -> Optional[Tuple[str, str]]:
    """Return (fragment, probable_victim) if `value` carries a leaked call tail."""
    if not isinstance(value, str) or not value:
        return None
    for marker in _CALL_TAIL_MARKERS:
        idx = value.find(marker)
        if idx != -1:
            match = re.search(r'<parameter name="([A-Za-z0-9_]+)"', value)
            victim = match.group(1) if match else "the parameter after this one"
            return value[idx : idx + 60], victim
    for name in _LEAK_PRONE_FIELDS:
        tag = f"</{name}>"
        idx = value.find(tag)
        if idx != -1:
            return value[idx : idx + 60], "the parameter after this one"
    return None


def _reject_call_argument_leak(fields: Dict[str, Any], action: str) -> None:
    """Raise ValueError if any text field carries the tail of its own tool call."""
    for field, value in fields.items():
        found = _find_call_argument_leak(field, value)
        if not found:
            continue
        fragment, victim = found
        raise ValueError(
            f"[GATE] blocked: {action} — the tail of your own tool call is inside "
            f"the '{field}' text.\n"
            f"why: '{field}' contains {fragment!r}\n"
            f"     Storage is not the problem: this layer keeps long descriptions "
            f"byte-exact. The call was emitted with a missing or misspelled closing "
            f"tag on a long value, so '{victim}' was probably read as more text "
            f"instead of as its own argument.\n"
            f"fix: 1. re-send the call\n"
            f"     2. put long multi-line values LAST\n"
            f"     3. read the record back and compare the fields\n"
            f"override: pass allow_markup=True if this text documents the defect intentionally"
        )


# MARKER_T8.PROOF_MODE: Closure proof requirements.
VALID_PROOF_MODES = {"pipeline", "manual"}
PROOF_MODE_ALIASES = {"auto": "pipeline"}


def _normalize_proof_mode(value: Any) -> Optional[str]:
    """Canonical proof mode for `value`, or None when empty."""
    raw = str(value or "").strip().lower()
    if not raw:
        return None
    canon = PROOF_MODE_ALIASES.get(raw, raw)
    if canon not in VALID_PROOF_MODES:
        raise ValueError(
            f"Invalid proof_mode '{value}'. Expected auto (old name: pipeline) "
            f"or manual."
        )
    return canon


def _proof_value_in_mode_field_message(value: str) -> str:
    """Refusal text for a proof-axis value sent as execution_mode."""
    shown = "auto" if value == "pipeline" else value
    return (
        f"execution_mode='{value}' is a value of the PROOF axis, not a team mode. "
        f"Pass proof_mode={shown} instead; execution_mode takes one of "
        f"{sorted(VALID_EXECUTION_MODES)} (or omit it for the default "
        f"'{DEFAULT_EXECUTION_MODE}')."
    )


# MARKER_MERGE_STRATEGIES: single source of truth for merge strategy names.
VALID_MERGE_STRATEGIES = {"cherry-pick", "merge", "squash", "smart_snapshot"}

# MARKER_G188_RESULT_CLASS: what kind of result a task produces.
VALID_RESULT_CLASSES = ("commit", "report", "out_of_tree", "none")
DEFAULT_RESULT_CLASS = "commit"
RESULT_CLASS_INTRODUCED_AT = "2026-10-04T22:24:57+00:00"


def normalize_result_class(value: Any) -> Optional[str]:
    """Canonical spelling of a result_class, or None when omitted."""
    raw = str(value or "").strip().lower().replace("-", "_")
    if not raw:
        return None
    if raw not in VALID_RESULT_CLASSES:
        raise ValueError(
            f"Invalid result_class '{value}'. Expected one of "
            f"{', '.join(VALID_RESULT_CLASSES)} (omit it for the default "
            f"'{DEFAULT_RESULT_CLASS}')."
        )
    return raw


NONE_CLOSURE_KINDS = ("duplicate_of", "done_in", "obsolete", "decision")
_NONE_REF_HINT = {
    "duplicate_of": "task_id of the surviving task",
    "done_in": "commit hash on main, or task_id that did the work",
    "obsolete": "task_id or doc path that replaced it",
    "decision": "who decided, when, where it is recorded",
}


def parse_none_reason(reason: Any) -> Tuple[str, str]:
    """Parse `kind=reference` for result_class=none closures (fail-loud)."""
    raw = str(reason or "").strip()
    kind, _sep, ref = raw.partition("=")
    kind = kind.strip().lower()
    ref = ref.strip()
    if kind not in NONE_CLOSURE_KINDS:
        raise ValueError(
            f"A result_class=none task closes only with reason=<kind>=<reference>, "
            f"kind one of {', '.join(NONE_CLOSURE_KINDS)} (got {raw!r}). "
            f"Example: reason=duplicate_of=tb_123."
        )
    if not ref:
        raise ValueError(
            f"result_class=none: reason '{kind}' needs its reference — missing "
            f"field: ref. Write reason={kind}=<{_NONE_REF_HINT[kind]}>."
        )
    return kind, ref


def result_class_of(task: Optional[Dict[str, Any]]) -> str:
    """Return the task's result_class, defaulting to 'commit' for legacy rows."""
    try:
        return (
            normalize_result_class((task or {}).get("result_class"))
            or DEFAULT_RESULT_CLASS
        )
    except ValueError:
        return DEFAULT_RESULT_CLASS


_STATUS_ALIASES = {
    "completed": "done_worktree",
    "running": "in_progress",
}


def _normalize_status(status: str) -> str:
    """Resolve legacy status aliases to canonical names."""
    return _STATUS_ALIASES.get(status, status)


def _lawful_exit_hint(status: str) -> str:
    text = LAWFUL_EXITS.get(_normalize_status(str(status or "")))
    return f" Lawful exit: {text}" if text else ""


# MARKER_G68_ONE_ACCEPTED_SET_FOR_THE_RECORD
DB_COLUMNS = frozenset({
    "id", "title", "description", "priority", "status", "phase_type",
    "complexity", "project_id", "domain", "assigned_to", "agent_type",
    "assigned_at", "created_by", "created_at", "started_at", "completed_at",
    "closed_at", "commit_hash", "commit_message", "extra", "updated_at",
    "merge_owner_set_at",
})

ADDABLE_FIELDS = frozenset({
    "skills",
    "result_class",
    "none_closure",
    "out_of_tree",
    "acceptance",
    "commit_manifest",
    "result",
    "stats",
    "result_summary",
    "result_status",
    "feedback",
    "session_id",
    "source_chat_id",
    "source_group_id",
    "module",
    "primary_node_id",
    "affected_nodes",
    "workflow_id",
    "workflow_bank",
    "workflow_family",
    "workflow_selection_origin",
    "team_profile",
    "task_origin",
    "roadmap_id",
    "roadmap_node_id",
    "roadmap_lane",
    "roadmap_title",
    "ownership_scope",
    "capsule",
    "dependency_mode",
    "allowed_paths",
    "owner_agent",
    "completion_contract",
    "verification_agent",
    "blocked_paths",
    "forbidden_scopes",
    "worktree_hint",
    "touch_policy",
    "overlap_risk",
    "depends_on_docs",
    "project_id",
    "parent_task_id",
    "architecture_docs",
    "recon_docs",
    "protocol_version",
    "require_closure_proof",
    "closure_tests",
    "closure_files",
    "closure_subtask",
    "closed_by",
    "closed_at",
    "closure_proof",
    "status_history",
    "branch_name",
    "merge_commits",
    "merge_strategy",
    "merge_result",
    "merge_owner",
    "merge_owner_set_at",
    "failure_history",
    "implementation_hints",
    "scout_context",
    "debrief",
    "qa_prep_task_id",
    "verified_commit_hash",
    "verified_at",
    "qa_fail_count",
    "blocked_reason",
    "blocked_by",
    "sentinel_verdict",
    "sentinel_bypass",
    "heading_ids",
    "upd_note",
    "q1_bugs",
    "handoff_note",
    "tags",
    "dependencies",
    "preset",
    "role",
    "domain",
    "budget",
    "tool_hints",
    "tool_hints_error",
    "execution_mode",
    "proof_mode",
    "report_to",
    "subtasks",
    "landed_without_gate_verdict",
})

TASK_FIELDS = DB_COLUMNS | ADDABLE_FIELDS


def classify_updates(task: dict, updates: dict) -> dict:
    """MARKER_G68: single authority deciding which update keys are accepted vs rejected."""
    accepted, rejected = [], []
    for key in updates:
        if key in task or key in ADDABLE_FIELDS or key in DB_COLUMNS:
            accepted.append(key)
        else:
            rejected.append(key)
    return {"accepted": accepted, "rejected": rejected}


DONE_STATUSES = frozenset({"done", "done_main"})


def is_done_status(status: Any) -> bool:
    """True for done / done_main after normalizing legacy aliases."""
    return _normalize_status(str(status or "")) in DONE_STATUSES


DEPENDENCY_MODES = ("all", "any")


def dependency_mode_of(task: dict) -> Tuple[str, bool]:
    """Return `(mode, explicit)` where mode is `'all'` or `'any'`."""
    raw = task.get("dependency_mode")
    if raw is None:
        extra = task.get("extra")
        if isinstance(extra, dict):
            raw = extra.get("dependency_mode")
    if raw is None:
        return ("all", False)
    mode = str(raw).strip().lower()
    if mode not in DEPENDENCY_MODES:
        return ("all", True)
    return (mode, True)


def deps_satisfied(dep_statuses: dict, mode: str) -> Tuple[bool, list]:
    """Check whether dependency statuses satisfy `all` or `any` mode."""
    unsat = [d for d, s in (dep_statuses or {}).items() if not is_done_status(s)]
    if mode == "any":
        if not dep_statuses:
            return (True, [])
        done_n = len(dep_statuses) - len(unsat)
        return (done_n >= 1, unsat)
    return (not unsat, unsat)


def is_goal_task(task: dict) -> bool:
    """Return True if task carries the `goal` tag."""
    tags = task.get("tags") or []
    if isinstance(tags, str):
        tags = [t.strip() for t in tags.split(",")]
    return any(str(t).strip().lower() == "goal" for t in tags)


def capsule_reveal_raw(task: dict) -> Any:
    """Return raw `reveal_at` string from task capsule metadata, or None."""
    cap = task.get("capsule")
    if not isinstance(cap, dict):
        extra = task.get("extra")
        if isinstance(extra, dict):
            cap = extra.get("capsule")
    if not isinstance(cap, dict):
        return None
    return cap.get("reveal_at")
