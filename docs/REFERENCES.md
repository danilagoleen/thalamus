# References collected for THALAMUS β v0.1

Task: `tb_1796803740_89029_1` (project `THALAMUS-BETA`), Zeta, 09.12.2026.
Every path below was read before v0.1 was designed. Line counts are the
measurement of 09.12.2026 from the main checkout.

## Documents

| Document | What it gives β |
|---|---|
| `docs/200_taskboard_forever/THALAMUS_STANDALONE_RECON_2026-12-08.md` | The measured boundary of a standalone THALAMUS: `src/thalamus/core` = 130 modules / 37 439 lines, 73 imports of the monolith, one `task_board_tools` import pulls 151 VETKA files / 72 145 lines through package `__init__`s. Also the list of what is dead weight and the load measurements. |
| `docs/200_taskboard_forever/RECON_MCP_TOPOLOGY_THALAMUS_2026-12-08.md` | Which MCP pieces are VETKA's and which are the board's; why a standalone product must not drag the whole MCP stack. |
| `docs/200_taskboard_forever/RECON_THALAMUS_UI_LINEAGE.md` | The lineage of THALAMUS UI ideas and where they contradict each other (zoom vs click, Y axis meaning, LOD, chat). v0.1 picks one answer per contradiction instead of carrying all of them. |
| `docs/press_content/recon_verification/RECON_THALAMUS_STANDALONE.md` | The old standalone design recon (May 2026): windows, tree, chat-as-task, phases. History, not orders. |
| `docs/200_taskboard_forever/THALAMUS_BLUEPRINT.md` | The canonical THALAMUS model (572 KB, v1.0-DRAFT): entities, board verbs, memory boundary, §24 decisions D1–D19. β takes the model, not the monolith. |
| `docs/200_taskboard_forever/ARCHITECTURE_TASKBOARD_BIBLE.md` | The board's own architecture history: doors, statuses, merges, letters. Reference for semantics of fields β displays. |

## Code

| Path | Size 09.12 | What β takes from it |
|---|---|---|
| `src/thalamus/core/` | 134 files, 38 310 lines | The board's own core: task tree, pins, letters, statuses. β re-reads the *ideas* and the schema usage; it does not import VETKA. |
| `src/orchestration/task_board.py` | 13 286 lines | The board monolith: the single source of truth for what a task record is and how statuses move. β reads it as a specification of the schema, never as a dependency. |
| `src/mcp/tools/task_board_tools.py` | 8 707 lines | The MCP door: field names, defaults, filters, answer shapes. β's Rust commands mirror the read-only subset (`get`, `list`, `get_tree`, `get_subtasks`, `search_fts`, pins, notifications). |
| `src/mcp/tools/session_tools.py` | 3 463 lines | `session_init`: how a pin and role context are assembled, what a role sees on entry. β's "pinned tasks" panel follows the same shape. |
| `data/task_board.db` | ~6 150 tasks | The live schema: `tasks`, `task_edges`, `task_pins`, `task_pin_versions`, `notifications`, `debriefs`, `memories`, `roles`, `audit_log`, FTS tables. β's fixture is built from this schema only, never from live rows. |
| `cut-player-mcp/ui/index_ui/index.html` | 44 KB | The CUT team's index window — the UI reference the operator named. Its rule: **Y = time only**, X = rank step inside one link kind, canvas for the spine and DOM cards for detail, zoom in pixels-per-second. β borrows exactly that discipline for the task tree. |

## What is deliberately not referenced

The VETKA MCP server, the bridge, the merge station, worktrees, role memory
services, gates. A standalone viewer needs none of them, and β must never
become a second writer to the live board.
