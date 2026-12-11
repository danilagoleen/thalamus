# THALAMUS β v0.2 — Recon & Approved UI Spec (MACE × Y=Time × Google Maps)

- **Parent task:** `tb_1796803740_89029_1` (`THALAMUS-BETA`)
- **Recon task:** `tb_1797012772_17186_1` (confirmed by operator 2026-12-11)
- **Visual concept:** `docs/concepts/v0.2_mace_ytime.jpg` (adapted from Moritz Stefaner's MACE Taxonomy + `cut-player-mcp/ui/index_ui`)
- **Author:** Zeta, 2026-12-11
- **Boundary:** Strictly read-only on `task_board.db` (`SQLITE_OPEN_READ_ONLY` + temp WAL snapshot fallback). Zero writes, zero VETKA imports, zero MCP bridges inside the app.

---

## 1. Real `task_board.db` Audit (Measured Read-Only, 2026-12-11)

Measured directly against `/Users/danilagulin/Documents/VETKA_Project/vetka_live_03/data/task_board.db`:

| Table | Rows | Key Columns |
|---|---:|---|
| `tasks` | 6,187 | `id, title, description, priority, status, phase_type, complexity, project_id, assigned_to, agent_type, assigned_at, created_by, created_at, started_at, completed_at, closed_at, commit_hash, commit_message, extra, updated_at, domain` |
| `task_edges` | 529 | `id, source_id, target_id, predicate, created_by, note, created_at` |
| `task_pins` | 379 (active: ~15+) | `pin_id, role_id, task_id, context_summary, files_modified, next_steps, pinned_at, unpinned_at` |
| `notifications` | 20,747 | `id, target_role, source_role, task_id, message, ntype, created_at, read_at, target_session, sender_model` |
| `debriefs` | 2,497 | `id, task_id, agent_id, session_id, model_tier, domain, q1_bugs..q4_handoff, q5_hot_files, q5_experience, created_at` |
| `roles` | 27 | `callsign, function, project_id, measured_model, measured_cli, last_activity_at, claims_count, zone, zone_word, zone_at` |

### Key Structural Findings & Anomalies
1. **Timestamp anomalies:** 1 float Unix epoch string (`'1785889740.3505468'`) and 1 empty `created_at` (`tb_1791654032_27281_1`, epoch recoverable from ID). Parser handles ISO-8601, float/int epoch, and `tb_<epoch>_*` fallback.
2. **Real lifespan intervals:** `completed_at` on 3,996 rows, `closed_at` on 4,178 rows.
3. **Hierarchy & Graph:** 1,674 tasks with valid `parent_task_id` (789 parents, depths 0..11, max 28 children); **134 cross-project parent–child pairs**; **8 children older than parent**; 529 `task_edges` (`related_to` 381, `depends_on` 46, `next_after` 38, `regression_of` 31, `supersedes` 26, `duplicate_of` 7; **141 cross-project**, 0 dangling).
4. **Bursts & recent slice:** Peak burst = 78 tasks/hour (`CUT`, `2026-03-24 03:00`). Last 45 days (`since 2026-10-28`): **850 real tasks** (`HARNESS` 375, `cut-player-mcp` 329, `CUT` 70, `cut-player` 48, `CLIENT-HUB` 10, `VETKA` 8, `THALAMUS-BETA` 2, etc.).
5. **D18/D19 alignment (Devin 2026-12-09):** Do not rely on deprecated `owned_paths` (`roles.zone/zone_word/zone_at` replaces it).

---

## 2. Approved v0.2 Architecture: **MACE × `Y = Time` × Google Maps Matryoshka**

### Core Rules (Operator Confirmed 2026-12-11)
1. **Full-bleed 100% Canvas:** No static docked right inspector, no rigid spreadsheet column walls, no decorative audio waveform.
2. **Strict Monochrome Restraint:** Deep midnight-obsidian canvas (`#05080f`), gossamer silver/ice-white Bezier bundles & concentric hub rings (`#d8e2e8`, `#8a97a2`, `#3b4652`). Color is minimized to whisper-subtle status dots/accents (never colorful rainbow).
3. **Open-ended Vertical `Y = Time` (Never a Closed Network Ball):**
   - **Y = continuous time** (piecewise gap-folding optional, ON/OFF).
   - **1-click Y Direction Flip:** Tree Up (`↑` oldest at bottom, newest rising upward) ↔ River Down (`↓` oldest at top, newest flowing down).
   - **Independent Y Time-Scale:** Scroll/pinch zooms Google-Maps-style (X+Y toward cursor); dragging the minimal left Time Ruler (or `Shift + scroll`) stretches/compresses ONLY the Y time axis so dense hours expand effortlessly.
4. **X = Siblings (Sugiyama / Tidy-Tree Crossing-Minimized Allocation):**
   - Projects occupy organic horizontal territories ("Countries") without hard table gridlines.
   - Within each tree, siblings fan horizontally around their parent using tidy subtree width + Sugiyama barycenter ordering to minimize crossings.
   - Parent → Child edges are silky tapered cubic Bezier curves (thickness ∝ subtree mass).
   - Cross-task `task_edges` (`depends_on`, `regression_of`, `supersedes`, `related_to`, `next_after`, `duplicate_of`) stay quiet/hidden at rest (preventing network hairball) and arc luminously on hover/select.
5. **Google Maps Semantic Zoom + Matryoshka Unfolding:**
   - **Level 1 — Страны (Countries / Macro):** Project territories, large serene labels, rising major trunks & gossamer MACE-style filament fans showing density over time.
   - **Level 2 — Города (Cities / Epics & Hubs):** Ringed hub circles (ring radius ∝ descendant mass), epic titles, folded Matryoshka filament fans for child subtrees.
   - **Level 3 — Улицы (Streets / Individual Tasks):** Unfolded sibling leaves, individual task dots/titles, agent handles, timestamps, subtle status glyphs.
   - **Matryoshka Click:** Single-click on any hub smoothly unfolds/folds its subtree right in place AND illuminates its lineage & `task_edges`.
6. **Floating, Draggable Task Windows (Double-Click):**
   - **Double-click** any task opens an independent floating draggable window (drag by header, close with `×` or `Esc`, multiple windows supported to compare tasks!).
   - Full task record: status, priority, project, agent, timestamps + duration, clickable Parent/Children/Edges (jump on map + focus trail `←`), description, completion contract, handoff note, commit info, active pin, notifications, debrief.
   - Minimal floating glass HUD pills on top: Brand/read-only, Open Board, `⌘K` Search, Zoom tier indicator (`Страны · Города · Улицы`), `↑/↓` Time flip, `Fold gaps`, `Pins/Pulse` floating panel toggle, `Table` view toggle.

---

## 3. Engine Decision
- **Layout:** Custom pure TypeScript **Hybrid Sugiyama-X + Continuous Y=Time** engine (`src/engine/`): tidy subtree X allocation + barycenter sibling crossing reduction + piecewise gap-folding `TimeScale` + 3-tier semantic LOD & Matryoshka state — 100% pure functions covered by Vitest TDD contracts.
- **Renderer:** High-DPI HTML5 `<canvas>` 2D (60fps on 6,187+ tasks, razor-sharp retina Bézier fans, concentric rings, typography, hit-testing via spatial grid) + lightweight React overlay for minimal HUD pills and floating draggable Task Windows.

---

## 4. Implementation Steps (TaskBoard Lineage under `tb_1796803740_89029_1`)
1. `tb_1797012772_17186_1` (done): Recon & approved spec (`docs/RECON_v0.2_UI.md` + concept).
2. `tb_1797012961_17186_2`: Read-only Rust backend enrichment (`db.rs`, `lib.rs` — full node metadata, edges with notes, `get_pins`, `get_notifications`) + read-only 45-day real board dev exporter (~850+ real tasks).
3. New child task: **THALAMUS β v0.2 UI & Engine** (Hybrid Sugiyama-X + Y=Time engine with Vitest TDD + MACE High-DPI Canvas + Google Maps semantic zoom + Matryoshka unfold + Floating Draggable Task Windows + real-data visual browser verification).
