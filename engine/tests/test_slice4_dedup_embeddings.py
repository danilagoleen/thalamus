"""Slice 4 tests: anti-duplicate decision logic, local SQLite embeddings, FTS5 fallback & Qdrant port."""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence

import pytest

from thalamus.core import dedup, embeddings, passive_pairs, sentinel_economy
from thalamus.core.board import TaskBoard
from thalamus.core.ports import EmbeddingProvider, EnginePorts, VectorBackend
from thalamus.modules.qdrant_backend import (
    QdrantConfig,
    QdrantVectorBackend,
    build_vector_backend,
    qdrant_manifest_entry,
)


class FakeEmbeddingProvider:
    """Deterministic bag-of-concepts embedder for testing cosine similarity & thresholds."""

    def __init__(
        self,
        vectors_by_keyword: Dict[str, List[float]],
        *,
        model_name: str = "fake-gemma-300m",
        fail: bool = False,
    ) -> None:
        self._map = vectors_by_keyword
        self.model_name = model_name
        self.fail = fail
        self.calls: List[List[str]] = []

    def embed(self, texts: Sequence[str]) -> Optional[List[List[float]]]:
        self.calls.append(list(texts))
        if self.fail:
            return None
        dim = len(next(iter(self._map.values())))
        out: List[List[float]] = []
        for text in texts:
            low = (text or "").lower()
            acc = [0.0] * dim
            matched = False
            for kw, vec in self._map.items():
                if kw.lower() in low:
                    for i, v in enumerate(vec):
                        acc[i] += v
                    matched = True
            if not matched:
                acc[-1] = 1.0
            out.append(acc)
        return out


class InMemoryFakeQdrantClient:
    """Minimal in-memory fake mimicking `qdrant_client.QdrantClient` for contract tests."""

    def __init__(self) -> None:
        self.collections: Dict[str, Dict[str, Any]] = {}
        self.points: Dict[str, Dict[str, Dict[str, Any]]] = {}

    def collection_exists(self, collection_name: str) -> bool:
        return collection_name in self.collections

    def create_collection(self, collection_name: str, vectors_config: Any) -> None:
        self.collections[collection_name] = {"vectors_config": vectors_config}
        self.points.setdefault(collection_name, {})

    def upsert(self, collection_name: str, points: List[Any]) -> None:
        bucket = self.points.setdefault(collection_name, {})
        for pt in points:
            if isinstance(pt, dict):
                pid, vec, payload = pt["id"], pt["vector"], pt["payload"]
            else:
                pid, vec, payload = pt.id, pt.vector, pt.payload
            bucket[str(pid)] = {"id": str(pid), "vector": list(vec), "payload": dict(payload)}

    def retrieve(self, collection_name: str, ids: List[str], **_kwargs: Any) -> List[Dict[str, Any]]:
        bucket = self.points.get(collection_name, {})
        return [bucket[str(pid)] for pid in ids if str(pid) in bucket]

    def query_points(
        self,
        collection_name: str,
        query: List[float],
        limit: int = 10,
        score_threshold: Optional[float] = None,
        **_kwargs: Any,
    ) -> List[Dict[str, Any]]:
        bucket = self.points.get(collection_name, {})
        hits = []
        for rec in bucket.values():
            sim = embeddings.cosine(query, rec["vector"])
            if score_threshold is not None and sim < score_threshold:
                continue
            hits.append({"id": rec["id"], "score": sim, "payload": rec["payload"]})
        hits.sort(key=lambda h: -h["score"])
        return hits[:limit]

    def delete(self, collection_name: str, points_selector: List[str]) -> None:
        bucket = self.points.get(collection_name, {})
        for pid in points_selector:
            bucket.pop(str(pid), None)

    def count(self, collection_name: str, **_kwargs: Any) -> Dict[str, int]:
        return {"count": len(self.points.get(collection_name, {}))}


def _make_board(tmp_path, *, ports: Optional[EnginePorts] = None) -> TaskBoard:
    return TaskBoard(board_file=tmp_path / "board.db", ports=ports)


# --- 1. Lexical term extraction & coverage thresholds (0.75 hard / 0.50 soft) ---


def test_recall_query_terms_and_corpus_independent_coverage():
    terms = dedup.recall_query_terms(
        "P1 G94 fix sqlite mailbox notification drop task",
        "unused description because title has >= 4 terms",
    )
    # P1 dropped, stopwords ("task") dropped, short "fix" dropped, mixed alpha+digit "g94" kept
    assert "p1" not in terms
    assert "task" not in terms
    assert "fix" not in terms
    assert "g94" in terms
    assert "sqlite" in terms
    assert "mailbox" in terms
    assert "notification" in terms
    assert "drop" in terms

    # Coverage thresholds: 4/5 = 0.80 >= 0.75 (hard), 3/5 = 0.60 >= 0.50 (soft), 1/5 = 0.20 (clear)
    assert dedup.term_coverage(terms, "G94 sqlite mailbox notification fix") >= dedup.HARD_DEDUP_COVERAGE
    soft_cov = dedup.term_coverage(terms, "G94 sqlite mailbox latency")
    assert dedup.SOFT_DEDUP_COVERAGE <= soft_cov < dedup.HARD_DEDUP_COVERAGE
    assert dedup.term_coverage(terms, "G94 unrelated renderer color") < dedup.SOFT_DEDUP_COVERAGE


def test_hard_and_soft_dedup_thresholds_on_taskboard(tmp_path):
    board = _make_board(tmp_path)
    try:
        t1 = board.add_task(
            title="Migrate sqlite embeddings cosine index",
            description="Store float32 blobs inside task_embeddings",
            project_id="ALPHA",
            parent_task_id="",
            created_by="agent_a",
        )
        board.add_task(
            title="Render timeline zoom animation smoothly",
            description="Canvas zoom spring curve",
            project_id="ALPHA",
            parent_task_id="",
            created_by="agent_a",
        )

        # >= 0.75 triggers hard_dedup_check (both verbatim 1.0 and 4/5 = 0.80 partial overlap)
        hard = board.hard_dedup_check("Migrate sqlite embeddings cosine index")
        assert len(hard) == 1
        assert hard[0]["task_id"] == t1
        assert hard[0]["coverage"] >= dedup.HARD_DEDUP_COVERAGE

        hard_partial = board.hard_dedup_check("Migrate sqlite embeddings cosine storage")  # 4/5 = 0.80
        assert len(hard_partial) == 1
        assert hard_partial[0]["task_id"] == t1
        assert hard_partial[0]["coverage"] == pytest.approx(0.8, abs=1e-3)

        # ~0.50..0.74 triggers soft_dedup_lookup but NOT hard_dedup_check
        soft_query = "Migrate sqlite embeddings benchmark report"  # 3/5 = 0.60
        assert board.hard_dedup_check(soft_query) == []
        soft = dedup.soft_dedup_lookup(board, soft_query)
        assert len(soft) == 1
        assert soft[0]["task_id"] == t1
        assert dedup.SOFT_DEDUP_COVERAGE <= soft[0]["coverage"] < dedup.HARD_DEDUP_COVERAGE

        # Unrelated query passes both
        assert board.hard_dedup_check("Build keyboard shortcut legend modal") == []
        assert dedup.soft_dedup_lookup(board, "Build keyboard shortcut legend modal") == []
    finally:
        board.close()


# --- 2. Local SQLite Embeddings (float32 BLOB + brute-force cosine) ---


def test_sqlite_vector_store_pack_upsert_search_and_delete(tmp_path):
    board = _make_board(tmp_path)
    try:
        store = board.vector_backend
        assert isinstance(store, embeddings.SqliteVectorStore)
        assert isinstance(store, VectorBackend)

        # Raw vectors are L2-normalized on write; float32 round-trip preserves cosine
        store.upsert("t1", [3.0, 4.0, 0.0], model="m1", text_hash="h1")
        store.upsert("t2", [0.6, 0.8, 0.0], model="m1", text_hash="h2")  # identical direction
        store.upsert("t3", [0.0, 0.0, 5.0], model="m1", text_hash="h3")  # orthogonal
        store.upsert("t4", [3.0, 4.0, 0.0], model="other-model", text_hash="h4")

        assert store.count() == 4
        assert store.count(model="m1") == 3
        assert store.get_hash("t1", model="m1") == "h1"
        assert store.get_hash("t1", model="other-model") is None

        hits = store.search([0.6, 0.8, 0.0], limit=5, min_score=0.5, exclude_task_id="t1", model="m1")
        assert len(hits) == 1
        assert hits[0]["task_id"] == "t2"
        assert math.isclose(hits[0]["score"], 1.0, abs_tol=1e-3)

        # Delete removes row cleanly
        store.delete("t2")
        assert store.count(model="m1") == 2
        assert store.search([0.6, 0.8, 0.0], limit=5, min_score=0.5, exclude_task_id="t1", model="m1") == []
    finally:
        board.close()


def test_semantic_search_finds_paraphrased_twin_via_sqlite_embeddings(tmp_path):
    provider = FakeEmbeddingProvider(
        {
            "mailbox": [1.0, 0.0, 0.0, 0.0],
            "inbox": [0.96, 0.28, 0.0, 0.0],  # cos([1,0], [0.96,0.28]) = 0.96 (strong twin!)
            "notifications": [0.80, 0.60, 0.0, 0.0],
            "shader": [0.0, 0.0, 1.0, 0.0],
        }
    )
    assert isinstance(provider, EmbeddingProvider)
    board = _make_board(tmp_path, ports=EnginePorts(embedding_provider=provider))
    try:
        t_mail = board.add_task(
            title="Repair false-empty mailbox reader",
            description="Unread letters hidden",
            project_id="CORE",
            parent_task_id="",
            created_by="agent_a",
        )
        t_gfx = board.add_task(
            title="Optimize fragment shader pipeline",
            description="GPU pass",
            project_id="CORE",
            parent_task_id="",
            created_by="agent_a",
        )
        t_other_proj = board.add_task(
            title="Repair false-empty mailbox reader in billing",
            description="Other project",
            project_id="BILLING",
            parent_task_id="",
            created_by="agent_a",
        )

        # Backfill all embeddings into SQLite
        idx = board.index_embeddings(budget=0)
        assert idx["status"] == "ok"
        assert idx["indexed"] == 3
        assert board.vector_backend.count(model=provider.model_name) == 3

        # Re-indexing unchanged titles skips all 3 (incremental text_hash hit)
        idx2 = board.index_embeddings(budget=0)
        assert idx2["indexed"] == 0
        assert idx2["skipped"] == 3

        # Paraphrased query ("inbox" has zero shared words with "mailbox", yet cos=0.96!)
        diag: Dict[str, Any] = {}
        sem = board.search_semantic(
            "Broken empty inbox counter",
            filter_project_id="CORE",
            min_score=0.55,
            diagnostics=diag,
        )
        assert sem["status"] == "ok"
        assert sem["mode"] == "semantic"
        assert sem["backend"] == "sqlite_cosine"
        assert diag["participated"] is True
        assert [r["task_id"] for r in sem["rows"]] == [t_mail]
        assert sem["rows"][0]["score"] >= 0.95
        assert t_gfx not in [r["task_id"] for r in sem["rows"]]
        assert t_other_proj not in [r["task_id"] for r in sem["rows"]]

        # precheck_dedup surfaces the paraphrased twin even when FTS5 keyword overlap is 0
        pre = board.precheck_dedup("Broken empty inbox counter", project_id="CORE")
        assert pre["success"] is True
        assert pre["mode"] == "semantic"
        assert pre["possible_duplicates"] is not None
        assert pre["possible_duplicates"]["tasks"][0]["task_id"] == t_mail
        assert pre["possible_duplicates"]["tasks"][0]["match_type"] == "semantic"
    finally:
        board.close()


# --- 3. Zero-model FTS5 fallback & loud diagnostics ---


def test_zero_model_fts5_fallback_and_loud_semantic_skip(tmp_path):
    # Default EnginePorts has embedding_provider=None (zero model, zero external deps)
    board = _make_board(tmp_path)
    try:
        t1 = board.add_task(
            title="Implement sqlite cosine vector lookup",
            description="Pure python dot product",
            project_id="CORE",
            parent_task_id="",
            created_by="agent_a",
        )

        # search_semantic degrades cleanly to FTS5 fallback with explicit diagnostics
        diag: Dict[str, Any] = {}
        sem = board.search_semantic("Implement sqlite cosine vector search", diagnostics=diag)
        assert sem["status"] == "no_provider"
        assert sem["mode"] == "fts5_fallback"
        assert diag["participated"] is False
        assert diag["fallback"] == "fts5"
        assert len(sem["rows"]) == 1
        assert sem["rows"][0]["task_id"] == t1
        assert sem["rows"][0]["match_type"] == "fts5_fallback"

        # precheck_dedup still works cleanly without any model
        pre = board.precheck_dedup("Implement sqlite cosine vector lookup")
        assert pre["success"] is True
        assert pre["mode"] == "fts5_fallback"
        assert pre["possible_duplicates"] is not None
        assert pre["possible_duplicates"]["tasks"][0]["task_id"] == t1

        # strong_twin_hold (no arc) fails open and loudly reports skipped semantic check
        hold_diag: Dict[str, Any] = {}
        hold = board.sentinel_check(
            "Brand new unrelated feature without arc",
            "Description here",
            diagnostics=hold_diag,
        )
        assert hold is None
        assert hold_diag["semantic"] == "no_provider"
        note = dedup.semantic_skip_note(hold_diag)
        assert note is not None
        assert note["status"] == "no_provider"
    finally:
        board.close()


def test_failing_provider_falls_back_to_fts5_loudly(tmp_path):
    provider = FakeEmbeddingProvider({"sqlite": [1.0, 0.0]}, fail=True)
    board = _make_board(tmp_path, ports=EnginePorts(embedding_provider=provider))
    try:
        t1 = board.add_task(
            title="Audit sqlite wal checkpoint locks",
            description="WAL inspection",
            project_id="CORE",
            parent_task_id="",
            created_by="agent_a",
        )
        sem = board.search_semantic("Audit sqlite wal checkpoint locks")
        assert sem["status"] == "embed_failed"
        assert sem["mode"] == "fts5_fallback"
        assert len(sem["rows"]) == 1
        assert sem["rows"][0]["task_id"] == t1
    finally:
        board.close()


# --- 4. Sentinel Gate (arc hold, hold_token, auto_seen, XOR verdicts, strong twin hold) ---


def test_sentinel_arc_hold_token_auto_seen_and_verdicts(tmp_path):
    board = _make_board(tmp_path)
    try:
        parent_id = board.add_task(
            title="G250 Standalone engine extraction arc",
            description="Parent epic",
            project_id="THALAMUS",
            parent_task_id="",
            created_by="lead_a",
        )
        other_kid = board.add_task(
            title="G250 Extract notification inbox mixin",
            description="Created by another agent",
            project_id="THALAMUS",
            parent_task_id=parent_id,
            created_by="agent_other",
        )
        own_kid = board.add_task(
            title="G250 Extract heartbeat monitor",
            description="Fresh sibling by same author",
            project_id="THALAMUS",
            parent_task_id=parent_id,
            created_by="agent_me",
        )
        debrief_kid = board.add_task(
            title="[DEBRIEF] G250 session observations",
            description="Observation record",
            project_id="THALAMUS",
            parent_task_id=parent_id,
            created_by="agent_other",
            tags=["debrief"],
        )

        # First call triggers Sentinel hold; own sibling, parent, and [DEBRIEF] move to auto_seen
        hold = board.sentinel_check(
            "G250 Extract anti-duplicate embeddings module",
            "Slice 4 scope",
            parent_task_id=parent_id,
            author="agent_me",
        )
        assert hold is not None
        assert hold["arc"]["arc_id"] == parent_id
        assert hold["arc"]["via"] == "parent"
        assert other_kid in hold["required_ids"]
        assert own_kid in hold["auto_seen"]
        assert debrief_kid in hold["auto_seen"]
        assert hold["hold_token"]

        # Without seen/hold_token -> refused
        v, err = board.sentinel_verdict_error(
            {"title": "G250 Extract anti-duplicate embeddings module", "description": "Slice 4 scope"},
            hold["required_ids"],
        )
        assert v is None and "missing from seen" in (err or "")

        # With hold_token but no verdict -> refused
        v, err = board.sentinel_verdict_error(
            {
                "title": "G250 Extract anti-duplicate embeddings module",
                "description": "Slice 4 scope",
                "hold_token": hold["hold_token"],
            },
            hold["required_ids"],
        )
        assert v is None and "explicit verdict required" in (err or "")

        # With hold_token + BOTH narrowed and new -> refused (XOR violated)
        v, err = board.sentinel_verdict_error(
            {
                "title": "G250 Extract anti-duplicate embeddings module",
                "description": "Slice 4 scope",
                "hold_token": hold["hold_token"],
                "narrowed": "Scoped to embeddings only",
                "new": "Not overlapping",
            },
            hold["required_ids"],
        )
        assert v is None and "never a mixture" in (err or "")

        # With hold_token + narrowed -> accepted!
        v, err = board.sentinel_verdict_error(
            {
                "title": "G250 Extract anti-duplicate embeddings module",
                "description": "Slice 4 scope",
                "hold_token": hold["hold_token"],
                "narrowed": "Scoped strictly to local SQLite embeddings",
            },
            hold["required_ids"],
        )
        assert err is None
        assert v is not None
        assert v["verdict"] == "narrowed"
        assert other_kid in v["seen"]

        # With hold_token + linked -> validated against TASK_EDGE_PREDICATES & target existence
        v_link, err_link = board.sentinel_verdict_error(
            {
                "title": "G250 Extract anti-duplicate embeddings module",
                "description": "Slice 4 scope",
                "hold_token": hold["hold_token"],
                "linked": [{"task_id": other_kid, "predicate": "related_to"}],
            },
            hold["required_ids"],
        )
        assert err_link is None
        assert v_link is not None
        assert v_link["verdict"] == "linked"
        assert v_link["edges"] == [{"task_id": other_kid, "predicate": "related_to"}]

        # Tampered title invalidates hold_token fingerprint
        v_bad, err_bad = board.sentinel_verdict_error(
            {
                "title": "Completely different title",
                "description": "Slice 4 scope",
                "hold_token": hold["hold_token"],
                "narrowed": "Attempting token reuse",
            },
            hold["required_ids"],
        )
        assert v_bad is None and "missing from seen" in (err_bad or "")
    finally:
        board.close()


def test_sentinel_strong_twin_hold_without_arc(tmp_path):
    provider = FakeEmbeddingProvider(
        {
            "mailbox": [1.0, 0.0, 0.0],
            "inbox": [0.95, 0.31225, 0.0],  # cos = 0.95 >= STRONG_TWIN_THRESHOLD (0.90)
        }
    )
    board = _make_board(tmp_path, ports=EnginePorts(embedding_provider=provider))
    try:
        twin_id = board.add_task(
            title="Fix mailbox unread count bug",
            description="Old task",
            project_id="CORE",
            parent_task_id="",
            created_by="agent_a",
        )
        board.index_embeddings(budget=0)

        diag: Dict[str, Any] = {}
        hold = board.sentinel_check(
            "Fix inbox unread counter bug",
            "No parent, no G-arc",
            diagnostics=diag,
        )
        assert diag["semantic"] == "ok"
        assert hold is not None
        assert hold["arc"]["via"] == "semantic_twin"
        assert hold["arc"]["arc_id"] == twin_id
        assert hold["required_ids"] == [twin_id]
        assert "strong semantic twin" in dedup.sentinel_hold_head(hold)
    finally:
        board.close()


# --- 5. Passive Pairs Telemetry (precheck -> add adoption + extra.dedup_pair) ---


def test_passive_pairs_records_precheck_and_adopts_on_add(tmp_path):
    board = _make_board(tmp_path)
    try:
        t1 = board.add_task(
            title="Implement sqlite cosine vector index",
            description="Existing task",
            project_id="CORE",
            parent_task_id="",
            created_by="agent_a",
        )
        title = "Implement sqlite cosine vector benchmark"

        # 1. Precheck records `dedup_seen` in passive_pairs
        pre = board.precheck_dedup(title)
        board.observe_passive_pair({"action": "precheck_dedup", "title": title}, pre, role="agent_b")

        rows = board.db.execute(
            "SELECT kind, role, task_id, key FROM passive_pairs WHERE kind = 'dedup_seen'"
        ).fetchall()
        assert len(rows) == 1
        assert rows[0][1] == "agent_b"
        assert rows[0][2] == ""
        assert rows[0][3] == passive_pairs.title_key(title)

        # 2. Subsequent add by same role adopts the prior precheck into tasks.extra.dedup_pair
        t2 = board.add_task(
            title=title,
            description="New benchmark task",
            project_id="CORE",
            parent_task_id="",
            created_by="agent_b",
        )
        board.observe_passive_pair(
            {"action": "add", "title": title, "description": "New benchmark task"},
            {"success": True, "task_id": t2},
            role="agent_b",
        )

        # passive_pairs row is now linked to t2
        adopted_row = board.db.execute(
            "SELECT task_id FROM passive_pairs WHERE kind = 'dedup_seen'"
        ).fetchone()
        assert adopted_row[0] == t2

        # t2 carries `dedup_pair` with prior precheck history
        loaded = board.get_task(t2)
        dp = loaded.get("dedup_pair")
        assert dp is not None
        assert dp["surface"] == "add"
        assert dp["top_coverage"] >= dedup.SOFT_DEDUP_COVERAGE
        assert len(dp["prior"]) == 1
        assert dp["prior"][0]["surface"] == "precheck"
        assert any(s["task_id"] == t1 for s in dp["shown"])
    finally:
        board.close()


# --- 6. Class 2 Optional Qdrant Backend & Manifest Contract ---


def test_optional_qdrant_backend_contract_and_manifest(tmp_path):
    fake_client = InMemoryFakeQdrantClient()
    q_backend = QdrantVectorBackend(
        config=QdrantConfig(url="http://localhost:6333", collection="test_tasks"),
        client=fake_client,
    )
    assert isinstance(q_backend, VectorBackend)
    assert q_backend.backend_name == "qdrant"

    provider = FakeEmbeddingProvider(
        {
            "mailbox": [1.0, 0.0, 0.0],
            "inbox": [0.96, 0.28, 0.0],
            "render": [0.0, 0.0, 1.0],
        }
    )
    board = _make_board(
        tmp_path,
        ports=EnginePorts(embedding_provider=provider, vector_backend=q_backend),
    )
    try:
        t_mail = board.add_task(
            title="Fix mailbox reader bug",
            description="Mailbox",
            project_id="CORE",
            parent_task_id="",
            created_by="agent_a",
        )
        board.add_task(
            title="Fix render shader bug",
            description="Graphics",
            project_id="CORE",
            parent_task_id="",
            created_by="agent_a",
        )

        idx = board.index_embeddings(budget=0)
        assert idx["status"] == "ok"
        assert idx["backend"] == "qdrant"
        assert idx["indexed"] == 2
        assert q_backend.count() == 2

        sem = board.search_semantic("Broken inbox notification count", min_score=0.55)
        assert sem["status"] == "ok"
        assert sem["mode"] == "semantic"
        assert sem["backend"] == "qdrant"
        assert [r["task_id"] for r in sem["rows"]] == [t_mail]

        # Factory defaults to SQLite when backend_kind="auto" and env unset
        default_be = build_vector_backend(board.db, backend_kind="sqlite")
        assert isinstance(default_be, embeddings.SqliteVectorStore)
        opt_be = build_vector_backend(board.db, backend_kind="qdrant", qdrant_client=fake_client)
        assert isinstance(opt_be, QdrantVectorBackend)

        # Manifest entry explicitly advertises Qdrant as optional and SQLite/FTS5 as defaults
        manifest = qdrant_manifest_entry()
        assert manifest["optional"] is True
        assert manifest["enabled_by_default"] is False
        assert manifest["default_backend"] == "sqlite_cosine"
        assert manifest["fallback_without_model"] == "fts5_term_coverage"
        assert "THALAMUS_QDRANT_URL" in manifest["env_vars"]
    finally:
        board.close()
