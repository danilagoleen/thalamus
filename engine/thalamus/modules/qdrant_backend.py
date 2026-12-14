"""THALAMUS module (Class 2): optional Qdrant `VectorBackend` adapter & manifest entry.

Qdrant is an OPTIONAL accelerator in standalone THALAMUS:
  - Default Class 1 `core` uses `SqliteVectorStore` (brute-force cosine over float32 BLOBs)
    and degrades cleanly to FTS5 term-coverage when no embedding model is configured.
  - Install `pip install thalamus-engine[qdrant]` and pass `QdrantVectorBackend` via
    `EnginePorts(vector_backend=...)` (or `THALAMUS_VECTOR_BACKEND=qdrant`) to use Qdrant.

`qdrant_client` is imported LAZILY only when building a live client without an injected
client instance, keeping zero eager dependency cost and keeping G173 capsules 100% green.
"""

from __future__ import annotations

import logging
import os
import sqlite3
import uuid
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Set

from ..core.embeddings import SqliteVectorStore, normalize_vector

logger = logging.getLogger(__name__)

_QDRANT_NAMESPACE = uuid.UUID("a2c8a2c8-5e1f-4b90-8f0b-7a913e112004")


def _point_id(task_id: str) -> str:
    """Deterministic UUIDv5 point ID for Qdrant from any string `task_id`."""
    return str(uuid.uuid5(_QDRANT_NAMESPACE, str(task_id)))


@dataclass
class QdrantConfig:
    """Connection and collection settings for the optional Qdrant vector backend."""

    url: str = "http://localhost:6333"
    collection: str = "thalamus_tasks"
    api_key: Optional[str] = None
    timeout_s: float = 5.0
    distance: str = "Cosine"

    @classmethod
    def from_env(cls) -> "QdrantConfig":
        return cls(
            url=os.environ.get("THALAMUS_QDRANT_URL", "http://localhost:6333"),
            collection=os.environ.get("THALAMUS_QDRANT_COLLECTION", "thalamus_tasks"),
            api_key=os.environ.get("THALAMUS_QDRANT_API_KEY") or None,
            timeout_s=float(os.environ.get("THALAMUS_QDRANT_TIMEOUT_S", "5.0")),
        )


def qdrant_manifest_entry(config: Optional[QdrantConfig] = None) -> Dict[str, Any]:
    """Declarative capability block for THALAMUS and agent manifests.

    Documents Qdrant as an optional Class 2 accelerator while keeping SQLite brute-force
    cosine as the default and FTS5 term coverage as the zero-model fallback.
    """
    cfg = config or QdrantConfig.from_env()
    return {
        "name": "qdrant_vector_backend",
        "class": "thalamus_module",
        "optional": True,
        "enabled_by_default": False,
        "default_backend": SqliteVectorStore.backend_name,
        "fallback_without_model": "fts5_term_coverage",
        "install_extra": "pip install thalamus-engine[qdrant]",
        "env_vars": [
            "THALAMUS_VECTOR_BACKEND",
            "THALAMUS_QDRANT_URL",
            "THALAMUS_QDRANT_COLLECTION",
            "THALAMUS_QDRANT_API_KEY",
            "THALAMUS_QDRANT_TIMEOUT_S",
        ],
        "config": {
            "url": cfg.url,
            "collection": cfg.collection,
            "distance": cfg.distance,
            "timeout_s": cfg.timeout_s,
        },
    }


class QdrantVectorBackend:
    """Optional Qdrant implementation of the `VectorBackend` protocol.

    Accepts either an injected `client` (useful for tests or shared host Qdrant clients)
    or constructs a `qdrant_client.QdrantClient` lazily on first use.
    """

    backend_name = "qdrant"

    def __init__(
        self,
        config: Optional[QdrantConfig] = None,
        *,
        client: Any = None,
    ) -> None:
        self.config = config or QdrantConfig.from_env()
        self._client = client
        self._ensured_dim: Optional[int] = None

    def _get_client(self) -> Any:
        if self._client is not None:
            return self._client
        try:
            from qdrant_client import QdrantClient
        except ImportError as exc:
            raise RuntimeError(
                "QdrantVectorBackend requires optional dependency `qdrant-client`. "
                "Install with: pip install thalamus-engine[qdrant]"
            ) from exc
        self._client = QdrantClient(
            url=self.config.url,
            api_key=self.config.api_key,
            timeout=self.config.timeout_s,
        )
        return self._client

    def ensure_collection(self, dim: int) -> None:
        """Create the Qdrant collection lazily if it does not exist yet."""
        if dim <= 0 or self._ensured_dim == dim:
            return
        client = self._get_client()
        if hasattr(client, "collection_exists") and client.collection_exists(self.config.collection):
            self._ensured_dim = dim
            return
        if hasattr(client, "create_collection"):
            try:
                from qdrant_client.models import Distance, VectorParams

                dist = getattr(Distance, self.config.distance.upper(), Distance.COSINE)
                vec_params: Any = VectorParams(size=dim, distance=dist)
            except ImportError:
                vec_params = {"size": dim, "distance": self.config.distance}
            client.create_collection(
                collection_name=self.config.collection,
                vectors_config=vec_params,
            )
        self._ensured_dim = dim

    def upsert(
        self,
        task_id: str,
        vector: Sequence[float],
        *,
        model: str,
        text_hash: str,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> None:
        unit = normalize_vector(vector)
        self.ensure_collection(len(unit))
        client = self._get_client()
        payload: Dict[str, Any] = {
            "task_id": str(task_id),
            "model": str(model or ""),
            "text_hash": str(text_hash or ""),
        }
        if metadata:
            payload.update(metadata)

        point: Any
        try:
            from qdrant_client.models import PointStruct

            point = PointStruct(id=_point_id(task_id), vector=unit, payload=payload)
        except ImportError:
            point = {"id": _point_id(task_id), "vector": unit, "payload": payload}
        client.upsert(collection_name=self.config.collection, points=[point])

    def get_hash(self, task_id: str, *, model: str) -> Optional[str]:
        client = self._get_client()
        if not hasattr(client, "retrieve"):
            return None
        try:
            records = client.retrieve(
                collection_name=self.config.collection,
                ids=[_point_id(task_id)],
                with_payload=True,
                with_vectors=False,
            )
        except Exception:
            return None
        for rec in records or []:
            payload = getattr(rec, "payload", None)
            if payload is None and isinstance(rec, dict):
                payload = rec.get("payload")
            if isinstance(payload, dict) and str(payload.get("model") or "") == str(model or ""):
                h = payload.get("text_hash")
                return str(h) if h is not None else None
        return None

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

        unit = normalize_vector(query_vector)
        client = self._get_client()
        fetch_limit = max(limit * 4, 32) if (task_ids is not None or exclude_task_id or model) else limit

        raw_hits: Any
        if hasattr(client, "query_points"):
            resp = client.query_points(
                collection_name=self.config.collection,
                query=unit,
                limit=fetch_limit,
                score_threshold=min_score if min_score > 0 else None,
                with_payload=True,
            )
            raw_hits = getattr(resp, "points", resp)
        else:
            raw_hits = client.search(
                collection_name=self.config.collection,
                query_vector=unit,
                limit=fetch_limit,
                score_threshold=min_score if min_score > 0 else None,
                with_payload=True,
            )

        out: List[Dict[str, Any]] = []
        for hit in raw_hits or []:
            payload = getattr(hit, "payload", None)
            score = getattr(hit, "score", None)
            if isinstance(hit, dict):
                payload = hit.get("payload")
                score = hit.get("score")
            if not isinstance(payload, dict) or score is None:
                continue
            tid = str(payload.get("task_id") or "")
            if not tid or (exclude_task_id and tid == exclude_task_id):
                continue
            if task_ids is not None and tid not in task_ids:
                continue
            if model is not None and str(payload.get("model") or "") != str(model):
                continue
            fscore = float(score)
            if fscore < min_score:
                continue
            out.append({"task_id": tid, "score": round(fscore, 4)})
            if len(out) >= limit:
                break

        out.sort(key=lambda item: (-item["score"], item["task_id"]))
        return out[:limit]

    def delete(self, task_id: str) -> None:
        client = self._get_client()
        if hasattr(client, "delete"):
            client.delete(
                collection_name=self.config.collection,
                points_selector=[_point_id(task_id)],
            )

    def count(self, *, model: Optional[str] = None) -> int:
        client = self._get_client()
        if not hasattr(client, "count"):
            return 0
        resp = client.count(collection_name=self.config.collection, exact=True)
        if isinstance(resp, int):
            return resp
        if isinstance(resp, dict):
            return int(resp.get("count", 0))
        return int(getattr(resp, "count", 0))


def build_vector_backend(
    db: sqlite3.Connection,
    *,
    backend_kind: str = "auto",
    qdrant_config: Optional[QdrantConfig] = None,
    qdrant_client: Any = None,
) -> Any:
    """Factory selecting `SqliteVectorStore` (default) or optional `QdrantVectorBackend`."""
    kind = (backend_kind or "auto").strip().lower()
    if kind == "auto":
        kind = os.environ.get("THALAMUS_VECTOR_BACKEND", "sqlite").strip().lower()
    if kind == "qdrant":
        return QdrantVectorBackend(config=qdrant_config, client=qdrant_client)
    return SqliteVectorStore(db)


__all__ = [
    "QdrantConfig",
    "QdrantVectorBackend",
    "build_vector_backend",
    "qdrant_manifest_entry",
]
