"""THALAMUS core: per-thread SQLite connections with leak-free cleanup.

Extracted from vetka_live_03/src/thalamus/core/board_connections.py (commit 33c4b6d0e).
Class 1 (core) — pure stdlib, zero external imports.

Each thread owns its own sqlite3.Connection so concurrent worker threads and
async thread-pool calls never share a connection handle without locking.
Finished threads' connections are reaped on new adoptions, and `close()` /
`weakref.finalize` checkpoints WAL and closes every open handle cleanly.
"""

from __future__ import annotations

import sqlite3
import threading
from typing import Any, List, Tuple

_DB_UNSET = object()  # sentinel: thread has no per-thread db override


def _close_quietly(conn: sqlite3.Connection) -> None:
    try:
        conn.execute("PRAGMA wal_checkpoint(PASSIVE)")
        conn.close()
    except Exception:
        pass


class ThreadedConnectionMixin:
    """Per-thread SQLite connections with a registry that `close()` can reach.

    Expects the host class to define `_connect() -> sqlite3.Connection`.
    """

    @staticmethod
    def _close_all_connections(
        conns: List[Tuple[threading.Thread, sqlite3.Connection]],
        lock: threading.Lock,
    ) -> None:
        """Finalizer body: holds the connection registry, never `self` (G108)."""
        with lock:
            items = list(conns)
            conns.clear()
        for _, conn in items:
            _close_quietly(conn)

    def _adopt_connection(self, conn: sqlite3.Connection) -> sqlite3.Connection:
        """Register this thread's connection and reap handles of dead threads."""
        self._ensure_db_state()
        current = threading.current_thread()
        with self._conn_lock:
            kept: List[Tuple[threading.Thread, sqlite3.Connection]] = []
            for owner, old in self._conns:
                if owner.is_alive():
                    kept.append((owner, old))
                else:
                    _close_quietly(old)
            kept.append((current, conn))
            self._conns[:] = kept
        self._tls.conn = conn
        return conn

    @property
    def db(self) -> Any:
        """This thread's SQLite connection to the board (None after `close()`)."""
        self._ensure_db_state()
        if self._closed:
            return None
        override = getattr(self._tls, "db_override", _DB_UNSET)
        if override is not _DB_UNSET:
            return override
        conn = getattr(self._tls, "conn", None)
        if conn is None:
            conn = self._adopt_connection(self._connect())
        return conn

    @db.setter
    def db(self, value: Any) -> None:
        # Per-thread override (lets tests substitute a connection or mock).
        self._ensure_db_state()
        self._tls.db_override = value

    def _ensure_db_state(self) -> None:
        """Lazily initialize slots for instances built via `__new__` in tests."""
        if "_tls" not in self.__dict__:
            self._tls = threading.local()
        if "_conn_lock" not in self.__dict__:
            self._conn_lock = threading.Lock()
        if "_conns" not in self.__dict__:
            self._conns = []
        if "_closed" not in self.__dict__:
            self._closed = False
