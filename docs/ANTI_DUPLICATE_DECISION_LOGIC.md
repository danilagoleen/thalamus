# THALAMUS Anti-Duplicate Decision Logic

> **Parent Task:** `tb_1797262036_39788_1`  
> **Slice Task:** `tb_1797265526_74029_1` (Slice 4)  
> **Reference Source (READ-ONLY):** `vetka_live_03` `main` @ `a401e3c39`  
> **Standalone Implementation:** `thalamus-beta/engine/thalamus/core/{embeddings,sentinel_economy,passive_pairs,dedup,dedup_mixin}.py` + `modules/qdrant_backend.py`

---

## 1. Purpose & Design Invariants

The THALAMUS anti-duplicate subsystem prevents duplicate task creation across multi-agent fleets **without** blocking legitimate work or paying multi-second LLM/embedding stalls on the hot path.

Five measured invariants govern the design (inherited from `vetka_live_03` G62, G111, G112, G184.8.17, G205, and `tb_1794726090_44881_1`):

1. **Corpus-independent lexical verdict (`G112`):** Lexical duplicate decisions use **term coverage** (fraction of significant query terms found in the candidate title), never raw FTS5 BM25 rank (BM25 scales with corpus size and inverted sign bugs silently discarded verbatim duplicates). BM25 rank is retained only as a tie-breaker.
2. **Read-only hot path (`G111`):** Anti-duplicate checks on `add` never rebuild the FTS index and never embed an unbounded pool inline. Incremental embedding indexing is capped at `BUILD_BUDGET = 8` missing tasks per call.
3. **Fail-open, never fail-silent (`G60` / `G62`):** When no embedding model is configured or an embedder errors, semantic search never blocks task creation, **but** always reports explicit diagnostics (`status: "no_provider" | "embed_failed" | "error"`) and (for precheck/search) falls back to FTS5 lexical matching.
4. **Gate before birth, not advice after (`G184.8.17`):** Post-creation warnings are routinely ignored by agents; the Sentinel gate holds creation *before* `INSERT` whenever an arc resolves (or a strong semantic twin `>= 0.90` is found) and requires an explicit author verdict (`narrowed`, `linked`, or `new`).
5. **Passive calibration telemetry (`G205`):** Every `precheck_dedup`, hard-dedup refusal, and `add` records the solver's full score distribution (including `< 0.50` misses) into `passive_pairs` and `tasks.extra.dedup_pair` so thresholds can be calibrated from real outcomes.

---

## 2. End-to-End Decision Flow

```mermaid
flowchart TD
    A["Incoming action=add(title, desc, parent_task_id, force_create)"] --> B{"force_create?"}
    B -- "No" --> C["Layer 1: Hard Dedup Gate<br/>FTS5 prefetch (first 8 words, limit 15)<br/>term_coverage >= 0.75"]
    C -- "Hits >= 1" --> D["REFUSE (success=false)<br/>PRECHECK_DEDUP duplicate_warning<br/>Record passive_pairs(dedup_seen, add_refused)"]
    C -- "0 hits" --> E["Layer 2: Sentinel Gate<br/>Resolve arc (parent_task_id OR ^G<N> title GLOB)"]
    B -- "Yes" --> E2["Sentinel runs for bypass logging only"]

    E -- "Arc resolved" --> F["Collect open children (top 12 by coverage)<br/>+ recall_for_new_task(OR FTS + semantic >= 0.40)<br/>Filter recall open hits to same project<br/>split_auto_seen (parent, own <=30m, own siblings, DEBRIEF)"]
    F -- "Kids & recall both empty" --> K["Proceed to board.add_task(...)"]
    F -- "Has candidates" --> G{"Valid seen/hold_token<br/>+ XOR(narrowed, linked, new)?"}
    G -- "No" --> H["HOLD (success=false)<br/>SENTINEL_HOLD + minted hold_token"]
    G -- "Yes" --> K

    E -- "No arc" --> I["Strong Twin Check<br/>semantic_search(threshold=0.90, limit=5, fallback_to_fts=False)"]
    I -- "Provider unavailable" --> I1["Fail-open + diagnostics.semantic = status<br/>Surface semantic_check note in response"] --> K
    I -- "Twin >= 0.90" --> G
    I -- "No twin >= 0.90" --> K

    E2 --> K
    K --> L["Persist sentinel_verdict / linked edges / sentinel_bypass"]
    L --> M{"Held by Sentinel?"}
    M -- "No" --> N["Attach post-birth recall (G111)<br/>Interleaved lexical OR + semantic >= 0.40"]
    M -- "Yes" --> O["Skip duplicate recall (Sentinel Economy)"]
    N --> P["Layer 5: Record dedup_pair in tasks.extra<br/>Adopt matching passive_pairs(dedup_seen) <= 24h"]
    O --> P
```

---

## 3. Exact Rules & Thresholds

### 3.1 Significant-Term Extraction (`recall_query_terms`) & Term Coverage (`term_coverage`)

Source: `vetka_live_03/src/thalamus/core/add_door_checks.py:36-61, 150-220`.

- **Tokenization:** Replace `[^\w\s]` with spaces, lowercase, split on whitespace.
- **Stopwords dropped:** `RECALL_STOPWORDS` — Russian function words (`после`, `через`, `чтобы`, ...), English function words (`with`, `from`, `that`, ...), and high-frequency board jargon (`task`, `tasks`, `таск`, `задача`, `board`, `борд`).
- **Additional filters:**
  - Pure numeric tokens (`token.isdigit()`) are dropped.
  - Priority labels matching `^[pр][0-9]$` (Latin `P1` and Cyrillic `Р1`) are dropped.
  - Tokens shorter than `RECALL_MIN_TERM_LEN = 4` are dropped **unless** they contain both letters and digits (preserving exact issue identifiers like `G94`, `UI5`, `T8`).
- **Description fallback:** The first 300 characters of `description` are harvested **only if** `title` yielded fewer than `4` unique significant terms; total terms capped at `RECALL_MAX_TERMS = 12`.
- **Term Coverage Formula:**
  $$\text{coverage}(Q, T_{\text{cand}}) = \frac{|\{t \in Q : t \in \text{tokens}(T_{\text{cand}})\}|}{|Q|} \in [0.0, 1.0]$$
  where $Q$ is the deduplicated significant-term list and $\text{tokens}(T_{\text{cand}})$ is the raw lowercased word set of the candidate's title.

### 3.2 Threshold Constants Table

| Constant | Value | Surface | Signal | Action on Trigger |
|---|---:|---|---|---|
| `HARD_DEDUP_COVERAGE` | `0.75` | `add` (`hard_dedup_check`) | FTS5 prefetch (first 8 title words, `limit=15`) + `term_coverage` | Refuse creation (`success=False`, `duplicate_warning`, top 5) unless `force_create=True` |
| `SOFT_DEDUP_COVERAGE` | `0.50` | `precheck_dedup` (`soft_dedup_lookup`) | FTS5 prefetch (first 6 title words, `limit=10`) + `term_coverage` | Advisory warning (`match_type="keyword"`) |
| `SEMANTIC_SEARCH_MIN_SCORE_RAW` | `0.55` | `precheck_dedup` & `search_semantic` | Raw L2-normalized cosine similarity (no whitening; calibrated on 369 paraphrases, G62.4) | Advisory warning (`match_type="semantic"`) / search hit |
| `ADD_RECALL_THRESHOLD` | `0.40` | `add` recall & Sentinel recall (`recall_hits`) | Cosine similarity on title embeddings, interleaved 1:1 with lexical FTS5 OR hits (max `ADD_RECALL_LIMIT = 5` semantic rows, `RECALL_LIMIT = 8` total) | Context rows shown before/after creation |
| `STRONG_TWIN_THRESHOLD` | `0.90` | `add` without arc (`strong_twin_hold`) | Cosine similarity on title embeddings (`limit=5`, calibrated on 5,729 tasks: 5.5% stop rate) | `SENTINEL_HOLD` (`via="semantic_twin"`) requiring author verdict |
| `FLOOR_THRESHOLD` | `0.33` | Low-level `semantic_search` floor | Raw cosine similarity lower bound | Explicit override floor for callers like `suggest_links` |
| `OWN_FRESH_MINUTES` | `30` | Sentinel economy (`split_auto_seen`) | Same `created_by`, `0 <= age <= 30 min` | Moves task ID from `required_ids` to `auto_seen` |
| `SENTINEL_MAX_SHOWN` | `12` | Sentinel arc presentation | Top open children sorted by `term_coverage` desc (stable tie-break by creation order) | Truncates list and sets `truncated=True`, `hidden_count=N` |
| `ADOPT_WINDOW_H` | `24` | `passive_pairs` adoption | Same `(role, normalized_title_key)` within 24 h | Attaches prior `precheck`/`add_refused` observations to `tasks.extra.dedup_pair.prior` |
| `KEEP_DAYS` | `14` | `passive_pairs` pruning | Pruned every 50 inserts (`ts < now - 14d`) | Bounds telemetry table size |

### 3.3 `precheck_dedup` Decision Logic

Source: `vetka_live_03/src/mcp/tools/task_board_tools.py:6707-6747`.

1. Require non-empty `title`.
2. Run keyword lookup (`soft_dedup_lookup(board, title)`): first 6 title words via `board.search_fts(..., limit=10)`, keep candidates with `term_coverage >= 0.50`, label `match_type="keyword"`, sort by `(-coverage, bm25_rank)`.
3. Run semantic lookup (`semantic_search(board, title, limit=5, filter_project_id=project_id, min_score=0.55)`):
   - Merge by `task_id`: if a candidate was already found by keyword, keep the keyword entry; otherwise append `{task_id, snippet, score, match_type: "semantic"}`.
   - **Zero-Model Fallback (Standalone THALAMUS):** If no `EmbeddingProvider` is configured (or embedding fails), `semantic_search(..., fallback_to_fts=True)` runs an OR-query FTS5 fallback over `recall_query_terms(title)` ranked by `term_coverage >= 0.50`, labeling hits `match_type="fts5_fallback"` and reporting explicit `semantic: {status: "no_provider", fallback: "fts5"}` diagnostics so standalone boards without an embedding model still catch lexical duplicates cleanly.
4. Cap merged hits at `8`. Return `possible_duplicates: {message, tasks}` if non-empty, else `possible_duplicates: None`.

### 3.4 Sentinel Gate & Economy (`sentinel_check` + `sentinel_economy`)

Source: `vetka_live_03/src/thalamus/core/add_door_checks.py:444-850`, `src/thalamus/core/sentinel_economy.py`.

1. **Arc Resolution (`sentinel_arc_of`):**
   - If `parent_task_id` resolves via `board.get_task(parent_task_id)`, return `{arc_id: parent_task_id, arc_title, via: "parent"}`.
   - Else if `title` starts with `^G(\d+(?:\.\d+)*)\b`, walk prefix segments from most specific to least specific (`G184.8.17` -> `G184.8` -> `G184`) and find the oldest matching task (`WHERE title GLOB '<prefix> *' ORDER BY created_at LIMIT 1`), returning `via: "title"`.
   - Else no arc -> delegate to `strong_twin_hold` (semantic cosine `>= 0.90`, `fallback_to_fts=False`).
2. **Open Statuses:** `pending`, `queued`, `claimed`, `running`, `done_worktree`, `need_qa`, `needs_fix`. Closed tasks (`done_main`, `verified`, `cancelled`) may appear in `recall` for context (`presented_ids`), but are **never** placed in `required_ids`.
3. **Cross-Project Recall Filtering (`same_project_open`):** When the arc task has a non-empty `project_id`, open recall rows belonging to a *different* project receive a `reference_only` note and are excluded from `required_ids`.
4. **Auto-Seen Partition (`split_auto_seen`):** Moves the following IDs from `required_ids` to `auto_seen` (still visible in `presented_ids`, no manual listing needed):
   - The explicit `parent_task_id` passed by the caller (not title-inferred arcs).
   - Tasks with `created_by == author` created within `OWN_FRESH_MINUTES = 30`.
   - Tasks with `created_by == author` sharing the same explicit `parent_task_id` (arc siblings of any age).
   - Observation records (`title` starts with `[DEBRIEF]` or tags contain `"debrief"`).
5. **Hold Token (`mint_hold_token` / `with_token_seen`):**
   - Base64url-encoded compact JSON: `{"v": 1, "req": required_ids, "arc": arc_id, "fp": sha256(norm(title) + "\n" + norm(description))[:16]}`.
   - On retry, `with_token_seen` verifies `v == 1` and matching `fp`, then intersects `req` with the fresh `required_ids` (so any newly created open sibling between hold and retry is NOT covered and still triggers a missing-ID error).
6. **Verdict Validation (`sentinel_verdict_error`):**
   - Every ID in `required_ids` must be covered by `seen` (list, JSON list string, or comma/space-separated string) or valid `hold_token`.
   - Author must supply **exactly one** of:
     - `narrowed`: non-empty string explaining scope narrowing (stored up to 2,000 chars).
     - `linked`: list of `{task_id, predicate}` where `predicate` is in `TASK_EDGE_PREDICATES` (`duplicate_of`, `supersedes`, `depends_on`, `related_to`, `regression_of`) and `task_id` exists; edges are created immediately after task birth.
     - `new`: non-empty string explaining why this work does not overlap.
   - Zero or multiple verdicts return an error.

### 3.5 Passive Pairs Calibration (`passive_pairs`)

Source: `vetka_live_03/src/thalamus/core/passive_votes.py`.

- Table `passive_pairs(id, kind, role, task_id, key, payload, ts)` with index `idx_passive_pairs_kind_role(kind, role, ts)`.
- `dedup_observation(board, title, description, surface)`:
  - `surface="add"`: first 8 title words, FTS `limit=15`, terms from `title + description`.
  - `surface="precheck"`: first 6 title words, FTS `limit=10`, terms from `title` only.
  - Records `decision` (`"hard"` if `top_coverage >= 0.75`, `"soft"` if `>= 0.50`, else `"none"`), `top_coverage`, `n_hits`, top 5 `shown`, and `thresholds`.
- `precheck_dedup` and hard-dedup `add_refused` write `kind="dedup_seen"` keyed by normalized title (`_title_key`).
- Successful `add` writes `extra.dedup_pair` (including `force_create` and `prior` adopted within `24h` from `passive_pairs` by updating `passive_pairs.task_id`).

---

## 4. Vector Storage & Fallback Architecture in Standalone THALAMUS

### 4.1 Local SQLite Embeddings (Class 1 `core` — Default)

In `vetka_live_03`, task vectors lived in a flat JSON cache (`~/.vetka/task_vectors.json`, which grew to 154 MB before a 2,000-entry cap was added) and two separate search functions (`_semantic_task_search` vs `task_recall.semantic_search`) drifted apart.

Standalone THALAMUS unifies vector storage directly inside the board's SQLite database (`core/embeddings.py`, `SqliteVectorStore`):

```sql
CREATE TABLE IF NOT EXISTS task_embeddings (
    task_id    TEXT PRIMARY KEY,
    model      TEXT NOT NULL DEFAULT '',
    text_hash  TEXT NOT NULL DEFAULT '',
    dim        INTEGER NOT NULL DEFAULT 0,
    vector     BLOB NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_task_embeddings_model ON task_embeddings(model);
```

- **Wire format:** Pre-L2-normalized little-endian IEEE 754 `float32` array (`struct.pack(f"<{dim}f", *unit_vec)`).
- **Footprint:** 2,000 tasks x 768 dims x 4 bytes = **~6.1 MB** in SQLite (vs 154 MB in flat JSON), atomic with the board DB, zero JSON parse cost, and directly readable by both Python (`struct.unpack`) and the Rust/Tauri UI (`f32::from_le_bytes` chunks).
- **Brute-force cosine:** Pure-Python dot product over pre-normalized vectors (`sum(map(operator.mul, q, v))`) with zero `numpy` or third-party dependencies.
- **Incremental indexing:** Keyed by `text_hash = sha1(title[:300])[:12]` + `model`; only missing or modified titles are embedded (up to `BUILD_BUDGET = 8` per hot call, or unlimited for explicit `index_embeddings(budget=0)` backfill).

### 4.2 Zero-Model FTS5 Fallback (Class 1 `core`)

When `EnginePorts.embedding_provider is None` (default standalone install with zero model/Ollama/API keys) or the provider returns `None`/raises:
- `search_semantic(..., fallback_to_fts=True)` and `precheck_dedup` automatically fall back to FTS5 OR-query over `recall_query_terms(query)` scored by `term_coverage`, returning `mode="fts5_fallback"` and `semantic_status="no_provider"` (or `"embed_failed"`).
- `strong_twin_hold` calls `semantic_search(..., fallback_to_fts=False)` so lexical fallback never impersonates a `0.90` semantic twin, while emitting `semantic_check` diagnostics so the skipped semantic check is explicitly announced.

### 4.3 Optional Qdrant Accelerator (Class 2 `THALAMUS module`)

Qdrant remains a first-class **optional** backend (`thalamus/modules/qdrant_backend.py`, installable via `pip install thalamus-engine[qdrant]`) implementing the exact same `VectorBackend` protocol:
- Core never imports `qdrant_client`; `QdrantVectorBackend` lazily imports `qdrant_client` only when instantiated without an injected client.
- `qdrant_manifest_entry()` exposes the declarative capability block for THALAMUS and agent manifests (`THALAMUS_VECTOR_BACKEND=qdrant`, `THALAMUS_QDRANT_URL`, `THALAMUS_QDRANT_COLLECTION`, `THALAMUS_QDRANT_API_KEY`).
- `build_vector_backend(db, backend_kind="auto")` defaults to `SqliteVectorStore(db)` unless Qdrant is explicitly configured.

---

## 5. Differences Cleaned Up vs `vetka_live_03`

| Area | `vetka_live_03` @ `a401e3c39` | `thalamus-beta` Standalone |
|---|---|---|
| FTS5 candidate prefetch in dedup | `_hard_dedup_check` (8 words), `_soft_dedup_lookup` (6 words), and `passive_votes.dedup_observation` pass `" ".join(words)` (implicit FTS5 **AND**), which drops `< 1.00` title matches (e.g., 4/5 = `0.80` hard or 3/5 = `0.60` soft) before `term_coverage` ever evaluates them unless non-matching words accidentally appear in the candidate description | Uses `" OR ".join(terms)` (`limit=24`) over `recall_query_terms` (matching G111 `_recall_for_new_task`) so `0.75` hard, `0.50` soft, and `0.0..0.5` calibration buckets actually fire on partial-overlap duplicates |
| Vector persistence | Flat JSON file `~/.vetka/task_vectors.json` | SQLite `task_embeddings` table (little-endian `float32` BLOB) + optional `QdrantVectorBackend` |
| Semantic search paths | Two parallel paths (`_semantic_task_search` in `task_board_tools.py` + `task_recall.semantic_search`) | Single unified `core/embeddings.py::semantic_search` behind `EmbeddingProvider` + `VectorBackend` ports |
| Zero-model operation | Returns empty semantic results; `task_recall.py` eagerly loads `scripts/recall_semantic.py` at import time | Zero external imports; automatic FTS5 `term_coverage` fallback with explicit `mode="fts5_fallback"` diagnostics |
| `passive_pairs` schema coupling | `passive_votes.ensure_schema()` returns `False` if `reflex_events` table is absent, skipping `passive_pairs` writes | `passive_pairs` DDL is decoupled from `reflex_events` and created unconditionally in `StoreMixin._ensure_schema` |
| User-facing strings | Mixed Russian/English | 100% English across code, errors, and diagnostics (keeping Russian stopword coverage in `RECALL_STOPWORDS` for multilingual titles) |
