"""THALAMUS core: local SQLite vector store, brute-force cosine search, and FTS5 fallback.

Class 1 (core) — stdlib-only (`sqlite3`, `struct`, `math`, `hashlib`, `operator`).
Zero `numpy`, zero `qdrant_client`, zero `mcp` imports.

Vectors are stored directly inside the board SQLite database in `task_embeddings` as
pre-L2-normalized IEEE-754 little-endian `float32` BLOBs so brute-force cosine search
reduces to a pure dot product and the Rust/Tauri UI can read the exact same table.

When no `EmbeddingProvider` is configured (default standalone mode) or the provider
fails, `semantic_search(..., fallback_to_fts=True)` degrades transparently to FTS5
OR-query + corpus-independent term coverage while reporting loud diagnostics.
"""

from __future__ import annotations

import hashlib
import logging
import math
import operator
import sqlite3
import struct
import time
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from .clock import now_utc_iso

logger = logging.getLogger(__name__)

# Calibrated thresholds & bounds (documented in docs/ANTI_DUPLICATE_DECISION_LOGIC.md)
CANDIDATE_CAP = 2000
BUILD_BUDGET = 8
EMBED_BATCH = 64
TEXT_LEN = 300

FLOOR_THRESHOLD = 0.33
ADD_RECALL_THRESHOLD = 0.40
ADD_RECALL_LIMIT = 5
SEMANTIC_SEARCH_MIN_SCORE_RAW = 0.55
STRONG_TWIN_THRESHOLD = 0.90
FTS_FALLBACK_MIN_COVERAGE = 0.50


def text_hash(text: str) -> str:
    """Short stable SHA-1 digest of the normalized task title slice."""
    return hashlib.sha1((text or "")[:TEXT_LEN].encode("utf-8", "replace")).hexdigest()[:12]


def normalize_vector(vec: Sequence[float]) -> List[float]:
    """Return L2-normalized float list (zero vector preserved safely)."""
    floats = [float(x) for x in vec]
    norm = math.sqrt(sum(x * x for x in floats))
    if norm <= 1e-12:
        return [0.0 for _ in floats]
    inv = 1.0 / norm
    return [x * inv for x in floats]


def dot(a: Sequence[float], b: Sequence[float]) -> float:
    """Fast pure-Python inner product."""
    return float(sum(map(operator.mul, a, b)))


def cosine(a: Sequence[float], b: Sequence[float]) -> float:
    """Cosine similarity between two raw vectors (0.0 if either is zero/empty)."""
    if not a or not b or len(a) != len(b):
        return 0.0
    na = math.sqrt(sum(float(x) * float(x) for x in a))
    nb = math.sqrt(sum(float(y) * float(y) for y in b))
    if na <= 1e-12 or nb <= 1e-12:
        return 0.0
    return float(sum(map(operator.mul, a, b))) / (na * nb)


def pack_f32(vec: Sequence[float]) -> bytes:
    """Pack a sequence of floats into little-endian IEEE-754 float32 bytes."""
    n = len(vec)
    if n == 0:
        return b""
    return struct.pack(f"<{n}f", *(float(x) for x in vec))


def unpack_f32(blob: bytes) -> Tuple[float, ...]:
    """Unpack little-endian IEEE-754 float32 bytes into a tuple of floats."""
    if not blob or (len(blob) % 4) != 0:
        return ()
    n = len(blob) // 4
    return struct.unpack(f"<{n}f", blob)


def ensure_schema(db: sqlite3.Connection) -> bool:
    """Idempotently create the `task_embeddings` table and model index."""
    try:
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS task_embeddings (
                task_id    TEXT PRIMARY KEY,
                model      TEXT NOT NULL DEFAULT '',
                text_hash  TEXT NOT NULL DEFAULT '',
                dim        INTEGER NOT NULL DEFAULT 0,
                vector     BLOB NOT NULL,
                updated_at TEXT NOT NULL
            )
            """
        )
        db.execute(
            """
            CREATE INDEX IF NOT EXISTS idx_task_embeddings_model
            ON task_embeddings(model)
            """
        )
        db.commit()
        return True
    except Exception as exc:
        logger.warning("[THALAMUS] task_embeddings schema init failed: %s", exc)
        return False


class SqliteVectorStore:
    """Default Class 1 `VectorBackend`: SQLite `task_embeddings` + brute-force cosine.

    Vectors are L2-normalized on upsert and stored as little-endian float32 BLOBs so
    search reduces to dot products with zero external libraries.
    """

    backend_name = "sqlite_cosine"

    def __init__(self, db: sqlite3.Connection) -> None:
        self._db = db
        ensure_schema(self._db)

    def upsert(
        self,
        task_id: str,
        vector: Sequence[float],
        *,
        model: str,
        text_hash: str,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> None:
        del metadata  # SQLite joins live task metadata directly from `tasks`
        unit = normalize_vector(vector)
        blob = pack_f32(unit)
        with self._db:
            self._db.execute(
                """
                INSERT OR REPLACE INTO task_embeddings
                    (task_id, model, text_hash, dim, vector, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (str(task_id), str(model or ""), str(text_hash or ""), len(unit), blob, now_utc_iso()),
            )

    def get_hash(self, task_id: str, *, model: str) -> Optional[str]:
        row = self._db.execute(
            "SELECT text_hash FROM task_embeddings WHERE task_id = ? AND model = ?",
            (str(task_id), str(model or "")),
        ).fetchone()
        return str(row[0]) if row and row[0] is not None else None

    def get_hashes_for_model(self, model: str) -> Dict[str, str]:
        rows = self._db.execute(
            "SELECT task_id, text_hash FROM task_embeddings WHERE model = ?",
            (str(model or ""),),
        ).fetchall()
        return {str(r[0]): str(r[1]) for r in rows}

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
        if limit <= 0 or not query_vector:
            return []
        if task_ids is not None and len(task_ids) == 0:
            return []

        q_unit = normalize_vector(query_vector)
        q_dim = len(q_unit)
        if q_dim == 0 or not any(abs(x) > 1e-12 for x in q_unit):
            return []

        if model is not None:
            rows = self._db.execute(
                "SELECT task_id, dim, vector FROM task_embeddings WHERE model = ? AND dim = ?",
                (str(model), q_dim),
            ).fetchall()
        else:
            rows = self._db.execute(
                "SELECT task_id, dim, vector FROM task_embeddings WHERE dim = ?",
                (q_dim,),
            ).fetchall()

        scored: List[Tuple[float, str]] = []
        for tid_raw, dim, blob in rows:
            tid = str(tid_raw)
            if exclude_task_id and tid == exclude_task_id:
                continue
            if task_ids is not None and tid not in task_ids:
                continue
            if dim != q_dim or not blob:
                continue
            vec = unpack_f32(blob)
            if len(vec) != q_dim:
                continue
            sim = dot(q_unit, vec)
            if sim >= min_score:
                scored.append((sim, tid))

        scored.sort(key=lambda item: (-item[0], item[1]))
        return [
            {"task_id": tid, "score": round(score, 4)}
            for score, tid in scored[:limit]
        ]

    def delete(self, task_id: str) -> None:
        with self._db:
            self._db.execute("DELETE FROM task_embeddings WHERE task_id = ?", (str(task_id),))

    def count(self, *, model: Optional[str] = None) -> int:
        if model is not None:
            row = self._db.execute(
                "SELECT COUNT(*) FROM task_embeddings WHERE model = ?",
                (str(model),),
            ).fetchone()
        else:
            row = self._db.execute("SELECT COUNT(*) FROM task_embeddings").fetchone()
        return int(row[0]) if row else 0


def _task_embed_text(task: Dict[str, Any]) -> str:
    """Title-only embedding text (calibrated: outperforms title+description)."""
    return str(task.get("title") or "")[:TEXT_LEN]


def _candidate_pool(
    board: Any,
    *,
    filter_status: Optional[str] = None,
    filter_project_id: Optional[str] = None,
    exclude_task_id: Optional[str] = None,
    max_candidates: int = CANDIDATE_CAP,
) -> List[Dict[str, Any]]:
    tasks = [
        t for t in board.get_queue(status=filter_status)
        if t.get("id") != exclude_task_id
    ]
    if filter_project_id:
        fp = filter_project_id.lower()
        tasks = [t for t in tasks if str(t.get("project_id") or "").lower() == fp]
    tasks.sort(key=lambda t: str(t.get("created_at") or ""), reverse=True)
    return tasks[:max_candidates]


def index_task_embeddings(
    board: Any,
    tasks: Optional[Sequence[Dict[str, Any]]] = None,
    *,
    provider: Any = None,
    backend: Any = None,
    budget: int = BUILD_BUDGET,
) -> Dict[str, Any]:
    """Incrementally embed tasks whose title hash is missing or changed.

    Args:
        budget: Max tasks to embed in this call (`<= 0` means backfill all missing).
    """
    ports = getattr(board, "ports", None)
    prov = provider if provider is not None else getattr(ports, "embedding_provider", None)
    store = backend if backend is not None else getattr(board, "vector_backend", None)
    if store is None:
        store = SqliteVectorStore(board.db)

    if prov is None:
        return {
            "status": "no_provider",
            "model": None,
            "backend": getattr(store, "backend_name", "unknown"),
            "indexed": 0,
            "skipped": 0,
            "remaining": 0,
        }

    model = str(getattr(prov, "model_name", "") or "custom")
    pool = list(tasks) if tasks is not None else _candidate_pool(board)

    cached_hashes: Optional[Dict[str, str]] = None
    if hasattr(store, "get_hashes_for_model"):
        try:
            cached_hashes = store.get_hashes_for_model(model)
        except Exception:
            cached_hashes = None

    missing: List[Tuple[str, str, str, Dict[str, Any]]] = []
    skipped = 0
    for task in pool:
        tid = str(task.get("id") or "")
        if not tid:
            continue
        txt = _task_embed_text(task)
        if not txt.strip():
            skipped += 1
            continue
        h = text_hash(txt)
        existing_hash = (
            cached_hashes.get(tid)
            if cached_hashes is not None
            else store.get_hash(tid, model=model)
        )
        if existing_hash == h:
            skipped += 1
        else:
            missing.append((tid, txt, h, task))

    to_process = missing if budget <= 0 else missing[:budget]
    indexed = 0
    failed = False
    for start in range(0, len(to_process), EMBED_BATCH):
        batch = to_process[start : start + EMBED_BATCH]
        try:
            vecs = prov.embed([item[1] for item in batch])
        except Exception as exc:
            logger.debug("[THALAMUS] embedding provider error during index: %s", exc)
            failed = True
            break
        if not vecs or len(vecs) != len(batch):
            failed = True
            break
        for (tid, _txt, h, task), vec in zip(batch, vecs):
            store.upsert(
                tid,
                vec,
                model=model,
                text_hash=h,
                metadata={
                    "project_id": str(task.get("project_id") or ""),
                    "status": str(task.get("status") or ""),
                },
            )
            indexed += 1

    return {
        "status": "embed_failed" if (failed and indexed == 0 and to_process) else "ok",
        "model": model,
        "backend": getattr(store, "backend_name", "unknown"),
        "indexed": indexed,
        "skipped": skipped,
        "remaining": max(0, len(missing) - indexed),
    }


def _fts5_fallback_search(
    board: Any,
    query: str,
    *,
    candidates: Sequence[Dict[str, Any]],
    limit: int,
    min_coverage: float = FTS_FALLBACK_MIN_COVERAGE,
) -> List[Dict[str, Any]]:
    """Zero-model lexical fallback using FTS5 OR-query + term coverage."""
    from .dedup import recall_query_terms, term_coverage

    terms = recall_query_terms(query, "")
    if not terms:
        return []
    by_id = {str(t.get("id") or ""): t for t in candidates if t.get("id")}
    if not by_id:
        return []

    fts_q = " OR ".join(terms)
    try:
        hits = board.search_fts(fts_q, limit=max(limit * 4, 24))
    except Exception:
        return []

    scored: List[Tuple[float, float, Dict[str, Any]]] = []
    seen: Set[str] = set()
    for hit in hits or []:
        tid = str(hit.get("task_id") or "")
        if not tid or tid in seen or tid not in by_id:
            continue
        seen.add(tid)
        task = by_id[tid]
        cov = term_coverage(terms, str(task.get("title") or ""))
        if cov < min_coverage:
            continue
        rank = float(hit.get("rank") or 0.0)
        scored.append((cov, rank, task))

    scored.sort(key=lambda item: (-item[0], item[1], str(item[2].get("id") or "")))
    return [
        {
            "task_id": str(task["id"]),
            "title": str(task.get("title") or ""),
            "status": str(task.get("status") or ""),
            "project_id": str(task.get("project_id") or ""),
            "score": round(cov, 4),
            "match_type": "fts5_fallback",
        }
        for cov, _rank, task in scored[:limit]
    ]


def semantic_search(
    board: Any,
    query: str,
    *,
    limit: int = 10,
    exclude_task_id: Optional[str] = None,
    filter_status: Optional[str] = None,
    filter_project_id: Optional[str] = None,
    min_score: float = SEMANTIC_SEARCH_MIN_SCORE_RAW,
    max_candidates: int = CANDIDATE_CAP,
    build_budget: int = BUILD_BUDGET,
    fallback_to_fts: bool = True,
    translate: bool = True,
    diagnostics: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Unified semantic search over task embeddings with automatic FTS5 fallback.

    Returns a structured dict:
        {
            "status": "ok" | "no_provider" | "embed_failed" | "empty_query" | "no_candidates",
            "mode": "semantic" | "fts5_fallback" | "none",
            "provider": model_name_or_None,
            "backend": backend_name,
            "candidates": int,
            "variants": int,
            "rows": [{"task_id", "title", "status", "project_id", "score", "match_type"}],
            "elapsed_ms": float,
        }
    """
    t0 = time.perf_counter()
    ports = getattr(board, "ports", None)
    provider = getattr(ports, "embedding_provider", None)
    backend = getattr(board, "vector_backend", None)
    if backend is None:
        backend = SqliteVectorStore(board.db)
    backend_name = str(getattr(backend, "backend_name", "sqlite_cosine"))

    def _finish(payload: Dict[str, Any]) -> Dict[str, Any]:
        payload["elapsed_ms"] = round((time.perf_counter() - t0) * 1000.0, 2)
        if diagnostics is not None:
            diagnostics.update(
                participated=(payload["mode"] == "semantic"),
                status=payload["status"],
                mode=payload["mode"],
                provider=payload["provider"],
                backend=payload["backend"],
                candidates=payload["candidates"],
                fallback=("fts5" if payload["mode"] == "fts5_fallback" else None),
                elapsed_ms=payload["elapsed_ms"],
            )
        return payload

    clean_query = (query or "").strip()
    if not clean_query:
        return _finish({
            "status": "empty_query",
            "mode": "none",
            "provider": None,
            "backend": backend_name,
            "candidates": 0,
            "variants": 0,
            "rows": [],
        })

    candidates = _candidate_pool(
        board,
        filter_status=filter_status,
        filter_project_id=filter_project_id,
        exclude_task_id=exclude_task_id,
        max_candidates=max_candidates,
    )
    if not candidates:
        return _finish({
            "status": "no_candidates",
            "mode": "none",
            "provider": getattr(provider, "model_name", None) if provider else None,
            "backend": backend_name,
            "candidates": 0,
            "variants": 0,
            "rows": [],
        })

    if provider is None:
        if fallback_to_fts:
            rows = _fts5_fallback_search(board, clean_query, candidates=candidates, limit=limit)
            return _finish({
                "status": "no_provider",
                "mode": "fts5_fallback",
                "provider": None,
                "backend": backend_name,
                "candidates": len(candidates),
                "variants": 1,
                "rows": rows,
            })
        return _finish({
            "status": "no_provider",
            "mode": "none",
            "provider": None,
            "backend": backend_name,
            "candidates": len(candidates),
            "variants": 0,
            "rows": [],
        })

    model = str(getattr(provider, "model_name", "") or "custom")
    variants = [clean_query]
    translator = getattr(ports, "query_translator", None) if translate else None
    if translator is not None:
        try:
            translated = translator(clean_query)
            if translated and translated.strip() and translated.strip().casefold() != clean_query.casefold():
                variants.append(translated.strip())
        except Exception:
            logger.debug("[THALAMUS] query_translator failed", exc_info=True)

    qvecs: List[List[float]] = []
    try:
        embedded = provider.embed([v[:TEXT_LEN] for v in variants])
        if embedded and len(embedded) == len(variants):
            qvecs = [normalize_vector(v) for v in embedded if v]
    except Exception as exc:
        logger.debug("[THALAMUS] query embed failed: %s", exc)
        qvecs = []

    if not qvecs:
        if fallback_to_fts:
            rows = _fts5_fallback_search(board, clean_query, candidates=candidates, limit=limit)
            return _finish({
                "status": "embed_failed",
                "mode": "fts5_fallback",
                "provider": model,
                "backend": backend_name,
                "candidates": len(candidates),
                "variants": 0,
                "rows": rows,
            })
        return _finish({
            "status": "embed_failed",
            "mode": "none",
            "provider": model,
            "backend": backend_name,
            "candidates": len(candidates),
            "variants": 0,
            "rows": [],
        })

    # Incrementally index missing/stale candidates up to build_budget
    if build_budget != 0:
        index_task_embeddings(board, candidates, provider=provider, backend=backend, budget=build_budget)

    by_id = {str(t["id"]): t for t in candidates if t.get("id")}
    allowed_ids = set(by_id.keys())
    best: Dict[str, float] = {}
    for qv in qvecs:
        try:
            hits = backend.search(
                qv,
                limit=limit,
                min_score=min_score,
                task_ids=allowed_ids,
                exclude_task_id=exclude_task_id,
                model=model,
            )
        except Exception as exc:
            logger.debug("[THALAMUS] vector backend search failed: %s", exc)
            hits = []
        for h in hits:
            tid = str(h.get("task_id") or "")
            sc = float(h.get("score") or 0.0)
            if tid in by_id and sc > best.get(tid, -1.0):
                best[tid] = sc

    ordered = sorted(best.items(), key=lambda kv: (-kv[1], kv[0]))[:limit]
    rows = [
        {
            "task_id": tid,
            "title": str(by_id[tid].get("title") or ""),
            "status": str(by_id[tid].get("status") or ""),
            "project_id": str(by_id[tid].get("project_id") or ""),
            "score": round(score, 4),
            "match_type": "semantic",
        }
        for tid, score in ordered
    ]

    return _finish({
        "status": "ok",
        "mode": "semantic",
        "provider": model,
        "backend": backend_name,
        "candidates": len(candidates),
        "variants": len(qvecs),
        "rows": rows,
    })


def recall_hits(
    board: Any,
    fts_query: str,
    title: str,
    *,
    fetch: int = 24,
    exclude_task_id: Optional[str] = None,
    semantic_limit: int = ADD_RECALL_LIMIT,
) -> List[Dict[str, Any]]:
    """Interleave lexical FTS5 hits with semantic hits (1:1 round-robin, deduplicated).

    Lexical first, then alternating semantic and lexical so common-word lexical hits
    cannot starve out semantic matches within the `RECALL_LIMIT` cap.
    """
    try:
        lexical = board.search_fts(fts_query, limit=fetch) if fts_query else []
    except Exception:
        lexical = []

    lex_items: List[Dict[str, Any]] = []
    seen: Set[str] = set()
    for hit in lexical or []:
        tid = str(hit.get("task_id") or "")
        if not tid or tid == exclude_task_id or tid in seen:
            continue
        seen.add(tid)
        lex_items.append(hit)

    sem = semantic_search(
        board,
        title,
        limit=semantic_limit,
        exclude_task_id=exclude_task_id,
        min_score=ADD_RECALL_THRESHOLD,
        fallback_to_fts=False,  # lexical half already ran above
    )
    sem_items: List[Dict[str, Any]] = []
    for row in sem.get("rows") or []:
        tid = str(row.get("task_id") or "")
        if tid and tid not in seen:
            sem_items.append({"task_id": tid, "rank": None, "score": row.get("score")})
            seen.add(tid)

    out: List[Dict[str, Any]] = []
    i = j = 0
    while i < len(lex_items) or j < len(sem_items):
        if i < len(lex_items):
            out.append(lex_items[i])
            i += 1
        if j < len(sem_items):
            out.append(sem_items[j])
            j += 1
    return out


__all__ = [
    "ADD_RECALL_LIMIT",
    "ADD_RECALL_THRESHOLD",
    "BUILD_BUDGET",
    "CANDIDATE_CAP",
    "EMBED_BATCH",
    "FLOOR_THRESHOLD",
    "FTS_FALLBACK_MIN_COVERAGE",
    "SEMANTIC_SEARCH_MIN_SCORE_RAW",
    "STRONG_TWIN_THRESHOLD",
    "TEXT_LEN",
    "SqliteVectorStore",
    "cosine",
    "dot",
    "ensure_schema",
    "index_task_embeddings",
    "normalize_vector",
    "pack_f32",
    "recall_hits",
    "semantic_search",
    "text_hash",
    "unpack_f32",
]
