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
from typing import Any, Callable, Dict, List, Optional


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
