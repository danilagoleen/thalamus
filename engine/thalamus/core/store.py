"""THALAMUS core: SQLite schema, versioned migrations 1..14, FTS5, and row codecs.

Extracted from vetka_live_03/src/thalamus/core/store.py (commit 33c4b6d0e).
Class 1 (core) — zero dependency on `src.orchestration.task_board` or
`src.services.agent_registry`.

Seams & cleanups recorded in ledger:
1. `_sync_roles_table` delegates to injected `self.ports.on_sync_roles(self.db)`
   instead of reading hardcoded YAML from `src.services.agent_registry`.
2. Direct imports of `LEGACY_EXECUTION_MODE_ALIASES` (from `contract`) and
   `fts5_fetchall` (from `fts_query`) remove the monolith back-imports.
3. Deduplicated Migration 2 (dropped the unreachable second `if current < 2`
   block from `vetka_live_03/src/thalamus/core/store.py:220-259`).
4. Fixed Migration 6 / Migration 7 order so `schema_version` advances strictly
   monotonically `1 -> 2 -> ... -> 14` instead of writing 7 then downgrading to 6.
"""

from __future__ import annotations

import json
import logging
import re
import sqlite3
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from . import embeddings, inline_reports, passive_pairs
from .contract import LEGACY_EXECUTION_MODE_ALIASES
from .fts_query import fts5_fetchall

logger = logging.getLogger("THALAMUS_TASK_BOARD")

SCHEMA_VERSION_LATEST = 14

INDEXED_COLUMNS = [
    "id",
    "title",
    "description",
    "priority",
    "status",
    "phase_type",
    "complexity",
    "project_id",
    "domain",
    "assigned_to",
    "agent_type",
    "assigned_at",
    "created_by",
    "created_at",
    "started_at",
    "completed_at",
    "closed_at",
    "commit_hash",
    "commit_message",
    "updated_at",
]
_INDEXED_SET = frozenset(INDEXED_COLUMNS)

_FTS_SANITIZE_RE = re.compile(r'[^\w\s"*]')


class StoreMixin:
    """SQLite storage, schema migrations, FTS5 index, and row serialization."""

    def _ensure_schema(self) -> None:
        """Create core tasks/settings/meta tables idempotently (fast-path read first)."""
        row = self.db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='tasks'"
        ).fetchone()
        if row:
            return

        with self.db:
            self.db.executescript(
                """
                CREATE TABLE IF NOT EXISTS tasks (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    description TEXT DEFAULT '',
                    priority INTEGER DEFAULT 3,
                    status TEXT DEFAULT 'pending',
                    phase_type TEXT DEFAULT 'build',
                    complexity TEXT DEFAULT 'medium',
                    project_id TEXT DEFAULT '',
                    assigned_to TEXT DEFAULT '',
                    agent_type TEXT DEFAULT '',
                    assigned_at TEXT DEFAULT '',
                    created_by TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    started_at TEXT DEFAULT '',
                    completed_at TEXT DEFAULT '',
                    closed_at TEXT DEFAULT '',
                    commit_hash TEXT DEFAULT '',
                    commit_message TEXT DEFAULT '',
                    extra TEXT DEFAULT '{}',
                    updated_at TEXT DEFAULT ''
                );
                CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
                CREATE INDEX IF NOT EXISTS idx_tasks_priority ON tasks(priority);
                CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
                CREATE INDEX IF NOT EXISTS idx_tasks_assigned ON tasks(assigned_to);

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT
                );

                CREATE TABLE IF NOT EXISTS meta (
                    key TEXT PRIMARY KEY,
                    value TEXT
                );
                """
            )

    def _get_schema_version(self) -> int:
        try:
            row = self.db.execute(
                "SELECT value FROM meta WHERE key = 'schema_version'"
            ).fetchone()
            return int(row[0]) if row else 0
        except Exception:
            return 0

    def _set_schema_version(self, version: int) -> None:
        self.db.execute(
            "INSERT OR REPLACE INTO meta(key, value) VALUES('schema_version', ?)",
            (str(version),),
        )
        self.db.commit()

    def _run_migrations(self) -> None:
        """Run pending idempotent version-gated schema migrations (1..14)."""
        inline_reports.ensure_schema(self.db)
        embeddings.ensure_schema(self.db)
        passive_pairs.ensure_schema(self.db)
        self._sync_roles_table()
        current = self._get_schema_version()

        if current < 1:
            # Migration 1: FTS5 full-text search
            if self._table_exists("tasks_fts"):
                self._set_schema_version(1)
            else:
                if not self._exec_migration(
                    1,
                    "FTS5",
                    """
                    CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(
                        task_id UNINDEXED,
                        title,
                        description,
                        commit_message,
                        tags_text,
                        tokenize='unicode61'
                    );
                    """,
                ):
                    return

        if current < 2:
            # Migration 2: Agent notifications table
            if self._table_exists("notifications"):
                self._set_schema_version(2)
            else:
                if not self._exec_migration(
                    2,
                    "notifications",
                    """
                    CREATE TABLE IF NOT EXISTS notifications (
                        id TEXT PRIMARY KEY,
                        source_role TEXT NOT NULL,
                        target_role TEXT NOT NULL,
                        message TEXT NOT NULL,
                        ntype TEXT DEFAULT 'custom',
                        task_id TEXT DEFAULT '',
                        created_at TEXT NOT NULL,
                        read_at TEXT DEFAULT '',
                        is_read INTEGER DEFAULT 0
                    );
                    CREATE INDEX IF NOT EXISTS idx_notif_target
                        ON notifications(target_role, is_read);
                    """,
                ):
                    return

        if current < 3:
            # Migration 3: Agent registry table
            if self._table_exists("agents"):
                self._set_schema_version(3)
            else:
                if not self._exec_migration(
                    3,
                    "agents",
                    """
                    CREATE TABLE IF NOT EXISTS agents (
                        id TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        agent_type TEXT NOT NULL,
                        capabilities TEXT,
                        model_tier TEXT,
                        api_key_hash TEXT NOT NULL,
                        status TEXT DEFAULT 'active',
                        last_heartbeat TEXT,
                        created_at TEXT DEFAULT (datetime('now')),
                        updated_at TEXT DEFAULT (datetime('now'))
                    );
                    CREATE INDEX IF NOT EXISTS idx_agents_status ON agents(status);
                    CREATE INDEX IF NOT EXISTS idx_agents_type ON agents(agent_type);
                    """,
                ):
                    return

        if current < 4:
            # Migration 4: Audit log table
            if self._table_exists("audit_log"):
                self._set_schema_version(4)
            else:
                if not self._exec_migration(
                    4,
                    "audit_log",
                    """
                    CREATE TABLE IF NOT EXISTS audit_log (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        agent_id TEXT,
                        action TEXT NOT NULL,
                        task_id TEXT,
                        ip_address TEXT,
                        user_agent TEXT,
                        request_body TEXT,
                        response_status INTEGER,
                        created_at TEXT DEFAULT (datetime('now'))
                    );
                    CREATE INDEX IF NOT EXISTS idx_audit_agent ON audit_log(agent_id);
                    CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action);
                    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
                    """,
                ):
                    return

        if current < 5:
            # Migration 5: Role memories + snapshots + recall book + FTS5
            if self._table_exists("memories"):
                self._set_schema_version(5)
            else:
                if not self._exec_migration(
                    5,
                    "memories",
                    """
                    CREATE TABLE IF NOT EXISTS memories (
                        memory_id TEXT PRIMARY KEY,
                        role_id TEXT NOT NULL,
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
                    CREATE INDEX IF NOT EXISTS idx_mem_role ON memories(role_id);
                    CREATE INDEX IF NOT EXISTS idx_mem_type ON memories(memory_type);
                    CREATE INDEX IF NOT EXISTS idx_mem_role_type ON memories(role_id, memory_type);
                    CREATE INDEX IF NOT EXISTS idx_mem_task ON memories(task_id);
                    CREATE TABLE IF NOT EXISTS memory_snapshots (
                        memory_id TEXT PRIMARY KEY,
                        snapshot TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS memory_calls (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        memory_id TEXT NOT NULL,
                        role_id TEXT NOT NULL DEFAULT '',
                        door TEXT NOT NULL DEFAULT '',
                        task_id TEXT NOT NULL DEFAULT '',
                        match_key TEXT NOT NULL DEFAULT '',
                        class TEXT NOT NULL DEFAULT '',
                        created_at TEXT NOT NULL
                    );
                    CREATE INDEX IF NOT EXISTS idx_calls_mem ON memory_calls(memory_id);
                    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
                        memory_id UNINDEXED,
                        content,
                        tags_text,
                        tokenize='unicode61'
                    );
                    """,
                ):
                    return

        if current < 6:
            # Migration 6: Task pins table (ordered strictly before 7)
            if self._table_exists("task_pins"):
                self._set_schema_version(6)
            else:
                if not self._exec_migration(
                    6,
                    "task_pins",
                    """
                    CREATE TABLE IF NOT EXISTS task_pins (
                        pin_id TEXT PRIMARY KEY,
                        role_id TEXT NOT NULL,
                        task_id TEXT NOT NULL,
                        context_summary TEXT NOT NULL DEFAULT '',
                        files_modified TEXT NOT NULL DEFAULT '[]',
                        next_steps TEXT NOT NULL DEFAULT '',
                        pinned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now')),
                        UNIQUE(role_id, task_id)
                    );
                    CREATE INDEX IF NOT EXISTS idx_task_pins_role ON task_pins(role_id);
                    """,
                ):
                    return

        if current < 7:
            # Migration 7: ENGRAM L1 cache + FTS5
            if self._table_exists("engram_cache"):
                self._set_schema_version(7)
            else:
                try:
                    self.db.executescript(
                        """
                        CREATE TABLE IF NOT EXISTS engram_cache (
                            key TEXT PRIMARY KEY,
                            value TEXT NOT NULL DEFAULT '',
                            category TEXT NOT NULL DEFAULT 'default',
                            hit_count INTEGER NOT NULL DEFAULT 0,
                            match_count INTEGER NOT NULL DEFAULT 0,
                            created_at REAL NOT NULL DEFAULT 0,
                            last_hit REAL NOT NULL DEFAULT 0,
                            source_learning_id TEXT DEFAULT NULL,
                            was_presented INTEGER NOT NULL DEFAULT 0,
                            presented_at REAL DEFAULT NULL
                        );
                        CREATE INDEX IF NOT EXISTS idx_engram_category ON engram_cache(category);
                        CREATE INDEX IF NOT EXISTS idx_engram_key_prefix ON engram_cache(key);
                        """
                    )
                    try:
                        self.db.executescript(
                            """
                            CREATE VIRTUAL TABLE IF NOT EXISTS engram_cache_fts USING fts5(
                                key UNINDEXED,
                                content,
                                category UNINDEXED
                            );
                            """
                        )
                    except Exception as exc:
                        logger.debug("[TaskBoard] Migration 7: ENGRAM FTS5 deferred: %s", exc)
                    self._set_schema_version(7)
                except sqlite3.OperationalError as exc:
                    if "locked" in str(exc).lower():
                        logger.warning("[TaskBoard] Migration 7 deferred — database locked")
                        return
                    logger.warning("[TaskBoard] Migration 7 (engram_cache) failed: %s", exc)
                except Exception as exc:
                    logger.warning("[TaskBoard] Migration 7 (engram_cache) failed: %s", exc)

        if current < 8:
            # Migration 8: Token usage ledger
            if self._table_exists("token_usage"):
                self._set_schema_version(8)
            else:
                if not self._exec_migration(
                    8,
                    "token_usage",
                    """
                    CREATE TABLE IF NOT EXISTS token_usage (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        role TEXT NOT NULL DEFAULT 'internal',
                        session_id TEXT DEFAULT '',
                        provider TEXT NOT NULL,
                        model TEXT NOT NULL,
                        input_tokens INTEGER DEFAULT 0,
                        output_tokens INTEGER DEFAULT 0,
                        total_tokens INTEGER DEFAULT 0,
                        source TEXT DEFAULT '',
                        ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now'))
                    );
                    CREATE INDEX IF NOT EXISTS idx_token_usage_role ON token_usage(role);
                    CREATE INDEX IF NOT EXISTS idx_token_usage_ts ON token_usage(ts);
                    """,
                ):
                    return

        if current < 9:
            # Migration 9: REFLEX events persistence
            if self._table_exists("reflex_events"):
                self._set_schema_version(9)
            else:
                if not self._exec_migration(
                    9,
                    "reflex_events",
                    """
                    CREATE TABLE IF NOT EXISTS reflex_events (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        event_type TEXT NOT NULL,
                        pipeline_id TEXT DEFAULT '',
                        subtask_idx INTEGER DEFAULT 0,
                        phase_type TEXT DEFAULT '',
                        model_tier TEXT DEFAULT '',
                        recommended_ids TEXT DEFAULT '[]',
                        used_ids TEXT DEFAULT '[]',
                        match_rate REAL DEFAULT 0.0,
                        feedback_count INTEGER DEFAULT 0,
                        ts TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now'))
                    );
                    CREATE INDEX IF NOT EXISTS idx_reflex_ts ON reflex_events(ts);
                    CREATE INDEX IF NOT EXISTS idx_reflex_type ON reflex_events(event_type);
                    """,
                ):
                    return

        if current < 10:
            # Migration 10: Explicit task->task predicate edges
            if self._table_exists("task_edges"):
                self._set_schema_version(10)
            else:
                if not self._exec_migration(
                    10,
                    "task_edges",
                    """
                    CREATE TABLE IF NOT EXISTS task_edges (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        source_id TEXT NOT NULL,
                        target_id TEXT NOT NULL,
                        predicate TEXT NOT NULL,
                        created_by TEXT NOT NULL DEFAULT 'unknown',
                        note TEXT NOT NULL DEFAULT '',
                        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now')),
                        UNIQUE(source_id, target_id, predicate)
                    );
                    CREATE INDEX IF NOT EXISTS idx_task_edges_source ON task_edges(source_id);
                    CREATE INDEX IF NOT EXISTS idx_task_edges_target ON task_edges(target_id);
                    """,
                ):
                    return

        if current < 11:
            # Migration 11: Add indexed `domain` column to tasks
            try:
                col_check = self.db.execute(
                    "SELECT COUNT(*) FROM pragma_table_info('tasks') WHERE name='domain'"
                ).fetchone()
                if col_check and col_check[0] == 0:
                    self.db.execute("ALTER TABLE tasks ADD COLUMN domain TEXT DEFAULT ''")
                    self.db.commit()
                self._set_schema_version(11)
            except sqlite3.OperationalError as exc:
                if "locked" in str(exc).lower():
                    logger.warning("[TaskBoard] Migration 11 deferred — database locked")
                    return
                logger.warning("[TaskBoard] Migration 11 (domain column) failed: %s", exc)
            except Exception as exc:
                logger.warning("[TaskBoard] Migration 11 (domain column) failed: %s", exc)

        if current < 12:
            # Migration 12: Canonical execution_mode rename (ralph->solo, g3->duo)
            try:
                for old, new in LEGACY_EXECUTION_MODE_ALIASES.items():
                    self.db.execute(
                        "UPDATE tasks SET extra = json_set(extra, '$.execution_mode', ?) "
                        "WHERE json_extract(extra, '$.execution_mode') = ?",
                        (new, old),
                    )
                self.db.commit()
                self._set_schema_version(12)
            except sqlite3.OperationalError as exc:
                if "locked" in str(exc).lower():
                    logger.warning("[TaskBoard] Migration 12 deferred — database locked")
                    return
                logger.warning("[TaskBoard] Migration 12 (mode rename) failed: %s", exc)
            except Exception as exc:
                logger.warning("[TaskBoard] Migration 12 (mode rename) failed: %s", exc)

        if current < 13:
            # Migration 13: Debriefs canon store + FTS5 mirror
            try:
                self._ensure_debriefs_table()
                self.db.commit()
                self._set_schema_version(13)
            except sqlite3.OperationalError as exc:
                if "locked" in str(exc).lower():
                    logger.warning("[TaskBoard] Migration 13 deferred — database locked")
                    return
                logger.warning("[TaskBoard] Migration 13 (debriefs) failed: %s", exc)
            except Exception as exc:
                logger.warning("[TaskBoard] Migration 13 (debriefs) failed: %s", exc)

        if current < 14:
            # Migration 14: VIRTUAL generated column `parent_task_id` + index
            try:
                cols = [
                    r[1]
                    for r in self.db.execute("PRAGMA table_xinfo(tasks)").fetchall()
                ]
                if "parent_task_id" not in cols:
                    self.db.execute(
                        "ALTER TABLE tasks ADD COLUMN parent_task_id TEXT "
                        "GENERATED ALWAYS AS "
                        "(json_extract(extra, '$.parent_task_id')) VIRTUAL"
                    )
                self.db.execute(
                    "CREATE INDEX IF NOT EXISTS idx_tasks_parent "
                    "ON tasks(parent_task_id)"
                )
                self.db.commit()
                self._set_schema_version(14)
            except sqlite3.OperationalError as exc:
                if "locked" in str(exc).lower():
                    logger.warning("[TaskBoard] Migration 14 deferred — database locked")
                    return
                logger.warning("[TaskBoard] Migration 14 (parent column) failed: %s", exc)
            except Exception as exc:
                logger.warning("[TaskBoard] Migration 14 (parent column) failed: %s", exc)

    def _table_exists(self, name: str) -> bool:
        return (
            self.db.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
            ).fetchone()
            is not None
        )

    def _exec_migration(self, version: int, label: str, sql: str) -> bool:
        try:
            self.db.executescript(sql)
            self._set_schema_version(version)
            logger.info("[TaskBoard] Migration %d: %s created", version, label)
            return True
        except sqlite3.OperationalError as exc:
            if "locked" in str(exc).lower():
                logger.warning(
                    "[TaskBoard] Migration %d deferred — database locked", version
                )
                return False
            logger.warning("[TaskBoard] Migration %d (%s) failed: %s", version, label, exc)
            return True
        except Exception as exc:
            logger.warning("[TaskBoard] Migration %d (%s) failed: %s", version, label, exc)
            return True

    def _sync_roles_table(self) -> None:
        """Seam for pluggable THALAMUS roles-table sync (no-op when unconfigured)."""
        ports = getattr(self, "ports", None)
        hook = getattr(ports, "on_sync_roles", None) if ports is not None else None
        if hook is None:
            return
        try:
            hook(self.db)
        except sqlite3.OperationalError as exc:
            if "locked" in str(exc).lower():
                logger.warning("[TaskBoard] roles table sync deferred — database locked")
                return
            logger.warning("[TaskBoard] roles table sync failed: %s", exc)
        except Exception as exc:
            logger.warning("[TaskBoard] roles table sync failed: %s", exc)

    def _index_task_fts_inner(self, task: dict) -> None:
        """Index or re-index a single task in FTS5 inside caller's transaction."""
        task_id = task.get("id", "")
        if not task_id:
            return
        try:
            old = self.db.execute(
                "SELECT rowid FROM tasks_fts WHERE task_id = ?", (task_id,)
            ).fetchone()
            if old:
                self.db.execute("DELETE FROM tasks_fts WHERE rowid = ?", (old[0],))
            tags = task.get("tags", [])
            tags_text = " ".join(tags) if isinstance(tags, list) else str(tags or "")
            self.db.execute(
                "INSERT INTO tasks_fts(task_id, title, description, commit_message, tags_text) "
                "VALUES(?, ?, ?, ?, ?)",
                (
                    task_id,
                    task.get("title", ""),
                    task.get("description", ""),
                    task.get("commit_message", ""),
                    tags_text,
                ),
            )
        except Exception as exc:
            logger.debug("[FTS5] Index failed for %s: %s", task_id, exc)

    def _index_task_fts(self, task: dict) -> None:
        """Standalone FTS5 indexing wrapper (acquires own transaction)."""
        try:
            with self.db:
                self._index_task_fts_inner(task)
        except Exception as exc:
            logger.debug("[FTS5] Index failed for %s: %s", task.get("id", "?"), exc)

    def _remove_task_fts(self, task_id: str) -> None:
        try:
            old = self.db.execute(
                "SELECT rowid FROM tasks_fts WHERE task_id = ?", (task_id,)
            ).fetchone()
            if old:
                self.db.execute("DELETE FROM tasks_fts WHERE rowid = ?", (old[0],))
        except Exception:
            pass

    def _backfill_fts(self) -> int:
        """One-time batched backfill of existing tasks into `tasks_fts`."""
        try:
            existing = self.db.execute("SELECT COUNT(*) FROM tasks_fts").fetchone()[0]
            if existing > 0:
                return 0
        except Exception:
            return 0

        try:
            cursor = self.db.execute("SELECT * FROM tasks")
            count = 0
            batch = 0
            for row in cursor:
                task = self._row_to_task(row)
                self._index_task_fts(task)
                count += 1
                batch += 1
                if batch >= 100:
                    self.db.commit()
                    batch = 0
            if batch > 0:
                self.db.commit()
            return count
        except sqlite3.OperationalError as exc:
            if "locked" in str(exc).lower():
                logger.warning("[FTS5] Backfill skipped — database locked.")
            else:
                logger.warning("[FTS5] Backfill failed: %s", exc)
            return 0

    def search_fts(self, query: str, limit: int = 20) -> List[Dict[str, Any]]:
        """Full-text search across tasks via FTS5 with safe query sanitization."""
        if not query or not query.strip():
            return []
        try:
            sanitized = _FTS_SANITIZE_RE.sub(" ", query).strip()
            if not sanitized:
                return []
            rows = fts5_fetchall(
                self.db,
                "SELECT task_id, snippet(tasks_fts, 1, '[', ']', '...', 10) AS snippet, "
                "rank FROM tasks_fts WHERE tasks_fts MATCH ? ORDER BY rank LIMIT ?",
                (sanitized, limit),
                empty=[],
            )
            return [
                {
                    "task_id": row[0],
                    "snippet": row[1],
                    "rank": round(float(row[2]), 4),
                }
                for row in rows
            ]
        except Exception as exc:
            logger.warning("[FTS5] Search failed for query '%s': %s", query, exc)
            return []

    @staticmethod
    def _task_to_row(task: dict) -> dict:
        """Split in-memory task dict into indexed columns + `extra` JSON blob."""
        row: Dict[str, Any] = {}
        extra: Dict[str, Any] = {}
        for k, v in task.items():
            if k in _INDEXED_SET:
                if k == "priority":
                    row[k] = int(v) if v is not None else 3
                else:
                    row[k] = str(v) if v is not None else ""
            else:
                extra[k] = v
        for col in INDEXED_COLUMNS:
            if col not in row:
                row[col] = 3 if col == "priority" else ""
        row["extra"] = json.dumps(extra, default=str, ensure_ascii=False)
        return row

    @staticmethod
    def _row_to_task(row: sqlite3.Row) -> dict:
        """Merge indexed SQLite row columns with parsed `extra` JSON blob."""
        task = dict(row)
        extra_raw = task.pop("extra", "{}")
        try:
            extra = json.loads(extra_raw) if extra_raw else {}
        except (json.JSONDecodeError, TypeError):
            extra = {}
        for k, v in extra.items():
            if k not in task:
                task[k] = v
        try:
            task["priority"] = int(task.get("priority", 3))
        except (TypeError, ValueError):
            task["priority"] = 3
        for field in (
            "started_at",
            "completed_at",
            "closed_at",
            "commit_hash",
            "commit_message",
            "assigned_to",
            "assigned_at",
        ):
            if task.get(field) == "":
                task[field] = None
        return task

    def _save_task(
        self, task: dict, *, inline_report: Optional[tuple] = None
    ) -> bool:
        """Atomically persist one task + FTS5 update (+ optional inline report)."""
        row = self._task_to_row(task)
        row["updated_at"] = datetime.now(timezone.utc).isoformat()
        columns = list(row.keys())
        placeholders = ", ".join("?" for _ in columns)
        col_names = ", ".join(columns)
        values = [row[c] for c in columns]
        with self.db:
            if inline_report is not None and not inline_reports.write_submission(
                self.db, task["id"], *inline_report
            ):
                return False
            self.db.execute(
                f"INSERT OR REPLACE INTO tasks ({col_names}) VALUES ({placeholders})",
                values,
            )
            self._index_task_fts_inner(task)
        self.tasks[task["id"]] = task
        return True

    def _insert_task(self, task: dict) -> bool:
        """MARKER_201.STRICT_INSERT: strict INSERT for brand-new tasks (never overwrites)."""
        row = self._task_to_row(task)
        row["updated_at"] = datetime.now(timezone.utc).isoformat()
        columns = list(row.keys())
        placeholders = ", ".join("?" for _ in columns)
        col_names = ", ".join(columns)
        values = [row[c] for c in columns]
        with self.db:
            self.db.execute(
                f"INSERT INTO tasks ({col_names}) VALUES ({placeholders})",
                values,
            )
            self._index_task_fts_inner(task)
        self.tasks[task["id"]] = task
        return True
