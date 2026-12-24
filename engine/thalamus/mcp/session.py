"""THALAMUS MCP Session Door: Strict Read vs Bind Split.

Cuts the monolithic `SessionInitTool` knot in half:
- `read_session(...)` & `session_status(...)` are **STRICTLY READ-ONLY**.
  When backed by a file DB, they open an explicit `mode=ro` SQLite URI
  connection (or set `PRAGMA query_only = ON` for in-memory DBs), proving at
  the database engine level that zero writes occur: never acks notifications,
  never writes `CLAUDE.md` or role-state files, never mutates `agent_sessions`,
  never auto-provisions roles.
- `bind_session(...)` is the **EXPLICIT WRITE PATH** that validates the role,
  persists the session record in `agent_sessions`, records optional Class 2
  telemetry/pulse, and returns the bound session alongside a fresh read snapshot.
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Union

from ..core import role_sessions
from ..core.board import TaskBoard
from ..modules.bundle import ThalamusModuleBundle


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def ensure_session_schema(db: sqlite3.Connection) -> None:
    """Create `agent_sessions` table idempotently (called ONLY on write paths)."""
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS agent_sessions (
            session_id TEXT PRIMARY KEY,
            role TEXT NOT NULL,
            client_type TEXT DEFAULT '',
            workplace TEXT DEFAULT '',
            metadata_json TEXT DEFAULT '{}',
            bound_at TEXT NOT NULL,
            last_seen_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_agent_sessions_role ON agent_sessions(role);
        """
    )
    db.commit()


def _open_readonly(source: Union[TaskBoard, Path, str]) -> tuple[sqlite3.Connection, bool]:
    """Open a strictly read-only SQLite connection.

    Returns `(conn, should_close)`. For file-backed DBs, uses SQLite URI
    `?mode=ro` so ANY write attempt fails immediately with OperationalError.
    For `:memory:` TaskBoards, temporarily enforces `PRAGMA query_only = ON`.
    """
    if isinstance(source, (str, Path)):
        path = Path(source).resolve()
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        conn.row_factory = sqlite3.Row
        return conn, True

    board_file = getattr(source, "board_file", None)
    if board_file is not None:
        bf_str = str(board_file)
        if bf_str != ":memory:" and Path(bf_str).exists():
            path = Path(bf_str).resolve()
            conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
            conn.row_factory = sqlite3.Row
            return conn, True

    conn = source.db
    conn.execute("PRAGMA query_only = ON")
    return conn, False


def _release_readonly(conn: sqlite3.Connection, should_close: bool) -> None:
    if should_close:
        conn.close()
    else:
        conn.execute("PRAGMA query_only = OFF")


def _table_exists(conn: sqlite3.Connection, name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?",
        (name,),
    ).fetchone()
    return row is not None


class SessionDoor:
    """Clean read-vs-bind session coordinator with zero hidden side effects."""

    def __init__(
        self,
        board: TaskBoard,
        *,
        bundle: Optional[ThalamusModuleBundle] = None,
    ) -> None:
        self.board = board
        self.bundle = bundle if bundle is not None else ThalamusModuleBundle.core_only()

    def read_session(
        self,
        *,
        role: Optional[str] = None,
        session_id: Optional[str] = None,
        env: Optional[Mapping[str, str]] = None,
        mcp_client_name: Optional[str] = None,
        limit_pinned: int = 5,
        limit_notifs: int = 10,
        limit_pending: int = 10,
    ) -> Dict[str, Any]:
        """Strictly read-only session orientation snapshot.

        Guarantees:
        - Opens SQLite read-only (`mode=ro` or `PRAGMA query_only = ON`).
        - Zero DB writes, zero filesystem writes, zero notification acks.
        """
        conn, should_close = _open_readonly(self.board)
        try:
            # 1) Board status summary
            status_counts: Dict[str, int] = {}
            top_pending: List[Dict[str, Any]] = []
            active_claimed: List[Dict[str, Any]] = []
            if _table_exists(conn, "tasks"):
                for row in conn.execute(
                    "SELECT status, COUNT(*) FROM tasks GROUP BY status"
                ).fetchall():
                    status_counts[str(row[0])] = int(row[1])

                for row in conn.execute(
                    """
                    SELECT id, title, priority, project_id, assigned_to
                    FROM tasks
                    WHERE status = 'pending'
                    ORDER BY priority ASC, created_at ASC
                    LIMIT ?
                    """,
                    (max(1, int(limit_pending)),),
                ).fetchall():
                    top_pending.append(
                        {
                            "task_id": row[0],
                            "title": row[1],
                            "priority": row[2],
                            "project_id": row[3],
                            "assigned_to": row[4],
                        }
                    )

                if role:
                    for row in conn.execute(
                        """
                        SELECT id, title, status, project_id, parent_task_id
                        FROM tasks
                        WHERE LOWER(assigned_to) = LOWER(?) AND status IN ('claimed', 'in_progress')
                        ORDER BY updated_at DESC
                        """,
                        (role,),
                    ).fetchall():
                        active_claimed.append(
                            {
                                "task_id": row[0],
                                "title": row[1],
                                "status": row[2],
                                "project_id": row[3],
                                "parent_task_id": row[4],
                            }
                        )

            # 2) Pinned tasks (read-only; supports task_pins with optional unpinned_at soft-delete)
            pinned_tasks: List[Dict[str, Any]] = []
            if role and _table_exists(conn, "task_pins"):
                pin_cols = {r[1] for r in conn.execute("PRAGMA table_info(task_pins)").fetchall()}
                active_clause = "AND (p.unpinned_at IS NULL OR p.unpinned_at = '')" if "unpinned_at" in pin_cols else ""
                for row in conn.execute(
                    f"""
                    SELECT p.pin_id, p.task_id, p.role_id, p.context_summary, p.pinned_at,
                           t.title, t.status
                    FROM task_pins p
                    LEFT JOIN tasks t ON t.id = p.task_id
                    WHERE LOWER(p.role_id) = LOWER(?) {active_clause}
                    ORDER BY p.pinned_at DESC
                    LIMIT ?
                    """,
                    (role, max(1, int(limit_pinned))),
                ).fetchall():
                    pinned_tasks.append(
                        {
                            "pin_id": row[0],
                            "task_id": row[1],
                            "role_id": row[2],
                            "context_summary": row[3],
                            "pinned_at": row[4],
                            "task_title": row[5],
                            "task_status": row[6],
                        }
                    )

            # 3) Unread notifications preview (STRICTLY NEVER ACKED on read!)
            unread_notifs: List[Dict[str, Any]] = []
            unread_total = 0
            if role and _table_exists(conn, "notifications"):
                unread_total = int(
                    conn.execute(
                        "SELECT COUNT(*) FROM notifications WHERE LOWER(target_role) = LOWER(?) AND is_read = 0",
                        (role,),
                    ).fetchone()[0]
                )
                for row in conn.execute(
                    """
                    SELECT id, source_role, task_id, message, ntype, created_at
                    FROM notifications
                    WHERE LOWER(target_role) = LOWER(?) AND is_read = 0
                    ORDER BY created_at DESC
                    LIMIT ?
                    """,
                    (role, max(1, int(limit_notifs))),
                ).fetchall():
                    unread_notifs.append(
                        {
                            "id": row[0],
                            "source_role": row[1],
                            "task_id": row[2],
                            "message": row[3],
                            "ntype": row[4],
                            "created_at": row[5],
                        }
                    )

            # 4) Existing session binding (if agent_sessions table exists)
            session_binding = self._read_binding_from_conn(
                conn, session_id=session_id, role=role
            )

            # 5) Optional Class 2 read-only enrichment
            role_info = None
            if role and self.bundle.registry is not None:
                entry = self.bundle.registry.get(role)
                if entry is not None:
                    role_info = entry.to_dict()

            client_hint = None
            if self.bundle.client_layouts is not None:
                client_hint = self.bundle.client_layouts.detect_client(
                    env=env, mcp_client_name=mcp_client_name
                )

            return {
                "success": True,
                "mode": "read_only",
                "writes_performed": 0,
                "role": role,
                "role_info": role_info,
                "session_binding": session_binding,
                "client_hint": client_hint,
                "board_summary": {
                    "counts_by_status": status_counts,
                    "top_pending": top_pending,
                },
                "active_claimed_tasks": active_claimed,
                "pinned_tasks": pinned_tasks,
                "unread_notifications": {
                    "unread_total": unread_total,
                    "shown": len(unread_notifs),
                    "acked": False,
                    "items": unread_notifs,
                },
                "manifest_summary": {
                    "enabled_modules": self.bundle.build_manifest()["enabled_modules"],
                },
            }
        finally:
            _release_readonly(conn, should_close)

    def bind_session(
        self,
        *,
        role: str,
        session_id: Optional[str] = None,
        client_type: Optional[str] = None,
        workplace: str = "",
        metadata: Optional[Dict[str, Any]] = None,
        model: str = "",
        env: Optional[Mapping[str, str]] = None,
        mcp_client_name: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Explicit write path: validate role, bind session in SQLite, return snapshot."""
        cleaned_role = str(role or "").strip()
        if not cleaned_role:
            return {"success": False, "error": "role is required for bind_session"}

        if self.bundle.registry is not None and len(self.bundle.registry) > 0:
            try:
                cleaned_role = self.bundle.registry.resolve_role(cleaned_role) or cleaned_role
            except ValueError as exc:
                return {"success": False, "error": str(exc)}

        sid = str(session_id or "").strip() or f"sess_{uuid.uuid4().hex[:12]}"
        detected_client = client_type or ""
        if not detected_client and self.bundle.client_layouts is not None:
            detected_client = self.bundle.client_layouts.detect_client(
                env=env, mcp_client_name=mcp_client_name
            )["client_id"]

        # Older sessions of the role are replaced here and told to stop.
        binding = role_sessions.bind_role_session(
            self.board, role=cleaned_role, session_id=sid, cli=detected_client, model=model
        )
        sid = binding["session_id"]
        ensure_session_schema(self.board.db)
        now = _utc_now()
        meta_json = json.dumps(metadata or {})
        self.board.db.execute(
            """
            INSERT INTO agent_sessions (
                session_id, role, client_type, workplace, metadata_json, bound_at, last_seen_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(session_id) DO UPDATE SET
                role = excluded.role,
                client_type = excluded.client_type,
                workplace = excluded.workplace,
                metadata_json = excluded.metadata_json,
                last_seen_at = excluded.last_seen_at
            """,
            (sid, cleaned_role, detected_client, workplace, meta_json, now, now),
        )
        self.board.db.commit()

        # Optional Class 2 write-side telemetry (explicitly on bind, never on read)
        if self.bundle.registry is not None:
            self.bundle.registry.record_session(
                self.board.db, cleaned_role, model=model, cli=detected_client
            )

        snapshot = self.read_session(
            role=cleaned_role,
            session_id=sid,
            env=env,
            mcp_client_name=mcp_client_name,
        )
        return {
            "success": True,
            "mode": "bind",
            "bound": True,
            "replaced_sessions": binding["replaced"],
            "session": {
                "session_id": sid,
                "role": cleaned_role,
                "client_type": detected_client,
                "workplace": workplace,
                "metadata": metadata or {},
                "bound_at": now,
            },
            "snapshot": snapshot,
        }

    def session_status(
        self,
        *,
        session_id: Optional[str] = None,
        role: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Strictly read-only session status lookup."""
        conn, should_close = _open_readonly(self.board)
        try:
            if not _table_exists(conn, "agent_sessions"):
                return {
                    "success": True,
                    "mode": "read_only",
                    "writes_performed": 0,
                    "sessions": [],
                }
            sql = """
                SELECT session_id, role, client_type, workplace, metadata_json, bound_at, last_seen_at
                FROM agent_sessions
                WHERE 1=1
            """
            params: List[Any] = []
            if session_id:
                sql += " AND session_id = ?"
                params.append(session_id)
            if role:
                sql += " AND LOWER(role) = LOWER(?)"
                params.append(role)
            sql += " ORDER BY last_seen_at DESC LIMIT 50"
            sessions = [
                {
                    "session_id": r[0],
                    "role": r[1],
                    "client_type": r[2],
                    "workplace": r[3],
                    "metadata": json.loads(r[4] or "{}"),
                    "bound_at": r[5],
                    "last_seen_at": r[6],
                }
                for r in conn.execute(sql, params).fetchall()
            ]
            return {
                "success": True,
                "mode": "read_only",
                "writes_performed": 0,
                "sessions": sessions,
            }
        finally:
            _release_readonly(conn, should_close)

    @staticmethod
    def _read_binding_from_conn(
        conn: sqlite3.Connection,
        *,
        session_id: Optional[str],
        role: Optional[str],
    ) -> Optional[Dict[str, Any]]:
        if not _table_exists(conn, "agent_sessions"):
            return None
        row = None
        if session_id:
            row = conn.execute(
                """
                SELECT session_id, role, client_type, workplace, metadata_json, bound_at, last_seen_at
                FROM agent_sessions WHERE session_id = ?
                """,
                (session_id,),
            ).fetchone()
        elif role:
            row = conn.execute(
                """
                SELECT session_id, role, client_type, workplace, metadata_json, bound_at, last_seen_at
                FROM agent_sessions WHERE LOWER(role) = LOWER(?)
                ORDER BY last_seen_at DESC LIMIT 1
                """,
                (role,),
            ).fetchone()
        if not row:
            return None
        return {
            "session_id": row[0],
            "role": row[1],
            "client_type": row[2],
            "workplace": row[3],
            "metadata": json.loads(row[4] or "{}"),
            "bound_at": row[5],
            "last_seen_at": row[6],
        }


__all__ = ["SessionDoor", "ensure_session_schema"]
