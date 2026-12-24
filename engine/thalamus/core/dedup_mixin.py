"""THALAMUS core: `DedupMixin` exposing embeddings, semantic search, and anti-duplicate on `TaskBoard`.

Class 1 (core) — wires `SqliteVectorStore` (or an injected `EnginePorts.vector_backend`
such as optional `QdrantVectorBackend`), `embeddings`, `dedup`, and `passive_pairs`
directly onto `TaskBoard` with zero external dependencies.
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Sequence, Tuple

from . import dedup as _dedup
from . import embeddings as _emb
from . import passive_pairs as _passive


class DedupMixin:
    """Mixin adding local SQLite embeddings, FTS5 fallback, and anti-duplicate checks."""

    @property
    def vector_backend(self) -> Any:
        """Return configured `EnginePorts.vector_backend` or lazy default `SqliteVectorStore`."""
        ports = getattr(self, "ports", None)
        configured = getattr(ports, "vector_backend", None)
        if configured is not None:
            return configured
        store = getattr(self, "_default_vector_store", None)
        if store is None or getattr(store, "_db", None) is not self.db:
            store = _emb.SqliteVectorStore(self.db)
            self._default_vector_store = store
        return store

    def index_embeddings(
        self,
        tasks: Optional[Sequence[Dict[str, Any]]] = None,
        *,
        budget: int = 0,
    ) -> Dict[str, Any]:
        """Index missing or modified task title embeddings (`budget=0` backfills all)."""
        return _emb.index_task_embeddings(self, tasks, budget=budget)

    def search_semantic(
        self,
        query: str,
        *,
        limit: int = 10,
        exclude_task_id: Optional[str] = None,
        filter_status: Optional[str] = None,
        filter_project_id: Optional[str] = None,
        min_score: float = _emb.SEMANTIC_SEARCH_MIN_SCORE_RAW,
        fallback_to_fts: bool = True,
        build_budget: int = _emb.BUILD_BUDGET,
        diagnostics: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Search tasks by meaning via configured embeddings, with automatic FTS5 fallback."""
        return _emb.semantic_search(
            self,
            query,
            limit=limit,
            exclude_task_id=exclude_task_id,
            filter_status=filter_status,
            filter_project_id=filter_project_id,
            min_score=min_score,
            fallback_to_fts=fallback_to_fts,
            build_budget=build_budget,
            diagnostics=diagnostics,
        )

    def precheck_dedup(
        self,
        title: str,
        *,
        project_id: Optional[str] = None,
        limit: int = 8,
        min_semantic_score: float = _emb.SEMANTIC_SEARCH_MIN_SCORE_RAW,
    ) -> Dict[str, Any]:
        """Read-only pre-creation duplicate check (FTS5 coverage + semantic / FTS5 fallback)."""
        return _dedup.precheck_dedup(
            self,
            title,
            project_id=project_id,
            limit=limit,
            min_semantic_score=min_semantic_score,
        )

    def hard_dedup_check(
        self,
        title: str,
        description: str = "",
        *,
        parent_task_id: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """Hard duplicate gate (`term_coverage >= 0.75`), the declared arc excluded."""
        return _dedup.hard_dedup_check(
            self, title, description, parent_task_id=parent_task_id
        )

    def sentinel_check(
        self,
        title: str,
        description: str = "",
        *,
        parent_task_id: Optional[str] = None,
        author: Optional[str] = None,
        diagnostics: Optional[Dict[str, Any]] = None,
    ) -> Optional[Dict[str, Any]]:
        """Sentinel pre-creation hold check (arc children/recall or strong semantic twin)."""
        return _dedup.sentinel_check(
            self,
            title,
            description,
            parent_task_id=parent_task_id,
            author=author,
            diagnostics=diagnostics,
        )

    def sentinel_verdict_error(
        self,
        arguments: Dict[str, Any],
        required_ids: List[str],
    ) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        """Validate author's Sentinel retry verdict (`seen`/`hold_token` + XOR verdict)."""
        return _dedup.sentinel_verdict_error(self, arguments, required_ids)

    def observe_passive_pair(
        self,
        arguments: Dict[str, Any],
        result: Dict[str, Any],
        role: Optional[str] = None,
    ) -> None:
        """Record passive calibration pairs (`passive_pairs` & `tasks.extra.dedup_pair`)."""
        _passive.observe(self, arguments, result, role=role)


__all__ = ["DedupMixin"]
