"""THALAMUS core: board-addressed side-write guard (MARKER_G227).

Extracted from vetka_live_03/src/thalamus/core/notify_address.py (commit 33c4b6d0e).
Class 1 (core) — prevents temporary or test boards from firing production
signals, trigger files, or live daemon event-bus publishes.

Seam created for back-port:
- `set_production_db_resolver(fn)` / optional `production_db` argument replaces
  the hardcoded `src.config.task_board_paths_shim` import.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Callable, Optional, Tuple

_PRODUCTION_BOARD_DB: Optional[Path] = None
_PRODUCTION_DB_RESOLVER: Optional[Callable[[], Path]] = None


def set_production_db_resolver(resolver: Optional[Callable[[], Path]]) -> None:
    """Install (or clear) the resolver for the canonical production board DB."""
    global _PRODUCTION_DB_RESOLVER
    _PRODUCTION_DB_RESOLVER = resolver


def default_data_dir() -> Path:
    """Standalone default data directory (`$THALAMUS_DATA_DIR` or `~/.thalamus`)."""
    env_dir = os.environ.get("THALAMUS_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir).expanduser()
    return Path.home() / ".thalamus"


def production_board_db() -> Path:
    """Return the canonical production board DB path."""
    if _PRODUCTION_BOARD_DB is not None:
        return Path(_PRODUCTION_BOARD_DB)
    if _PRODUCTION_DB_RESOLVER is not None:
        return Path(_PRODUCTION_DB_RESOLVER())
    env_db = os.environ.get("THALAMUS_DB_PATH", "").strip()
    if env_db:
        return Path(env_db).expanduser()
    return default_data_dir() / "task_board.db"


def _same_file(a: object, b: object) -> bool:
    try:
        return Path(str(a)).expanduser().resolve() == Path(str(b)).expanduser().resolve()
    except Exception:
        return False


def is_production_board(
    board_db: object,
    *,
    production_db: Optional[Path] = None,
) -> bool:
    """True iff `board_db` points to the canonical production board file."""
    if board_db is None:
        return False
    try:
        target = Path(production_db) if production_db is not None else production_board_db()
        return _same_file(board_db, target)
    except Exception:
        return False


def resolve_signals_home(
    board_db: object,
    *,
    production_db: Optional[Path] = None,
) -> Tuple[Optional[Path], str]:
    """Return `(signals_root | None, reason)` scoped by board address.

    Production board -> `Path.home()`.
    Non-production board -> `Path(board_db).parent` (isolated, observable in tests).
    Unknown (`None`) -> `(None, reason)` (fail-closed; never touch production).
    """
    target = Path(production_db) if production_db is not None else production_board_db()
    if board_db is None:
        return None, (
            "board address unknown (board_db not passed); signals are only "
            f"delivered from the production board {target}"
        )
    if is_production_board(board_db, production_db=target):
        return Path.home(), "production board"
    parent = Path(str(board_db)).parent
    return parent, f"board {board_db} is not the production board"


def should_emit_bus(
    board_db: object,
    *,
    production_db: Optional[Path] = None,
) -> Tuple[bool, str]:
    """Return `(allow_emit, reason)` for live daemon bus publication."""
    target = Path(production_db) if production_db is not None else production_board_db()
    if is_production_board(board_db, production_db=target):
        return True, "production board"
    return False, (
        f"board {board_db} is not the production board "
        f"{target} — event NOT emitted to the live daemon"
    )
