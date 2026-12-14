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


# --- Seam type aliases ---

ProductionDbResolver = Callable[[], Path]
"""Return the canonical production board DB path for address-scoped side writes."""

RolesSyncHook = Callable[[sqlite3.Connection], None]
"""Pluggable THALAMUS module hook invoked during schema migrations to sync roles."""

ProjectRepoResolver = Callable[[str], Path]
"""Resolve a project_id to its local git checkout root (raises on unknown project)."""

DebriefL2StoreHook = Callable[
    [str, str, str, str, List[str], Dict[str, Any]],
    None,
]
"""Store a debrief entry into an optional L2 vector backend.

Signature: (text, category, task_id, session_id, files, metadata) -> None.
"""

DebriefAutoTaskHook = Callable[[Dict[str, Any], Any, str], Any]
"""Optional hook that creates follow-up tasks from debrief bug answers.

Signature: (report_dict, board, source_task_id) -> created_result.
"""

EventBusFactory = Callable[[Path], Any]
"""Optional factory returning an event bus bound to db_path (or None)."""

MergeHorizonHook = Callable[[Dict[str, Any]], Dict[str, Any]]
"""Optional watchdog hook applied on get_task() to enforce stale merge horizons."""

StaleAutorecoverHook = Callable[[Any], None]
"""Optional init-time hook to recover tasks left in `merging` by a dead worker."""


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
