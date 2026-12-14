# THALAMUS Engine Extraction Ledger

> **Parent Task:** `tb_1797262036_39788_1`  
> **Source Repository (READ-ONLY during extraction):** `vetka_live_03` (`main`)  
> **Target Repository:** `thalamus-beta` (`engine/thalamus/`)  
> **Zero-Edit Boundary:** Zero edits are made to `vetka_live_03` in this extraction; back-port into `vetka_live_03` happens later from this ledger, knot-by-knot, under the covering tests identified in `tb_1797247039_71487_5`.

---

## Taxonomy (Devin's 3-Class Correction, 2026-12-14)

Overrides the 2-class labels used in earlier recon (`tb_1797246182_71487_4`, `tb_1797247039_71487_5`).

| Class | Name | Scope |
|---|---|---|
| **1** | `core` | Tasks, lineage, anti-duplicate, pins, letters, SQLite schema/migrations, connections, FTS5, contracts. Runs with zero `mcp` package and zero host repo. |
| **2** | `THALAMUS module` | Pluggable mechanisms shipped with THALAMUS & its MCP: roles/fleet registry mechanism, REFLEX tool hints, memory/recall & debriefs, wake letters, client hook layouts, gate & workplaces for code agents. |
| **3** | `our local settings` | Our own data and configuration ONLY: our role roster, our projects, CUT media profiles, our tmux launch scripts. **Never** labeled "VETKA" (VETKA is a separate 3D/AR/VR sibling product in the family: THALAMUS, VETKA, CUT index module, Mark Player). |

---

## Three-Column Module Ledger

### Slice 1 — Foundation Package, Storage, Schema, Lineage, Migration & Debrief (`tb_1797262881_39757_1`)

Baseline `vetka_live_03` `main` commit: `33c4b6d0e9d9584c04ec82b6a9d159024a961563` (`33c4b6d0e`).

| Target Module (`engine/thalamus/...`) | Source (`vetka_live_03` @ `33c4b6d0e`) | Class | What Was Taken | What Was Left & Why | Seams Created (Back-Port Attachment Points) |
|---|---|---|---|---|---|
| `core/ports.py` | *(new seam registry)* | **1: core** | Typed `EnginePorts` dataclass and callable protocols for every cut boundary in Slice 1 (`production_db_resolver`, `on_sync_roles`, `project_repo_resolver`, `on_debrief_l2_store`, `on_debrief_auto_task`, `event_bus_factory`, `on_enforce_merge_horizon`, `on_stale_autorecover`). | None. | Single typed attachment contract; host adapters construct `EnginePorts(...)` and pass to `TaskBoardBase(..., ports=...)`. |
| `core/clock.py` | `src/thalamus/core/clock.py` (170 LOC) | **1: core** | Canonical UTC clock (`now_utc`, `now_utc_iso`, `parse_ts`), `_stale_horizon_minutes`, `MERGE_STALE_MINUTES`, `MERGE_THREAD_SILENCE_SEC`, `MERGE_NO_GATE_HORIZON_MIN`, `MERGE_WAIT_DOOR_CAP_S`. | None (0 `src.*` imports in source). | Env vars accept `THALAMUS_*` first with `VETKA_*` fallback so existing host env configs continue working seamlessly. |
| `core/contract.py` | `src/thalamus/core/contract.py` (732 LOC) | **1: core** | Full lifecycle FSM (`VALID_STATUSES`, `LIFECYCLE_TRANSITIONS`, `LAWFUL_EXITS`), `DB_COLUMNS`, `ADDABLE_FIELDS`, `TASK_FIELDS`, `classify_updates` (G68), `_reject_call_argument_leak` (G71), `VALID_EXECUTION_MODES`, `VALID_PROOF_MODES`, `VALID_RESULT_CLASSES`, `parse_none_reason`, `dependency_mode_of`, `deps_satisfied`, `is_goal_task`, `capsule_reveal_raw`. | None (0 `src.*` imports in source). Added `domain` to `DB_COLUMNS` to match Migration 11. | Pure stdlib contract module; zero host wiring needed. |
| `core/fts_query.py` | `src/thalamus/core/fts_query.py` (53 LOC) | **1: core** | `fts5_quote_query`, `fts5_with_fallback`, `fts5_fetchall` (G193 FTS5 parse-error recovery). | None (0 `src.*` imports in source). | Pure stdlib leaf; direct import by `store.py` (removes back-import through monolith facade). |
| `core/board_connections.py` | `src/thalamus/core/board_connections.py` (97 LOC) | **1: core** | `ThreadedConnectionMixin` (per-thread SQLite WAL connections, dead-thread handle reaping, G108 leak-free finalizer). | None (0 `src.*` imports in source). | Host class supplies `_connect() -> sqlite3.Connection`. |
| `core/notify_address.py` | `src/thalamus/core/notify_address.py` (91 LOC) | **1: core** | Board-addressed side-write isolation (`is_production_board`, `resolve_signals_home`, `should_emit_bus`, `_PRODUCTION_BOARD_DB` test seam — G227). | Dropped hardcoded `from src.config import task_board_paths_shim` (Class 3 host path config). | `set_production_db_resolver(fn)`, optional `production_db=` kwarg, and `$THALAMUS_DB_PATH` / `$THALAMUS_DATA_DIR` standalone defaults (`~/.thalamus/task_board.db`). |
| `core/paths.py` | `src/thalamus/core/paths.py` (93 LOC) | **1: core** | Default board DB/JSON paths and board-addressed done_main trigger helpers (`_get_trigger_paths`, `_trigger_paths_for`, `_fire_done_main_triggers`). | Dropped hardcoded `src.config.task_board_paths` / host repo `data/` literal (Class 3 local host paths). | `THALAMUS_DATA_DIR`, `THALAMUS_DB_PATH`, `THALAMUS_PROJECT_ROOT`, `THALAMUS_TRIGGER_PATHS` (with `VETKA_TRIGGER_PATHS` fallback), plus injectable `production_db` and `trigger_names`. |
| `core/runtime_junk.py` | `src/thalamus/core/runtime_junk.py` (95 LOC) | **2: THALAMUS module** | Runtime litter basename set (`chat_history.json`, `.agent_lock`, `.thalamus_role_state.json`, `.vetka_role_state.json`, `CLAUDE.md`, `AGENTS.md`), `is_runtime_junk`, `split_junk`, `hygiene_verdict`. | None (0 `src.*` imports in source). | Optional `extra_basenames` parameter lets host environments add local runtime artifacts without editing core. |
| `core/inline_reports.py` | `src/thalamus/core/inline_reports.py` (246 LOC) | **1: core** | `task_reports` table DDL (`ensure_schema`), atomic submission (`write_submission`), `read`, `remove`, `is_inline`, `argument_problem`, `complete`, `set_keep`, `purge`, `purge_door`, `collect_expired`. | Dropped dependency on `report_class.py` (which pulls git subprocess helpers) by reading `contract.result_class_of(task) == "report"` directly. | Pure SQLite + `contract` dependency; no git or MCP coupling. |
| `core/task_repo.py` | `src/thalamus/core/task_repo.py` (136 LOC) | **2: THALAMUS module** | Fail-loud git checkout resolution for code-agent tasks (`task_repo`, `is_main_repo`, `task_repo_or_main`, `resolved_task`, `resolve_branch_head`, `verify_root`, `LEGACY_CHECKOUT_LABELS`). | Dropped hardcoded imports of `src.orchestration.project_repos` (Class 3 project checkout table) and `src.orchestration.task_board.PROJECT_ROOT`. | `set_project_repo_resolver(fn)`, `set_main_root_resolver(fn)`, plus per-call `resolver=` and `root=` kwargs. Fails loud when no resolver is configured for a non-empty `project_id`. |
| `core/migrate.py` | `src/orchestration/task_board_migrate.py` (470 LOC) | **1: core** | Standalone SQLite helpers (`connect_db`, `ensure_schema`, `task_to_row`, `row_to_task`, `save_task`, `delete_task`, `load_task`, `load_all_tasks`, `query_tasks`, `save_settings`, `load_settings`, `get_task_count`, `get_status_counts`) and JSON<->SQLite migration + verification + CLI (`python -m thalamus.core.migrate`). | Dropped hardcoded `Path(__file__).parents[2]/data/...` CLI default (Class 3 repo layout). Synced `domain` column into `INDEXED_COLUMNS` and `ensure_schema` (was missing vs Migration 11). | CLI defaults resolve via `paths.default_board_db()` / `default_board_json()`. |
| `core/lineage.py` | `src/thalamus/core/lineage.py` (493 LOC) | **1: core** | `LineageMixin`: `TASK_EDGE_PREDICATES`, `link_tasks`, `get_task_edges`, `get_subtasks`, `get_ancestors` (cycle-safe), `get_siblings`, `get_tree`, read-only `roadmap_export` (with `related_to` edge traversal), `roadmap_import`, `_save_extra`. | None (0 `src.*` imports in source). Replaced inline `__import__("re")` with module-level compiled regexes. | Pure SQLite mixin; expects host class to provide `db`, `tasks`, `get_task`, `_row_to_task`, and (for `roadmap_import` new-task creation) `add_task`. |
| `core/store.py` | `src/thalamus/core/store.py` (994 LOC) | **1: core** | `StoreMixin`: `_ensure_schema`, schema versioning and Migrations 1..14 (`tasks_fts`, `notifications`, `agents`, `audit_log`, `memories`/`memory_snapshots`/`memory_calls`/`memories_fts`, `task_pins`, `engram_cache`/`engram_cache_fts`, `token_usage`, `reflex_events`, `task_edges`, `domain` column, `execution_mode` alias rename, `debriefs`/`debriefs_fts`, `parent_task_id` VIRTUAL generated column), FTS5 incremental indexing & `search_fts`, `_task_to_row`, `_row_to_task`, atomic `_save_task`. | Dropped hardcoded YAML seeding in `_sync_roles_table` (`src.services.agent_registry._DEFAULT_REGISTRY_PATH`, `role_table`, `role_zone` — Class 2/3 coupling). Dropped monolith facade back-imports (`src.orchestration.task_board`). Removed duplicate dead second `if current < 2:` block and fixed Migration 6/7 ordering. | `EnginePorts.on_sync_roles(db)` hook (no-op default). Direct imports from `contract` and `fts_query`. |
| `core/debrief_mixin.py` | `src/thalamus/core/debrief_mixin.py` (621 LOC) + constants from `src/orchestration/task_board.py:6594-6664` | **2: THALAMUS module** | `DebriefMixin`: canon `debriefs` + `debriefs_fts` + `debrief_counters` tables, `_resolve_debrief_answers` (G71 leak guard + `commit_manifest.touched` precedence + `handoff_note` fallback), `_persist_debrief_or_shout`, `_route_debrief` (canon + ENGRAM L1), `query_debriefs` (canon + ENGRAM merge), `_check_debrief_silence`, plus self-contained `_DEBRIEF_QUESTIONS`/`_DEBRIEF_GENUS` constants. | Dropped hardcoded `src.orchestration.resource_learnings.get_learning_store` (Qdrant L2 singleton) and `src.services.smart_debrief._create_auto_tasks`. | `EnginePorts.on_debrief_l2_store(text, category, task_id, session_id, files, metadata)` and `EnginePorts.on_debrief_auto_task(report_payload, board, source_task_id)` — both optional no-op defaults. |
| `core/board_base.py` | `src/orchestration/task_board.py` lines `835-943`, `1007-1276`, `1515-1620`, `1955-2095`, `4599-4623` | **1: core** | `TaskBoardBase(StoreMixin, LineageMixin, DebriefMixin, ThreadedConnectionMixin)`, `_generate_task_id`, `RepeatedFailureGuard`, `__init__` with WAL SQLite + migrations + JSON auto-migration + G108 weakref finalizer, `_connect`, `close`, `get_task`, `_delete_task`, `_load_all_tasks`, `_load_task`, `_save_settings`, `_load_settings`, `_migrate_json_to_sqlite`, `get_token_usage`. | Left out: hardcoded `PROTECTED_WORKTREES` role roster (`cut-engine`, `cut-media`, `cut-ux`, `cut-qa`, `cut-qa-2`, `harness` — Class 3 local settings); Sherpa/preset defaults (`dragon_silver` — Class 3); `src.orchestration.event_bus` eager import; `_stale_guard.autorecover_or_shout` direct call; `_get_dirty_main_watchdog_config` (`agent_registry`); and workflow knots (`notify`, `update_task`, `heartbeat`, `claim_task`, `add_task`, `complete_task` — scheduled for Slices 2–3). | `EnginePorts` injected at `TaskBoardBase(board_file=..., ports=...)`: `event_bus_factory`, `on_stale_autorecover`, `on_enforce_merge_horizon`, `on_sync_roles`, `on_debrief_l2_store`, `on_debrief_auto_task`. |

---

## Anomalies & Atavisms Observed in `vetka_live_03` (For Future Back-Port Cleanup)

Non-emergency defects discovered while reading `vetka_live_03` @ `33c4b6d0e` (recorded here so the eventual back-port cleans them out; none currently crash live agents):

1. **Duplicate Migration 2 in `src/thalamus/core/store.py:175-259`:** Two consecutive `if current < 2:` blocks define slightly different `notifications` schemas (`is_read` present in the first, absent in the second). The second block is unreachable on creation because the first creates the table, making lines 220–259 dead code. Cleaned in `thalamus-beta`.
2. **Migration 7 placed before Migration 6 in `src/thalamus/core/store.py:415-502`:** On a fresh DB (`current == 0`), Migration 7 runs first and sets `schema_version = 7`, then Migration 6 runs (because local `current` is still `0`) and downgrades `schema_version` back to `6` before Migration 8 bumps it to `8`. Fixed to strict monotonic order `1..14` in `thalamus-beta`.
3. **Missing `domain` column in `src/orchestration/task_board_migrate.py`:** `StoreMixin.INDEXED_COLUMNS` includes `domain` (added by Migration 11), while `task_board_migrate.INDEXED_COLUMNS` and `_SCHEMA_SQL` still omit it (19 vs 20 columns). Synchronized in `thalamus-beta/engine/thalamus/core/migrate.py`.

---

## Planned Extraction Queue & Cross-Referenced Historical Zeta Tasks

| Slice | Scope | Historical Zeta Tasks to Audit Along the Way |
|---|---|---|
| **Slice 1** *(this commit)* | Foundation package, storage/migrations/lineage/debrief, 3-column ledger, no-MCP import blocker scaffold | — |
| **Slice 2** | Core Knots 1–3: `notify`, `update_task`, `heartbeat` + direct covering tests | `tb_1791257148_85386_4` (G211 P1 notifications inbox `count=0`) |
| **Slice 3** | Core Knots 4–6: `claim_task`, `add_task`, `complete_task` + **G173 no-MCP `add -> claim -> complete` green** | `tb_1784079896_4468_1` (REFLEX tool hints / admission) |
| **Slice 4** | Anti-duplicate decision logic doc + local SQLite embeddings + FTS5 fallback + optional Qdrant port | — |
| **Slice 5** | Standalone MCP door (`_handle_task_board_impl` split), `SessionInitTool` read/bind split, pluggable THALAMUS modules | `tb_1784078563_4468_1` (Hermes minimal toolset), `tb_1784079896_4468_1` (REFLEX admission) |
