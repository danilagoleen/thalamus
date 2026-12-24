"""Injectable ports and hook containers for the standalone THALAMUS engine.

Every seam created while cutting knots out of the monolith lives here with an
explicit signature and a safe no-op default. This keeps the core engine 100%
free of hardcoded local settings and external host imports, while giving
pluggable THALAMUS modules (and future back-ports into upstream host repos)
exact attachment points.
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Protocol, Sequence, Set, Tuple, runtime_checkable

from .project_base import ProjectBaseResolver


# --- Slice 1 seam type aliases ---

ProductionDbResolver = Callable[[], Path]
RolesSyncHook = Callable[[sqlite3.Connection], None]
ProjectRepoResolver = Callable[[str], Path]
DebriefL2StoreHook = Callable[
    [str, str, str, str, List[str], Dict[str, Any]],
    None,
]
DebriefAutoTaskHook = Callable[[Dict[str, Any], Any, str], Any]
EventBusFactory = Callable[[Path], Any]
MergeHorizonHook = Callable[[Dict[str, Any]], Dict[str, Any]]
StaleAutorecoverHook = Callable[[Any], None]

# --- Slice 2 seam type aliases (Knots 1-3: notify/pins, update_task, heartbeat) ---

ValidRolesProvider = Callable[[], Optional[List[str]]]
"""Return canonical role callsigns for notify validation, or None to disable roster gating."""

HumanDeliveryHook = Callable[[Any, str, str, str, str, str], Optional[Dict[str, Any]]]
"""Deliver directly to a human recipient before agent wake checks (or return None)."""

StampLetterHook = Callable[[sqlite3.Connection, str], str]
"""Return sender_model label for an outgoing notification."""

NotifySignalHook = Callable[[Dict[str, Any]], None]
"""Side-channel notification sink (file signals, vibe signals, EventBus publish)."""

WakeHook = Callable[[str, str], None]
"""Realtime wake hook `(target_role, message)` (e.g. tmux / IDE / daemon wake)."""

BounceCheckHook = Callable[[str, str, str], Optional[Dict[str, Any]]]
"""Check target liveness after DB delivery and optionally return a bounce dict."""

NotifyResultFormatter = Callable[[str, str], Dict[str, Any]]
"""Format the final notify success dict `(canonical_target, notif_id) -> dict`."""

PinEventHook = Callable[[str, str, str, Dict[str, Any]], None]
"""Telemetry hook `(action, role_id, task_id, payload)` on pin/unpin."""

TddContractRefusalHook = Callable[[Dict[str, Any], Dict[str, Any]], Optional[str]]
NormalizeUpdateHook = Callable[[Any, Dict[str, Any]], None]
DeferUpdatesHook = Callable[[Any, Dict[str, Any], Dict[str, Any], Dict[str, Any]], Dict[str, Any]]
UndeferUpdatesHook = Callable[[Dict[str, Any], Dict[str, Any], Any], Dict[str, Any]]
HandoffUpdateHook = Callable[[Dict[str, Any], Dict[str, Any], str, Optional[str]], None]
HeadingReposHook = Callable[[Any, Any], Any]
ModeChangeHook = Callable[[Any, Dict[str, Any], str, bool, str, str], Dict[str, Any]]
NormalizeSkillsHook = Callable[[Any], Any]
ProjectFieldChangesHook = Callable[[Dict[str, Any], Dict[str, Any]], Any]
AppendProjectChangesHook = Callable[[Any, Dict[str, Any], Any, str, str, str], None]
SettleQaChildrenHook = Callable[[str, str], None]
DoneMainHooksCallback = Callable[[str], None]
BoardUpdatedHook = Callable[[str], None]
LandingTriggerHook = Callable[[Any, str], None]

EnrichActiveAgentsHook = Callable[[List[Dict[str, Any]]], List[Dict[str, Any]]]
GoalOnlyAgentsProvider = Callable[[Any, List[Dict[str, Any]], float], List[Dict[str, Any]]]
LivenessProvider = Callable[[], Dict[str, float]]
CaptainResolver = Callable[[str], List[str]]

# --- Slice 3 seam type aliases (Knots 4-6: claim_task, add_task, complete_task) ---

ResolveRoleHook = Callable[[Optional[str]], Optional[str]]
"""Validate callsign against a role registry; raise ValueError if invalid."""

IsLawfulClaimNameHook = Callable[[str], bool]
"""Return True if a claim name (including `<callsign>:<suffix>`) is lawful."""

ResolveWrappingHook = Callable[[str, str], Tuple[str, Optional[Dict[str, Any]], str]]
"""Resolve `(agent_type, mismatch_or_None, provenance_source)` for a claim."""

DomainCheckHook = Callable[
    [Dict[str, Any], str, Optional[str]],
    Tuple[Optional[str], Optional[str]],
]
"""Warn-mode domain check `(task, agent_name, worktree_path) -> (warning, auto_role)`."""

QaDispatchHook = Callable[[Any, str, Dict[str, Any], str], Dict[str, Any]]
"""Pluggable QA-prep dispatch on claim `(board, task_id, task, agent_name) -> extra_fields`."""

ClaimRecallHook = Callable[[str, str, str, List[str], int], Dict[str, Any]]
"""Role memory recall on claim `(role, task_id, title, tags, limit) -> {memories, digest}`."""

WorktreeFreshnessHook = Callable[[Optional[str]], Optional[Any]]
"""Return a worktree freshness warning dict/str, or None."""

TaskCaptainHook = Callable[[Dict[str, Any], Any], Optional[str]]
"""Resolve the captain callsign for `(task, board)`, or None."""

ClaimGcHook = Callable[[Any, Dict[str, Any], str], Dict[str, Any]]
"""Sweep stale landed workplaces for `(board, task, agent_name)`."""

TaskEventHook = Callable[[str, str, Dict[str, Any]], None]
"""External task event sink `(task_id, event_type, payload)` (e.g. SSE/gateway)."""

RoleDefaultLookupHook = Callable[[str], Optional[str]]
"""Resolve a default domain or project_id for a creator callsign."""

CanonicalizeProjectIdHook = Callable[[str, bool, bool], Tuple[str, Optional[str]]]
"""Validate/canonicalize `(project_id, allow_new_project, strict) -> (canonical, reg_note)`."""

DefaultVerifierHook = Callable[[str], Optional[str]]
"""Resolve default verification agent for a newly added build/fix task given domain."""

AutoAssignModuleHook = Callable[[str, str, List[str]], str]
"""Optional roadmap module classifier `(title, description, tags) -> module_name`."""

AddScoutHook = Callable[[Any, str, Dict[str, Any]], Optional[Dict[str, Any]]]
"""Optional scout-on-add hook `(board, task_id, task_payload) -> scout_outcome`."""

ToolHintsProviderHook = Callable[
    [Any, Dict[str, Any], List[str]],
    Optional[List[str]],
]
"""Single collapsed tool-hints provider `(board, task_payload, parent_hints) -> hints`."""

ResolveReportToHook = Callable[[Optional[str], Optional[str], str], List[str]]
"""Resolve default `report_to` targets from `(role, domain, created_by)`."""

EnvRoleProviderHook = Callable[[], str]
"""Return ambient agent role from environment (or '')."""

RepeatCloseHook = Callable[
    [Any, str, Dict[str, Any], Optional[str], Optional[str], Optional[Dict[str, Any]]],
    Dict[str, Any],
]
"""Repeat-close side-channel hook `(board, task_id, task, branch, closed_by, recall_verdicts)`."""

ResolveCloserHook = Callable[
    [Optional[str], Optional[str], Optional[str], Dict[str, Any]],
    Optional[str],
]
"""Resolve closing callsign `(closed_by, branch, worktree_path, task)` when owner is unset."""

TddRedRefusalHook = Callable[[Dict[str, Any]], Optional[str]]
"""Return refusal text if task carries an unsatisfied TDD red check-in."""

DetectBranchHook = Callable[[Optional[str]], Optional[str]]
"""Detect git branch for `worktree_path` (or None)."""

MissingWorkplaceHook = Callable[
    [Dict[str, Any], Optional[str], Optional[str]],
    Tuple[str, str],
]
"""Return `(missing_path, source_label)` if a named worktree is gone on disk."""

IsDeliveryRegistrationHook = Callable[[str], bool]
"""Return True if `commit_hash` is a strict ancestor of main (already landed)."""

BranchGuardHook = Callable[[Dict[str, Any], str], None]
"""Warn-mode branch guard `(task, branch)` on completion."""

QaNoCommitCloseHook = Callable[
    [Dict[str, Any], str, Optional[Dict[str, Any]]],
    Tuple[str, str],
]
"""Allow out-of-repo QA child close without commit `(task, final_status, proof) -> (status, summary)`."""

QaChildLandingRefusalHook = Callable[
    [Any, Dict[str, Any], str, str],
    Optional[Dict[str, Any]],
]
"""Return refusal dict if a QA child attempts an invalid landing."""

SoundedAtDoorHook = Callable[[Any, str], List[Dict[str, Any]]]
"""Read recall entries sounded at the door for `(board, task_id)`."""

ApplyRecallVerdictsHook = Callable[
    [Any, str, str, Dict[str, Any]],
    Dict[str, Any],
]
"""Apply recall verdicts `(board, task_id, agent_name, recall_verdicts) -> outcome`."""

ButtonOfferHook = Callable[[Any, str, str, Dict[str, Any]], Optional[Dict[str, Any]]]
"""Generate advisory button offer from Q3 debrief `(board, task_id, q3_idea, task)`."""

QaAutoRouteHook = Callable[[Any, str, Dict[str, Any]], Optional[str]]
"""Ensure verifier callsign for auto-routing `done_worktree -> need_qa`."""

RoleZoneCompleteHook = Callable[
    [Any, str, Optional[str], Optional[str]],
    Dict[str, Any],
]
"""Post-complete role-zone telemetry hook `(board, task_id, commit_hash, worktree_path)`."""

ExhaustionCheckHook = Callable[[str, str], Optional[Dict[str, Any]]]
"""G173 seam: check session exhaustion from explicit `(role, session_id)` without MCP imports."""

ContextCheckpointHook = Callable[
    [str, str, Dict[str, Any], Optional[Path], bool],
    Optional[Dict[str, Any]],
]
"""Optional context checkpoint `(role, task_id, task, db_path, debrief_due)`."""

GoalAlarmHook = Callable[[Any, str, str], Optional[Dict[str, Any]]]
"""Optional post-complete goal-alarm check `(board, role, task_id)`."""

PinCheckpointHook = Callable[
    [Any, Dict[str, Any], Dict[str, Any]],
    Optional[Dict[str, Any]],
]
"""Optional series-task pin refresh `(board, task, result)`."""

RoleTableCompleteHook = Callable[
    [Dict[str, Any], Any, str, Optional[str], Optional[str]],
    None,
]
"""Post-complete trace hook `(result, board, task_id, commit_hash, worktree_path)`."""

# --- Slice 4 seam protocols (local embeddings, vector backends, anti-duplicate) ---


CallerSessionResolver = Callable[[str], Optional[str]]
"""Session id of the process calling for `role`, when the caller did not pass one."""

RoleAliasProvider = Callable[[str, str], Dict[str, str]]
"""Spoken role aliases `(token, domain) -> {domain: callsign}` for search queries."""

ClaimToolHintsHook = Callable[[Any, Dict[str, Any]], Optional[List[str]]]
"""Hints for a task claimed without any `(board, task) -> hints`."""


@runtime_checkable
class EmbeddingProvider(Protocol):
    """Text-to-vector embedding provider port (e.g. local Ollama/Gemma or remote API).

    Defaults to None in standalone core mode, which activates FTS5 lexical fallback
    with explicit diagnostics and zero external dependencies.
    """

    @property
    def model_name(self) -> str:
        """Stable identifier of the active embedding model (used to scope cached vectors)."""
        ...

    def embed(self, texts: Sequence[str]) -> Optional[List[List[float]]]:
        """Return one raw float vector per input string, or None on unavailable/failure."""
        ...


@runtime_checkable
class VectorBackend(Protocol):
    """Vector persistence and similarity-search backend port.

    Default Class 1 implementation is `SqliteVectorStore` (brute-force cosine over
    pre-L2-normalized float32 BLOBs stored inside the board SQLite DB).
    Optional Class 2 THALAMUS module `QdrantVectorBackend` implements the same port.
    """

    @property
    def backend_name(self) -> str:
        """Human/diagnostic backend label (e.g. 'sqlite_cosine', 'qdrant')."""
        ...

    def upsert(
        self,
        task_id: str,
        vector: Sequence[float],
        *,
        model: str,
        text_hash: str,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> None:
        """Store or update the vector for `task_id`."""
        ...

    def get_hash(self, task_id: str, *, model: str) -> Optional[str]:
        """Return stored text_hash for `(task_id, model)`, or None if absent."""
        ...

    def search(
        self,
        query_vector: Sequence[float],
        *,
        limit: int = 10,
        min_score: float = 0.0,
        task_ids: Optional[Set[str]] = None,
        exclude_task_id: Optional[str] = None,
        model: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """Return top-k `[{"task_id": str, "score": float}]` sorted by cosine score desc."""
        ...

    def delete(self, task_id: str) -> None:
        """Remove stored vector(s) for `task_id`."""
        ...

    def count(self, *, model: Optional[str] = None) -> int:
        """Return number of stored vectors (optionally scoped to `model`)."""
        ...


QueryTranslatorHook = Callable[[str], Optional[str]]
"""Optional cross-lingual query translator `(query) -> translated_query_or_None`."""


@dataclass
class EnginePorts:
    """Explicit seam bundle injected into TaskBoardBase / TaskBoard.

    Every field defaults to None (safe no-op in standalone core mode).
    Pluggable THALAMUS modules or host integrations supply concrete callables
    at board construction time instead of relying on global imports.
    """

    # Slice 1 seams (storage, paths, migrations, repo checkout, debrief)
    production_db_resolver: Optional[ProductionDbResolver] = None
    on_sync_roles: Optional[RolesSyncHook] = None
    project_repo_resolver: Optional[ProjectRepoResolver] = None
    on_debrief_l2_store: Optional[DebriefL2StoreHook] = None
    on_debrief_auto_task: Optional[DebriefAutoTaskHook] = None
    event_bus_factory: Optional[EventBusFactory] = None
    on_enforce_merge_horizon: Optional[MergeHorizonHook] = None
    on_stale_autorecover: Optional[StaleAutorecoverHook] = None

    # Slice 2 / Knot 1 seams (notify, inbox, pins)
    valid_roles_provider: Optional[ValidRolesProvider] = None
    human_delivery_hook: Optional[HumanDeliveryHook] = None
    stamp_letter_hook: Optional[StampLetterHook] = None
    on_notify_signal: Optional[NotifySignalHook] = None
    on_wake: Optional[WakeHook] = None
    on_check_bounce: Optional[BounceCheckHook] = None
    on_notify_result: Optional[NotifyResultFormatter] = None
    on_pin_event: Optional[PinEventHook] = None

    # Slice 2 / Knot 2 seams (update_task)
    on_tdd_contract_refusal: Optional[TddContractRefusalHook] = None
    on_normalize_update: Optional[NormalizeUpdateHook] = None
    on_defer_updates: Optional[DeferUpdatesHook] = None
    on_undefer_updates: Optional[UndeferUpdatesHook] = None
    on_handoff_update: Optional[HandoffUpdateHook] = None
    on_heading_repos: Optional[HeadingReposHook] = None
    on_mode_change: Optional[ModeChangeHook] = None
    on_normalize_skills: Optional[NormalizeSkillsHook] = None
    on_project_field_changes: Optional[ProjectFieldChangesHook] = None
    on_append_project_changes: Optional[AppendProjectChangesHook] = None
    on_landing_trigger: Optional[LandingTriggerHook] = None
    on_settle_qa_children: Optional[SettleQaChildrenHook] = None
    on_done_main_hooks: Optional[DoneMainHooksCallback] = None
    on_board_updated: Optional[BoardUpdatedHook] = None

    # Slice 2 / Knot 3 seams (heartbeat, get_active_agents)
    on_enrich_active_agents: Optional[EnrichActiveAgentsHook] = None
    goal_only_agents_provider: Optional[GoalOnlyAgentsProvider] = None
    liveness_provider: Optional[LivenessProvider] = None
    captain_resolver: Optional[CaptainResolver] = None
    session_prefix: str = "thalamus-"

    # Slice 3 / Knot 4 seams (claim_task)
    resolve_role_hook: Optional[ResolveRoleHook] = None
    is_lawful_claim_name: Optional[IsLawfulClaimNameHook] = None
    resolve_wrapping_hook: Optional[ResolveWrappingHook] = None
    on_domain_check: Optional[DomainCheckHook] = None
    on_qa_dispatch: Optional[QaDispatchHook] = None
    on_claim_recall: Optional[ClaimRecallHook] = None
    on_worktree_freshness: Optional[WorktreeFreshnessHook] = None
    on_task_captain: Optional[TaskCaptainHook] = None
    on_claim_gc: Optional[ClaimGcHook] = None
    on_task_event: Optional[TaskEventHook] = None

    # Slice 3 / Knot 5 seams (add_task)
    role_default_domain_provider: Optional[RoleDefaultLookupHook] = None
    role_default_project_provider: Optional[RoleDefaultLookupHook] = None
    canonicalize_project_id: Optional[CanonicalizeProjectIdHook] = None
    default_verifier_for_new_task: Optional[DefaultVerifierHook] = None
    auto_assign_module: Optional[AutoAssignModuleHook] = None
    on_add_scout: Optional[AddScoutHook] = None
    tool_hints_provider: Optional[ToolHintsProviderHook] = None
    default_report_to: Optional[List[str]] = None
    resolve_report_to_hook: Optional[ResolveReportToHook] = None
    env_role_provider: Optional[EnvRoleProviderHook] = None

    # Slice 3 / Knot 6 seams (complete_task)
    on_repeat_close: Optional[RepeatCloseHook] = None
    resolve_closer_hook: Optional[ResolveCloserHook] = None
    tdd_red_refusal_hook: Optional[TddRedRefusalHook] = None
    detect_branch_hook: Optional[DetectBranchHook] = None
    missing_workplace_hook: Optional[MissingWorkplaceHook] = None
    is_delivery_registration_hook: Optional[IsDeliveryRegistrationHook] = None
    on_branch_guard: Optional[BranchGuardHook] = None
    on_qa_nocommit_close: Optional[QaNoCommitCloseHook] = None
    on_qa_child_landing_refusal: Optional[QaChildLandingRefusalHook] = None
    on_sounded_at_door: Optional[SoundedAtDoorHook] = None
    on_apply_recall_verdicts: Optional[ApplyRecallVerdictsHook] = None
    on_button_offer: Optional[ButtonOfferHook] = None
    on_qa_auto_route: Optional[QaAutoRouteHook] = None
    on_role_zone_complete: Optional[RoleZoneCompleteHook] = None
    on_exhaustion_check: Optional[ExhaustionCheckHook] = None
    on_context_checkpoint: Optional[ContextCheckpointHook] = None
    on_goal_alarm: Optional[GoalAlarmHook] = None
    on_pin_checkpoint: Optional[PinCheckpointHook] = None
    on_role_table_complete: Optional[RoleTableCompleteHook] = None

    # Slice 4 seams (local SQLite embeddings, FTS5 fallback, optional Qdrant port)
    embedding_provider: Optional[EmbeddingProvider] = None
    vector_backend: Optional[VectorBackend] = None
    query_translator: Optional[QueryTranslatorHook] = None

    # Catch-up packet 1 seams (receipts, foreign landing, sessions, search, hints)
    project_base_resolver: Optional[ProjectBaseResolver] = None
    caller_session_resolver: Optional[CallerSessionResolver] = None
    role_alias_provider: Optional[RoleAliasProvider] = None
    claim_tool_hints_provider: Optional[ClaimToolHintsHook] = None
