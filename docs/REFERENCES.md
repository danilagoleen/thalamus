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

---

## Scientific, Mathematical & Visual Design References (v0.2–v0.10)

Curated theoretical foundations applied across THALAMUS β for future papers, talks, and architecture presentations:

| Author / Work | Year | Core Principle | How THALAMUS β Applies It |
|---|---|---|---|
| **Kozo Sugiyama**, Shojiro Tagawa & Mitsuhiko Toda — *Methods for Visual Understanding of Hierarchical System Structures* (IEEE Trans. SMC) | 1981 | Layered DAG drawing with barycenter crossing minimization along the transverse axis. | Weighted barycenter X-seriation (`maceLayout.ts`) minimizing cross-project & sibling edge crossings while locking Y strictly to continuous time. |
| **Moritz Stefaner** — *MACE Taxonomy Visualization* (`truth-and-beauty.net/projects/mace`) | 2008 | Organic radiating filaments, concentric proportional hub rings, calm dark canvas, Matryoshka progressive unfolding. | Visual grammar of THALAMUS β: concentric rings strictly proportional to `directChildrenCount`, delicate MACE filament fans, and **v0.9 Pure Outward-Swelling MACE Cubic Beziers (`c1x = x0 + 0.14·dx, c2x = x1`, `β = 0`)** shared identically across Pass 4 & Pass 5 (zero zoom-tier snap, zero crossings). |
| **Danny Holten** — *Hierarchical Edge Bundles: Visualization of Adjacency Relations in Hierarchical Data* (IEEE InfoVis / TVCG) | 2006 | Routing non-tree adjacency edges as B-splines through the hierarchy's Lowest Common Ancestor (LCA) / spine with bundling strength `β ∈ [0, 1]`. | Used on hover & 1-click Focus Bloom (`task_edges` glow cleanly with directional arrowheads and predicate badges while staying 100% silent at rest). |
| **Sergei Bernstein** (1912) / **v0.8 Dead-End Audit** (*Bernstein Basis 75% Midpoint Limit*) | 1912 / 2026 | For any single cubic Bezier $B(0.5) = \frac{1}{8}P_0 + \frac{3}{8}C_1 + \frac{3}{8}C_2 + \frac{1}{8}P_1$, intermediate inward bundling (`β = 0.68`) on disconnected multi-root forests (`HARNESS` ~40 roots, `cut-player-mcp` ~35 roots) stops 25–40% short of the centerline and collides with outward-curving short branches (`β = 0`), creating crossings (halfway compromise) and requiring a fake glowing haze column. | **Superseded by v0.9 (Knight's Move):** eliminated all inward vascular braiding (`β = 0`), resting intra-project cobwebs, and decorative glowing trunk haze. |
| **Edward Tufte** — *The Visual Display of Quantitative Information* (*Rug Plot / Range-Frame / High Data-Ink Ratio*) & *Beautiful Evidence* (*Sparklines*) | 1983 / 2006 | Every pixel of structural ink should carry real data; rug plots place calibrated micro-ticks along an axis to reveal true event density, bursts, and quiet gaps directly in context. | **v0.9 Per-Project Timeline Spine:** replaces the fake trunk on multi-epic projects with a **crisp 1px architectural Project Timeline Axis** stamped with real **Tufte Rug-Plot micro-ticks** strictly for THAT project's own task timestamps (`CountryRegion.eventTicks`), honest horizontal epic birth leaders right at `created_at` (`ey`), and interactive hover-scrub + click opening a **project-scoped `TimeSliceWindow`** (`▶ HARNESS · Nov 03 ± 1d`). |
| **Miroslav Fiedler** — *Algebraic Connectivity of Graphs* (Czechoslovak Mathematical Journal) | 1973 | The **Fiedler vector** (eigenvector of the 2nd smallest eigenvalue `λ₂` of the graph Laplacian `L = D − W`) yields the optimal 1D spectral bisection / linear ordering of a similarity graph. | Implemented in `src/engine/spectral.ts`: projects each project's Gemma (`embeddinggemma:300m`, 768-dim) cosine + structural affinity graph onto its 1D Fiedler axis (`L_sym`) for honest semantic poles (`← TDD · THALAMUS×CUT →`, `← EDIT · EP-01 →`, `← DOC · RECON →`, `THALAMUS →`). |
| **Leonardo da Vinci** — *Rule of Trees* (*Notebooks* / *Treatise on Painting*) | ~1500 | Cross-sectional area conservation from trunk into branches (`d² ≈ Σ dᵢ²`); bold trunk tapering organically into fine twigs. | Tapered botanical Bezier ribbons (`drawTaperedBezier`) whose width (`wStart ∝ √subtreeSize`) and subtle luminance emerge **strictly from real `parent → child` lineages**. |
| **Johannes Itten** — *Kunst der Farbe* (*The Art of Color*) | 1961 | Contrast discipline: color loses signaling power when overused ("red does not attract attention in a circus"). | Pure neutral graphite-obsidian monochrome (`#050507`) with **muted terracotta (`◆`, `#c87478`)** reserved as the **sole color accent** strictly for alerts (`needs_fix` / `blocked` / `failed`), and breathing luminous white for active agents. |
| **Jacques Bertin** — *Sémiologie Graphique* | 1967 | **Visual variable hierarchy:** planar position `(X, Y)` outranks size, shape, texture, and color; never fabricate links for visual symmetry. | Strict spatial grammar (`Y` = time, `|x - trunkX|` = hierarchy depth, hemisphere = Gemma Fiedler semantic pole), shape-encoded statuses (`●`, `○`, `◉`, `◆`, `◌`), and honest single-epic rendering (`THALAMUS-BETA` has zero vertical axis). |
| **VETKA 3D UI** — *Label Championship & Adaptive Foveated LOD* (`client/src/utils/labelScoring.ts`, `lod.ts`) | 2026 | Hard Chain Gate (`childCount ≤ 1 → score 0` at overview), inverse-density Google Maps label cap (`6..24`), `+10%` score hysteresis, and smoothstep center-to-edge foveation. | Ported to 2D Canvas (`src/engine/labelChampionship.ts`) to keep overview maps calm (~4–8 landmarks) and prevent label popping during camera motion. |
| **VETKA Summer Blueprint** (`12_process-context_nano-10.jpg`, `07_Context and Pipelines`) | 2026 | Project timeline spine growing upward in time with outward radial boughs (`1 → 2 → 3 → 4 → 5 → GOAL`) and fractal `8–9` LOD (`8–9 trees → 8–9 boughs → 8–9 subtasks`). | Direct structural inspiration for the radial-depth canopy and project timeline spine architecture. |
| **Ben Shneiderman** — *Direct Manipulation: A Step Beyond Programming Languages* (IEEE Computer) | 1983 | Replace indirect toolbar buttons and duplicate chrome with direct interaction on the visual objects of interest themselves (rapid, reversible, immediate visual feedback). | **v0.10 Direct Manipulation HUD:** removed top `Gaps` button & bottom project dock; clicking any `[〰 Xd]` zigzag seam on the Y-axis unfolds/folds that individual gap; clicking any project on the single-line X-synced Territory Horizon Rail filters (1×) or focuses (2×) it; off-screen game-HUD edge arrows (`‹` / `›`) glide straight to off-screen territories. |
| **Don Norman** — *The Design of Everyday Things* (*Signifiers, Affordances & Conceptual Models*) | 1988 / 2013 | Every visible signifier should earn its pixel without redundant text noise; pair clean iconic signifiers with immediate discoverable feedback. | **v0.10 HUD Semiotics & Brand Mark:** minimalist 7-primitive VETKA-lineage Theta (`Θ`) SVG logo serving as the `Home` reset button (`0`), unified `1.35px` linear white SVG iconography replacing verbose HUD text, Premiere Pro-style fast obsidian tooltips (`Function Name  [Key]`), and quiet `?` gesture cheatsheet. |
