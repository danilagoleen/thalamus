"""THALAMUS core: foundation TaskBoardBase composing storage, lineage, debrief, and connections.

Extracted from vetka_live_03/src/orchestration/task_board.py (commit 33c4b6d0e),
lines 835-943, 1007-1276, 1515-1660, 1955-2095, 4599-4623.
Class 1 (core) — zero dependency on `mcp`, `vetka_live_03`, or local settings.

Slices 2 and 3 build the de-knotted workflow methods (`notify`, `update_task`,
`heartbeat`, `claim_task`, `add_task`, `complete_task`) on top of this base.
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import time
import weakref
from pathlib import Path
from typing import Any, Dict, List, Optional

from . import inline_reports as _inline_reports
from .board_connections import ThreadedConnectionMixin
from .debrief_mixin import DebriefMixin
from .heartbeat_mixin import HeartbeatMixin
from .lineage import LineageMixin
from .notify_mixin import NotifyMixin
from .paths import TASK_BOARD_DB, TASK_BOARD_FILE, _TASK_BOARD_FALLBACK
from .ports import EnginePorts
from .store import StoreMixin
from .update_mixin import UpdateMixin

logger = logging.getLogger("THALAMUS_TASK_BOARD")

_task_counter: int = 0
_task_counter_pid: int = os.getpid()

DEFAULT_PROTOCOL_VERSION = "multitask_mcp_v1"
DEFAULT_VERIFIER_PASS_THRESHOLD = float(
    os.getenv("THALAMUS_VERIFIER_PASS_THRESHOLD")
    or os.getenv("VETKA_VERIFIER_PASS_THRESHOLD")
    or "0.75"
)


def _generate_task_id() -> str:
    """Generate a process-unique task ID (`tb_<epoch>_<pid>_<counter>`)."""
    global _task_counter
    _task_counter += 1
    return f"tb_{int(time.time())}_{_task_counter_pid}_{_task_counter}"


class RepeatedFailureGuard:
    """Rolling-window failure tracker detecting repeated agent action failures."""

    def __init__(
        self,
        window_seconds: int = 3600,
        threshold: int = 2,
        cooldown_seconds: int = 3600,
    ) -> None:
        self.window_seconds = window_seconds
        self.threshold = threshold
        self.cooldown_seconds = cooldown_seconds
        self._failures: Dict[tuple, List[float]] = {}
        self._last_alert: Dict[tuple, float] = {}

    def record(
        self, role: str, action: str, task_id: str, error_detail: str = ""
    ) -> Dict[str, Any]:
        key = (role, action, task_id)
        now = time.time()
        if key in self._failures:
            self._failures[key] = [
                ts for ts in self._failures[key] if now - ts < self.window_seconds
            ]
        self._failures.setdefault(key, []).append(now)
        count = len(self._failures[key])

        should_alert = (
            count >= self.threshold
            and (now - self._last_alert.get(key, 0)) >= self.cooldown_seconds
        )
        result: Dict[str, Any] = {"count": count, "alert": False, "key": key}
        if should_alert:
            self._last_alert[key] = now
            result["alert"] = True
            result["message"] = (
                f"REPEATED_FAILURE: {role} hit {action} on {task_id} "
                f"{count} times — possible engine bug or dangerous loop. "
                f"Last error: {error_detail[:200]}"
            )
            logger.warning("[RepeatedFailureGuard] %s", result["message"])
        return result

    def get_stats(self) -> List[Dict[str, Any]]:
        now = time.time()
        stats = []
        for (role, action, task_id), timestamps in self._failures.items():
            active = [ts for ts in timestamps if now - ts < self.window_seconds]
            if active:
                stats.append(
                    {
                        "role": role,
                        "action": action,
                        "task_id": task_id,
                        "count": len(active),
                        "last": max(active),
                    }
                )
        return stats

    def clear(self) -> None:
        self._failures.clear()
        self._last_alert.clear()


class TaskBoardBase(
    NotifyMixin,
    UpdateMixin,
    HeartbeatMixin,
    StoreMixin,
    LineageMixin,
    DebriefMixin,
    ThreadedConnectionMixin,
):
    """Standalone SQLite-backed board foundation with explicit port seams."""

    db_path: Optional[Path] = None
    QA_BYPASS_PHASES = frozenset({"research", "recon"})
    _RESEARCH_PHASES = QA_BYPASS_PHASES
    _ACK_CURSOR_PREFIX = "__ack_cursor__:"
    _WAKE_NAMED_PREFIX = "__wake_named__:"

    def __init__(
        self,
        board_file: Optional[Path] = None,
        *,
        ports: Optional[EnginePorts] = None,
    ) -> None:
        self.ports: EnginePorts = ports or EnginePorts()

        if board_file is not None:
            board_path = Path(board_file)
            if str(board_path).endswith(".json"):
                self.board_file = board_path
                self.db_path = board_path.parent / (board_path.stem + ".db")
            elif str(board_path).endswith(".db"):
                self.db_path = board_path
                self.board_file = board_path.parent / (board_path.stem + ".json")
            else:
                self.db_path = board_path
                self.board_file = TASK_BOARD_FILE
        else:
            self.db_path = TASK_BOARD_DB
            self.board_file = TASK_BOARD_FILE

        self.tasks: Dict[str, Dict[str, Any]] = {}
        self.settings: Dict[str, Any] = {
            "max_concurrent": 2,
            "auto_dispatch": True,
        }
        self.integrity_warning: str = ""
        self._repeated_failure_guard = RepeatedFailureGuard()

        self._adopt_connection(self._connect())
        self._ensure_schema()
        self._run_migrations()
        self._migrate_json_to_sqlite()

        db_settings = self._load_settings()
        if db_settings:
            self.settings.update(db_settings)

        self.tasks = self._load_all_tasks()

        if self.ports.event_bus_factory is not None:
            try:
                self.event_bus = self.ports.event_bus_factory(self.db_path)
            except Exception:
                self.event_bus = None
        else:
            self.event_bus = None

        if self.ports.on_stale_autorecover is not None:
            try:
                self.ports.on_stale_autorecover(self)
            except Exception as exc:
                logger.warning("[TaskBoard] stale autorecover hook failed: %s", exc)

        self._db_finalizer = weakref.finalize(
            self,
            ThreadedConnectionMixin._close_all_connections,
            self._conns,
            self._conn_lock,
        )

    def _connect(self) -> sqlite3.Connection:
        """Open a per-thread SQLite WAL connection tuned for concurrent access."""
        assert self.db_path is not None
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA busy_timeout=15000")
        conn.execute("PRAGMA synchronous=NORMAL")
        conn.row_factory = sqlite3.Row
        return conn

    def close(self) -> None:
        """Close every thread's SQLite connection and checkpoint WAL."""
        self._ensure_db_state()
        finalizer = getattr(self, "_db_finalizer", None)
        if finalizer is not None:
            finalizer()
        else:
            self._close_all_connections(self._conns, self._conn_lock)
        self._closed = True

    def get_task(self, task_id: str) -> Optional[Dict[str, Any]]:
        """Load one task from SQLite, refresh cache, and run optional horizon hook."""
        task = self._load_task(task_id)
        if task is not None:
            self.tasks[task_id] = task
            if self.ports.on_enforce_merge_horizon is not None:
                task = self.ports.on_enforce_merge_horizon(task)
                self.tasks[task_id] = task
        else:
            self.tasks.pop(task_id, None)
        return task

    def _delete_task(self, task_id: str) -> None:
        """Atomically delete one task row, its inline report, and its FTS entry."""
        with self.db:
            _inline_reports.remove(self.db, task_id)
            self.db.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
            self._remove_task_fts(task_id)
        self.tasks.pop(task_id, None)

    def _load_all_tasks(self) -> Dict[str, dict]:
        cursor = self.db.execute("SELECT * FROM tasks")
        tasks: Dict[str, dict] = {}
        for row in cursor:
            task = self._row_to_task(row)
            tasks[task["id"]] = task
        return tasks

    def _load_task(self, task_id: str) -> Optional[dict]:
        cursor = self.db.execute("SELECT * FROM tasks WHERE id = ?", (task_id,))
        row = cursor.fetchone()
        return self._row_to_task(row) if row is not None else None

    def _save_settings(self) -> None:
        with self.db:
            for key, value in self.settings.items():
                if str(key).startswith("_"):
                    continue
                self.db.execute(
                    "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                    (key, json.dumps(value, default=str, ensure_ascii=False)),
                )

    def _load_settings(self) -> Dict[str, Any]:
        settings: Dict[str, Any] = {}
        try:
            cursor = self.db.execute("SELECT key, value FROM settings")
            for row in cursor:
                if str(row["key"]).startswith(
                    (self._ACK_CURSOR_PREFIX, self._WAKE_NAMED_PREFIX)
                ):
                    continue
                try:
                    settings[row["key"]] = json.loads(row["value"])
                except (json.JSONDecodeError, TypeError):
                    settings[row["key"]] = row["value"]
        except sqlite3.OperationalError:
            pass
        return settings

    def _migrate_json_to_sqlite(self) -> None:
        """Auto-migrate legacy JSON file into an empty SQLite DB (instance-scoped)."""
        try:
            count = self.db.execute("SELECT COUNT(*) FROM tasks").fetchone()[0]
            if count > 0:
                return
        except sqlite3.OperationalError:
            self._ensure_schema()

        assert self.db_path is not None
        own_json = self.db_path.with_suffix(".json")
        candidates = [own_json, own_json.with_suffix(".json.bak")]
        if self.board_file not in candidates:
            candidates += [
                Path(self.board_file),
                Path(self.board_file).with_suffix(".json.bak"),
            ]
        if self.db_path == TASK_BOARD_DB:
            candidates += [TASK_BOARD_FILE, _TASK_BOARD_FALLBACK]

        json_path = next((p for p in candidates if p.exists()), None)
        if not json_path:
            return

        try:
            data = json.loads(json_path.read_text(encoding="utf-8"))
            tasks = data.get("tasks", {})
            settings = data.get("settings", {})
            if not tasks:
                return
            for task in tasks.values():
                self._save_task(task)
            if settings:
                for key, value in settings.items():
                    if not str(key).startswith("_"):
                        self.settings[key] = value
                self._save_settings()
        except Exception as exc:
            logger.warning("[TaskBoard] JSON auto-migration failed: %s", exc)

    def get_token_usage(
        self,
        role: Optional[str] = None,
        since: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Query aggregated token usage from `token_usage`."""
        where_parts: List[str] = []
        params: List[Any] = []
        if role:
            where_parts.append("role = ?")
            params.append(role)
        if since:
            where_parts.append("ts >= ?")
            params.append(since)
        where_clause = (" WHERE " + " AND ".join(where_parts)) if where_parts else ""

        try:
            row = self.db.execute(
                f"SELECT COALESCE(SUM(input_tokens), 0), COALESCE(SUM(output_tokens), 0), "
                f"COALESCE(SUM(total_tokens), 0), COUNT(*) "
                f"FROM token_usage{where_clause}",
                params,
            ).fetchone()
            total_input, total_output, total_tokens, row_count = (
                row[0],
                row[1],
                row[2],
                row[3],
            )
            by_role: Dict[str, Dict[str, int]] = {}
            for r in self.db.execute(
                f"SELECT role, COALESCE(SUM(input_tokens), 0), "
                f"COALESCE(SUM(output_tokens), 0), COALESCE(SUM(total_tokens), 0) "
                f"FROM token_usage{where_clause} GROUP BY role",
                params,
            ).fetchall():
                by_role[r[0]] = {"input": r[1], "output": r[2], "total": r[3]}

            by_provider: Dict[str, Dict[str, int]] = {}
            for r in self.db.execute(
                f"SELECT provider, COALESCE(SUM(input_tokens), 0), "
                f"COALESCE(SUM(output_tokens), 0), COALESCE(SUM(total_tokens), 0) "
                f"FROM token_usage{where_clause} GROUP BY provider",
                params,
            ).fetchall():
                by_provider[r[0]] = {"input": r[1], "output": r[2], "total": r[3]}

            return {
                "total_input": total_input,
                "total_output": total_output,
                "total_tokens": total_tokens,
                "row_count": row_count,
                "by_role": by_role,
                "by_provider": by_provider,
            }
        except Exception as exc:
            logger.warning("[TaskBoard] get_token_usage failed: %s", exc)
            return {
                "total_input": 0,
                "total_output": 0,
                "total_tokens": 0,
                "row_count": 0,
                "by_role": {},
                "by_provider": {},
            }
