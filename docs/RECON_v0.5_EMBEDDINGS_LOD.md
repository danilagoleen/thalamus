# THALAMUS β v0.5 — Reconnaissance: Gemma/Qdrant Embeddings, VETKA 3D UI Label Championship & Form-over-Color Grammar

**Task:** `tb_1797108304_33315_1` (child of `tb_1796803740_89029_1`)  
**Date:** 2026-12-12 · **Role:** `Zeta`  
**Boundary:** Strictly read-only inspection of `vetka_live_03` and local services (`Qdrant`, `Ollama`, `~/.vetka/task_vectors.json`). Zero writes to VETKA.

---

## 1. Existing VETKA Embedding Infrastructure (Zero-Friction Modular Reuse)

### Measured Live Inventory
1. **Local Gemma Task-Title Vector Cache — `~/.vetka/task_vectors.json`** (maintained live by `vetka_live_03/src/thalamus/core/task_recall.py` + `scripts/recall_semantic.py`):
   - **Model:** `embeddinggemma:300m` via Ollama (`http://localhost:11434/api/embed`), raw **768-dim** float vectors (`Cosine`).
   - **Format:** `{ "<task_id>": { "h": "<sha1_12>", "v": [768 floats] }, ... }` (14 MB, bounded to newest **2,000** tasks).
   - **Live coverage on our real 935-node board slice:** **697 / 935 tasks (74.5%)** already have precomputed Gemma vectors on disk — **0 ms** embedding cost, **0 network calls**, **0 writes**!
   - **Verified semantic quality on real `cut-player-mcp` roots (direct cosine measurement):**
     - `[INDEX] Camera motion by PHASES` → `cos=0.682` `[INDEX] Camera moves and motion phrases`, `cos=0.628` `[INDEX] In-frame events`, `cos=0.529` `[INDEX] Cut review command`, `cos=0.520` `[INDEX] Rhythm command`.
     - `[EP-01] media_time: clip start` → `cos=0.538` `[EP-01] interview layer`, `cos=0.514` `[EP-01] frames without faces`, `cos=0.513` `[EP-01] id_model2_v1`, `cos=0.502` `[EP-01] focus check`.
     - `[INDEX] Recompute stale phrases + faces` → `cos=0.506` `[INDEX] Layer staleness fix`, `cos=0.491` `[CUT index] Scene map probe`, `cos=0.473` `[INDEX] Multicam sync step`.
   - **Calibrated thresholds from VETKA `task_recall.py`:** noise ceiling on titles is `0.25–0.38`; true thematic siblings sit at `0.42–0.75`. Therefore `SEMANTIC_SIBLING_MIN_COS = 0.44` (same project) cleanly pulls `[EP-01]` and `[INDEX]` trees into adjacent semantic neighborhoods without false merges.

2. **Live Qdrant Server (`http://localhost:6333`):**
   - Running with 12 collections (all 768-dim Cosine). `VetkaResourceLearnings` holds **169,502** debrief/learning vectors keyed by `task_id`, `VetkaTree` holds 7,425 file vectors, `vetka_elisya` holds 5,240 code vectors.
   - Because `task_recall.py` already proved on 2,000 live tasks that **title vectors outperform debrief/description vectors for task similarity** (`0.741` vs `0.586`) and `~/.vetka/task_vectors.json` is an instant read-only file requiring zero server dependency, **reading `~/.vetka/task_vectors.json` directly in Rust** is the cleanest, lowest-friction modular integration! (Qdrant remains available for future v0.6 doc/debrief similarity if needed.)

3. **3-Tier Modular Adapter Design (100% Standalone-Safe):**
   - **Tier 1 (Primary — Desktop Read-Only):** Rust Tauri command `get_semantic_pairs(task_ids, min_cos=0.44, top_k=4)` reads `~/.vetka/task_vectors.json` read-only (`std::fs::read`), normalizes vectors, computes intra-project top-K cosine pairs in `<15ms`, and sends ONLY lightweight `{ a, b, sim }[]` pairs to the UI (never 14 MB of raw vectors).
   - **Tier 2 (Dev Mirror):** `scripts/export_dev_sample.py` exports compact `semantic_pairs` from `~/.vetka/task_vectors.json` into gitignored `src/dev/real-board.json` so browser dev mode uses identical real Gemma neighborhoods (0 bytes leaked into `dist/`).
   - **Tier 3 (Offline / Friend Fallback):** When `~/.vetka/task_vectors.json` is absent (friend's machine or demo DB), `maceLayout.ts` automatically falls back to lightweight deterministic `[TAG]` + title-token cosine similarity in TypeScript so semantic X-ordering always works out of the box.

---

## 2. VETKA 3D UI Label Championship & Foveated LOD (`labelScoring.ts` + `lod.ts`)

Read-only audit of `vetka_live_03/client/src/utils/labelScoring.ts` (Phase 113.3/113.4) and `client/src/utils/lod.ts` (Phase 112.6–112.8) surfaced **5 proven anti-noise mechanisms** we should port directly to THALAMUS β's 2D Canvas:

1. **Hard Chain Gate (`childCount <= 1 → score = 0.0`):**
   - Single-child linear chains are path segments, *not* landmarks. Excluding them from overview label competition immediately eliminates the wall of random single-child titles on the overview map.
2. **Inverse-Density Google Maps Cap (`selectTopLabels`):**
   - `adaptiveMax = clamp(floor(zoomLevel² * 0.25) - floor(log2(max(1, visibleCount / 50))) + 5, 5, 25)`
   - **Crucial insight:** higher visible node density *reduces* label budget, keeping on-screen text calm and nearly constant (~6–9 landmarks at overview → 12–16 mid-zoom → 18–24 close up), never noisy.
3. **Score Hysteresis (`applyHysteresis`, `threshold = 0.10`):**
   - A challenger only displaces an existing visible label if `newScore > prevScore * 1.10`, else old winners decay smoothly (`* 0.90`). Prevents label popping/flickering during pan and zoom.
4. **Adaptive Foveated Spot (`calculateAdaptiveLOD`):**
   - Smoothstep falloff (`1.0` at viewport center → `0.0` at corners, desktop spot radius `0.85`). Nodes near the user's focal center earn detail and crisp labels while peripheral nodes remain quiet minimalist geometry.
5. **Golden Angle / Fibonacci Distribution (`137.508°`):**
   - Deterministic spatial staggering without flicker.

---

## 3. v0.5 Architectural Blueprint (Form-over-Color, Calm Motion & Focus Bloom)

Synthesizing the recon findings with operator design principles (Johannes Itten × Fibonacci, form/texture over color/text, zero extra HUD bars):

1. **Calm Hover (Zero Strobe):**
   - Hovering a node or edge **never dims** the rest of the map. Instead, a smooth rAF-interpolated `hoverGlow` (`~180ms` in / `~240ms` out) softly illuminates only the hovered node and its direct connections. Full X-ray dimming happens **only on explicit click**.
2. **1-Click Focus Bloom Animation (2-Click = Floating TaskWindow):**
   - Single-clicking any task, tree root, or branch triggers a smooth spring animation (`curX/curY` lerping cleanly toward bloom targets):
     - Camera smoothly zooms in to frame the tree;
     - Narrow vertical sticks **bloom horizontally** into a spacious, non-overlapping botanical fan (preserving exact `Y = time`!);
     - Distant `task_edges` relatives **glide gently toward the flanks** of the focused tree so you see the full family without zooming out to `0.07×`;
     - Unselected projects recede softly into deep graphite depth (quiet spotlight depth — zero extra HUD strips!);
     - `Esc` or empty-canvas click smoothly folds everything back to exact true map coordinates.
3. **Tapered Botanical Trunks (Leonardo/Fibonacci Rule) — No More Sticks or Glass Test-Tubes:**
   - Replace uniform wires and tall narrow rectangles with **tapered organic trunks**: stroke width scales with `sqrt(subtreeSize)` at the root (`~3.4px` for a 63-task trunk) and **tapers smoothly down to `0.65px` hairlines** at leaf twigs, flaring earlier along graceful MACE S-curves.
   - Remove rectangular "test-tube" canopy boxes around narrow chains; show subtle open crown arcs / landmarks ONLY on genuinely branching crowns (`subtreeSize >= 6`), ranked by VETKA's Label Championship.
4. **Form & Texture over Color (Itten Monochrome Restraint):**
   - Neutral deep graphite-obsidian canvas (`#07080b` → `#040507` — remove the blue cast).
   - **Status encoded by shape/fill, not rainbow colors:**
     - `done / verified`: solid matte alabaster-silver dot (`●`)
     - `pending / queued`: hollow open circle (`○`)
     - `claimed / in_progress`: concentric radar target (`◉`) — **1 warm muted gold accent**
     - `needs_fix / blocked / failed`: crisp rotated diamond/notch (`◆`) — **1 muted terracotta alert accent** (red actually means alert!)
     - `capsule / hold`: dashed ring (`⧗`)
   - **Edge kinds encoded by line texture (not floating text spam):**
     - `parent → child`: solid tapered botanical curve
     - `depends_on / next_after`: crisp directional dotted flow + small arrowhead
     - `regression_of`: tight double-dash
     - `related_to`: whisper-fine long-dash arc (stronger lateral contrast so X-relations read clearly alongside Y-trunks!)
5. **Clear Project Boundaries Along X Without Extra Chrome:**
   - Whisper-subtle alternating vertical graphite bands + hairline vertical territory borders + high-priority uncontested Project Landmark anchors (won via Label Championship, never obscured by node dots) — zero extra horizontal toolbar strips!
