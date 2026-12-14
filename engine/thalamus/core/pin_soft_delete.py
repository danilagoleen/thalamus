"""THALAMUS core: soft-delete, archival, restore, and GC for `task_pins`.

Extracted from vetka_live_03/src/thalamus/core/pin_soft_delete.py (commit 790dcb183).
Class 1 (core) — pure stdlib + SQLite, zero external imports.
"""

from __future__ import annotations

import sqlite3
from typing import Any, Dict, List, Tuple

COLUMN = "unpinned_at"
ACTIVE = "unpinned_at IS NULL"

VERSIONS_TABLE = "task_pin_versions"
_VERSIONS_DDL = (
    f"CREATE TABLE IF NOT EXISTS {VERSIONS_TABLE} ("
    "pin_id TEXT, role_id TEXT, task_id TEXT, pinned_at TEXT, superseded_at TEXT, "
    "context_summary TEXT, files_modified TEXT, next_steps TEXT, unpinned_at TEXT)"
)


def ensure_unpinned_at(db: Any) -> None:
    """Idempotently add `unpinned_at` column to `task_pins`."""
    try:
        cols = [r[1] for r in db.execute("PRAGMA table_info(task_pins)").fetchall()]
    except Exception:
        return
    if COLUMN in cols:
        return
    try:
        db.execute(f"ALTER TABLE task_pins ADD COLUMN {COLUMN} TEXT")
        db.commit()
    except sqlite3.OperationalError as exc:
        if "duplicate" not in str(exc).lower():
            raise


def soft_unpin(
    db: Any, role_id: str, task_id: str = "", now_iso: str = ""
) -> Tuple[int, List[Dict[str, Any]]]:
    """Soft-delete active pin(s) by stamping `unpinned_at` instead of DELETE."""
    ensure_unpinned_at(db)
    if task_id:
        sel = (
            "SELECT pin_id, task_id, pinned_at FROM task_pins "
            f"WHERE role_id = ? AND task_id = ? AND {ACTIVE}"
        )
        upd = (
            f"UPDATE task_pins SET {COLUMN} = ? WHERE role_id = ? "
            f"AND task_id = ? AND {ACTIVE}"
        )
        args: Tuple[Any, ...] = (role_id, task_id)
        uargs: Tuple[Any, ...] = (now_iso, role_id, task_id)
    else:
        sel = (
            "SELECT pin_id, task_id, pinned_at FROM task_pins "
            f"WHERE role_id = ? AND {ACTIVE}"
        )
        upd = f"UPDATE task_pins SET {COLUMN} = ? WHERE role_id = ? AND {ACTIVE}"
        args = (role_id,)
        uargs = (now_iso, role_id)
    rows = db.execute(sel, args).fetchall()
    cur = db.execute(upd, uargs)
    marked = [
        {
            "pin_id": r[0],
            "task_id": r[1],
            "pinned_at": r[2],
            "unpinned_at": now_iso,
        }
        for r in rows
    ]
    return cur.rowcount, marked


def restore(db: Any, role_id: str, task_id: str) -> int:
    """Clear `unpinned_at` so a soft-deleted pin becomes active again."""
    ensure_unpinned_at(db)
    cur = db.execute(
        f"UPDATE task_pins SET {COLUMN} = NULL WHERE role_id = ? "
        f"AND task_id = ? AND {COLUMN} IS NOT NULL",
        (role_id, task_id),
    )
    return cur.rowcount


def _ensure_versions_unpinned_at(db: Any) -> None:
    db.execute(_VERSIONS_DDL)
    cols = [r[1] for r in db.execute(f"PRAGMA table_info({VERSIONS_TABLE})").fetchall()]
    if COLUMN in cols:
        return
    try:
        db.execute(f"ALTER TABLE {VERSIONS_TABLE} ADD COLUMN {COLUMN} TEXT")
    except sqlite3.OperationalError as exc:
        if "duplicate" not in str(exc).lower():
            raise


def archive_unpinned(db: Any, role_id: str, task_id: str, now_iso: str) -> int:
    """Copy a soft-unpinned row into `task_pin_versions` before re-pinning."""
    ensure_unpinned_at(db)
    _ensure_versions_unpinned_at(db)
    rows = db.execute(
        "SELECT pin_id, pinned_at, unpinned_at, context_summary, files_modified, next_steps "
        f"FROM task_pins WHERE role_id = ? AND task_id = ? AND {COLUMN} IS NOT NULL",
        (role_id, task_id),
    ).fetchall()
    written = 0
    for r in rows:
        exists = db.execute(
            f"SELECT 1 FROM {VERSIONS_TABLE} WHERE pin_id = ? AND {COLUMN} = ?",
            (r[0], r[2]),
        ).fetchone()
        if exists:
            continue
        db.execute(
            f"INSERT INTO {VERSIONS_TABLE} "
            f"(pin_id, role_id, task_id, pinned_at, superseded_at, "
            f"context_summary, files_modified, next_steps, {COLUMN}) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (r[0], role_id, task_id, r[1], now_iso, r[3], r[4], r[5], r[2]),
        )
        written += 1
    return written


def gc(db: Any, cutoff_iso: str) -> int:
    """Hard-delete soft-unpinned pins strictly older than `cutoff_iso`."""
    ensure_unpinned_at(db)
    cur = db.execute(
        f"DELETE FROM task_pins WHERE {COLUMN} IS NOT NULL AND {COLUMN} < ?",
        (cutoff_iso,),
    )
    return cur.rowcount
