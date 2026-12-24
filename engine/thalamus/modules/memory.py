"""THALAMUS module (Class 2): Role Memory, Recall & Soft-Delete Forget mechanism.

Provides SQLite-backed `memories` + `memories_fts` persistence, bilingual
lexical + trigger-key recall (`remember` / `recall`), tombstone-audited
soft deletion (`forget`), and `EnginePorts.on_claim_recall` integration.
"""

from __future__ import annotations

import json
import re
import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Sequence

from ..core.fts_query import fts5_fetchall
from ..core.ports import EnginePorts

_TOKEN_RE = re.compile(r"[a-zA-Z0-9_\u0400-\u04ff]{2,}")


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _tokens(text: str) -> set[str]:
    return {m.group(0).lower() for m in _TOKEN_RE.finditer(text or "")}


def ensure_memory_schema(db: sqlite3.Connection) -> None:
    """Create/upgrade Class 2 `memories` and `memories_fts` tables (compatible with schema v1..14)."""
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS memories (
            memory_id TEXT PRIMARY KEY,
            role_id TEXT NOT NULL DEFAULT '',
            project_id TEXT NOT NULL DEFAULT '',
            task_id TEXT NOT NULL DEFAULT '',
            memory_type TEXT NOT NULL DEFAULT 'learning',
            content TEXT NOT NULL,
            tags JSON DEFAULT '[]',
            trigger_keys JSON DEFAULT '[]',
            created_at TEXT NOT NULL,
            expires_at TEXT DEFAULT NULL,
            hit_count INTEGER NOT NULL DEFAULT 0,
            last_recalled_at TEXT DEFAULT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_memories_role ON memories(role_id);
        CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
            memory_id UNINDEXED,
            content,
            tags_text,
            tokenize='unicode61'
        );
        """
    )
    cols = {r[1] for r in db.execute("PRAGMA table_info(memories)").fetchall()}
    for col_name, col_def in (
        ("forgotten_at", "TEXT DEFAULT NULL"),
        ("forgotten_reason", "TEXT DEFAULT NULL"),
        ("forgotten_by", "TEXT DEFAULT NULL"),
    ):
        if col_name not in cols:
            db.execute(f"ALTER TABLE memories ADD COLUMN {col_name} {col_def}")
    db.commit()


class MemoryStore:
    """Portable role memory & recall store operating on a SQLite connection."""

    def remember(
        self,
        db: sqlite3.Connection,
        *,
        role_id: str,
        content: str,
        memory_type: str = "learning",
        project_id: str = "",
        task_id: str = "",
        tags: Optional[Sequence[str]] = None,
        trigger_keys: Optional[Sequence[str]] = None,
        expires_at: Optional[str] = None,
    ) -> Dict[str, Any]:
        text = str(content or "").strip()
        if not text:
            raise ValueError("Memory content must be non-empty")
        ensure_memory_schema(db)
        mid = f"mem_{uuid.uuid4().hex[:12]}"
        now = _utc_now()
        tags_list = [str(t).strip() for t in (tags or ()) if str(t).strip()]
        keys_list = [str(k).strip() for k in (trigger_keys or ()) if str(k).strip()]
        db.execute(
            """
            INSERT INTO memories (
                memory_id, role_id, project_id, task_id, memory_type,
                content, tags, trigger_keys, created_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                mid,
                str(role_id or "").strip(),
                str(project_id or "").strip(),
                str(task_id or "").strip(),
                str(memory_type or "learning").strip(),
                text,
                json.dumps(tags_list),
                json.dumps(keys_list),
                now,
                expires_at,
            ),
        )
        db.execute(
            "INSERT INTO memories_fts (memory_id, content, tags_text) VALUES (?, ?, ?)",
            (mid, text, " ".join([*tags_list, *keys_list])),
        )
        db.commit()
        return {
            "success": True,
            "memory_id": mid,
            "role_id": str(role_id or "").strip(),
            "memory_type": memory_type,
            "created_at": now,
        }

    def recall(
        self,
        db: sqlite3.Connection,
        query: str,
        *,
        role_id: Optional[str] = None,
        project_id: Optional[str] = None,
        limit: int = 5,
        include_forgotten: bool = False,
        record_hits: bool = True,
    ) -> List[Dict[str, Any]]:
        """Recall relevant memories via FTS5 + trigger-key overlap."""
        try:
            exists = db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='memories'"
            ).fetchone()
            if not exists:
                return []
        except sqlite3.OperationalError:
            return []

        now = _utc_now()
        q_tokens = _tokens(query)
        candidates: Dict[str, Dict[str, Any]] = {}

        cols = {r[1] for r in db.execute("PRAGMA table_info(memories)").fetchall()}
        forgotten_expr = "m.forgotten_at" if "forgotten_at" in cols else "NULL"
        forgotten_plain = "forgotten_at" if "forgotten_at" in cols else "NULL"

        # 1) FTS5 OR-prefetch for broad recall
        if q_tokens:
            fts_q = " OR ".join(sorted(q_tokens)[:12])
            if fts_q:
                try:
                    rows = fts5_fetchall(
                        db,
                        f"""
                        SELECT m.memory_id, m.role_id, m.project_id, m.task_id,
                               m.memory_type, m.content, m.tags,
                               m.trigger_keys, m.created_at, m.expires_at,
                               m.hit_count, m.last_recalled_at, {forgotten_expr}
                        FROM memories_fts f
                        JOIN memories m ON m.memory_id = f.memory_id
                        WHERE memories_fts MATCH ?
                          AND (? = '' OR m.role_id = '' OR m.role_id = ? COLLATE NOCASE)
                        ORDER BY f.rank
                        LIMIT 40
                        """,
                        (fts_q, role_id or "", role_id or ""),
                        empty=[],
                    )
                    for r in rows or ():
                        candidates[r[0]] = self._row_to_dict(r)
                except sqlite3.OperationalError:
                    pass

        # 2) Fallback / trigger-key scan scoped to role
        if len(candidates) < limit:
            sql = f"""
                SELECT memory_id, role_id, project_id, task_id,
                       memory_type, content, tags,
                       trigger_keys, created_at, expires_at,
                       hit_count, last_recalled_at, {forgotten_plain}
                FROM memories
                WHERE 1=1
            """
            params: List[Any] = []
            if role_id:
                sql += " AND (role_id = ? COLLATE NOCASE OR role_id = '')"
                params.append(role_id)
            sql += " ORDER BY created_at DESC LIMIT 60"
            for r in db.execute(sql, params).fetchall():
                candidates.setdefault(r[0], self._row_to_dict(r))

        scored: List[tuple[float, Dict[str, Any]]] = []
        for item in candidates.values():
            if not include_forgotten and item.get("forgotten_at"):
                continue
            if item.get("expires_at") and str(item["expires_at"]) < now:
                continue
            if role_id and item["role_id"] and item["role_id"].lower() != role_id.lower():
                continue
            if project_id and item["project_id"] and item["project_id"].lower() != project_id.lower():
                continue

            score = 0.0
            key_tokens = set()
            for k in item["trigger_keys"]:
                key_tokens.update(_tokens(k))
            body_tokens = _tokens(item["content"]) | _tokens(" ".join(item["tags"]))

            for tok in q_tokens:
                if tok in key_tokens:
                    score += 3.0
                elif tok in body_tokens:
                    score += 1.0
            if role_id and item["role_id"].lower() == role_id.lower():
                score += 0.5
            if score > 0.0 or not q_tokens:
                scored.append((score, item))

        scored.sort(key=lambda pair: (-pair[0], pair[1]["created_at"]))
        top = [item for _, item in scored[: max(1, int(limit))]]

        if record_hits and top:
            try:
                for item in top:
                    db.execute(
                        "UPDATE memories SET hit_count = hit_count + 1, last_recalled_at = ? WHERE memory_id = ?",
                        (now, item["memory_id"]),
                    )
                    item["hit_count"] = int(item["hit_count"]) + 1
                    item["last_recalled_at"] = now
                db.commit()
            except sqlite3.OperationalError:
                # Read-only connections skip hit recording cleanly
                pass

        return top

    def forget(
        self,
        db: sqlite3.Connection,
        memory_id: str,
        *,
        reason: str,
        by_role: str,
    ) -> Dict[str, Any]:
        """Soft-delete a memory with an explicit audit tombstone."""
        why = str(reason or "").strip()
        if not why:
            return {"success": False, "error": "reason is required to forget a memory"}
        ensure_memory_schema(db)
        row = db.execute(
            "SELECT memory_id, forgotten_at FROM memories WHERE memory_id = ?",
            (memory_id,),
        ).fetchone()
        if not row:
            return {"success": False, "error": f"Memory '{memory_id}' not found"}
        if row[1]:
            return {
                "success": True,
                "memory_id": memory_id,
                "already_forgotten": True,
                "forgotten_at": row[1],
            }
        now = _utc_now()
        db.execute(
            """
            UPDATE memories
            SET forgotten_at = ?, forgotten_reason = ?, forgotten_by = ?
            WHERE memory_id = ?
            """,
            (now, why, str(by_role or "").strip(), memory_id),
        )
        db.execute("DELETE FROM memories_fts WHERE memory_id = ?", (memory_id,))
        db.commit()
        return {
            "success": True,
            "memory_id": memory_id,
            "forgotten_at": now,
            "forgotten_reason": why,
            "forgotten_by": str(by_role or "").strip(),
        }

    def make_claim_recall_hook(self, db_getter):
        """Build an `EnginePorts.on_claim_recall` callable bound to a board's DB."""
        def _hook(role: str, task_id: str, title: str, tags: List[str], limit: int) -> Dict[str, Any]:
            query = " ".join([title or "", *(tags or ())]).strip()
            items = self.recall(db_getter(), query, role_id=role, limit=limit)
            return {
                "memories": items,
                "digest": f"Recalled {len(items)} memories for role={role} task={task_id}",
            }
        return _hook

    def wire_ports(self, ports: EnginePorts, *, db_getter) -> EnginePorts:
        if ports.on_claim_recall is None:
            ports.on_claim_recall = self.make_claim_recall_hook(db_getter)
        return ports

    @staticmethod
    def _row_to_dict(row: tuple) -> Dict[str, Any]:
        return {
            "memory_id": row[0],
            "role_id": row[1],
            "project_id": row[2],
            "task_id": row[3],
            "memory_type": row[4],
            "content": row[5],
            "tags": json.loads(row[6] or "[]"),
            "trigger_keys": json.loads(row[7] or "[]"),
            "created_at": row[8],
            "expires_at": row[9],
            "hit_count": row[10],
            "last_recalled_at": row[11],
            "forgotten_at": row[12],
        }


def memory_manifest_entry(store: Optional[MemoryStore] = None) -> Dict[str, Any]:
    return {
        "module": "memory",
        "layer": "thalamus_module",
        "optional": True,
        "enabled": store is not None,
        "actions": ["remember", "recall", "forget"],
        "ports_wired": ["on_claim_recall"],
        "storage": "SQLite memories + memories_fts (same board DB)",
    }


__all__ = [
    "MemoryStore",
    "ensure_memory_schema",
    "memory_manifest_entry",
]
