"""THALAMUS core: standalone board data paths and board-addressed trigger files.

Extracted from vetka_live_03/src/thalamus/core/paths.py (commit 33c4b6d0e).
Class 1 (core) — zero dependency on `src.config.task_board_paths` or any host repo.

Seam created for back-port:
- `THALAMUS_DATA_DIR`, `THALAMUS_DB_PATH`, `THALAMUS_TRIGGER_PATHS` (with
  `VETKA_TRIGGER_PATHS` env compatibility) and injectable `production_db`
  parameter on `_trigger_paths_for` / `_fire_done_main_triggers`.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import List, Optional, Tuple

from .notify_address import default_data_dir, is_production_board, production_board_db

logger = logging.getLogger("THALAMUS_TASK_BOARD")

DEFAULT_TRIGGER_FILENAMES: Tuple[str, ...] = (
    "log_miner.trigger",
    "archivist.trigger",
    "context_monitor.trigger",
)


def default_board_db() -> Path:
    """Resolve the default SQLite board path for standalone usage."""
    return production_board_db()


def default_board_json() -> Path:
    """Resolve the default legacy JSON board path beside the SQLite DB."""
    return default_board_db().with_suffix(".json")


def _tmp_root() -> Path:
    return Path(os.environ.get("TMPDIR", "/tmp"))


DATA_ROOT: Path = default_data_dir()
PROJECT_ROOT: Path = Path(os.environ.get("THALAMUS_PROJECT_ROOT", str(DATA_ROOT))).expanduser()
TASK_BOARD_DB: Path = default_board_db()
TASK_BOARD_FILE: Path = default_board_json()
_TASK_BOARD_FALLBACK: Path = _tmp_root() / "thalamus_task_board.json"
_TASK_BOARD_DB_FALLBACK: Path = _tmp_root() / "thalamus_task_board.db"


def _trigger_paths_from_env() -> List[Path]:
    env_val = (
        os.environ.get("THALAMUS_TRIGGER_PATHS", "").strip()
        or os.environ.get("VETKA_TRIGGER_PATHS", "").strip()
    )
    if not env_val:
        return []
    return [Path(p.strip()).expanduser() for p in env_val.split(",") if p.strip()]


def _get_trigger_paths(
    *, trigger_names: Tuple[str, ...] = DEFAULT_TRIGGER_FILENAMES
) -> List[Path]:
    """Resolve trigger file paths from env or the default data directory."""
    env_paths = _trigger_paths_from_env()
    if env_paths:
        return env_paths
    base = default_board_db().parent
    return [base / name for name in trigger_names]


def _trigger_paths_for(
    board_db: object,
    *,
    production_db: Optional[Path] = None,
    trigger_names: Tuple[str, ...] = DEFAULT_TRIGGER_FILENAMES,
) -> List[Path]:
    """MARKER_G227: trigger paths addressed strictly by the board that fired."""
    env_paths = _trigger_paths_from_env()
    if env_paths:
        return env_paths
    if board_db is None:
        logger.warning(
            "[TaskBoard] TRIGGER: board address unknown — refusing to fire "
            "production triggers"
        )
        return []
    try:
        if is_production_board(board_db, production_db=production_db):
            target = (
                Path(production_db)
                if production_db is not None
                else production_board_db()
            )
            return [target.parent / name for name in trigger_names]
    except Exception as exc:
        logger.warning("[TaskBoard] TRIGGER: address check failed (%s) — refusing", exc)
        return []
    return [Path(str(board_db)).parent / name for name in trigger_names]


def _fire_done_main_triggers(
    task_id: str,
    board_db: object = None,
    *,
    production_db: Optional[Path] = None,
    trigger_names: Tuple[str, ...] = DEFAULT_TRIGGER_FILENAMES,
) -> List[Path]:
    """Create trigger files for event-driven consumers on done_main.

    Never raises or blocks status transitions. Returns the list of paths written.
    """
    written: List[Path] = []
    for path in _trigger_paths_for(
        board_db, production_db=production_db, trigger_names=trigger_names
    ):
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(task_id, encoding="utf-8")
            written.append(path)
            logger.info("[TaskBoard] TRIGGER: done_main hook -> %s (task=%s)", path, task_id)
        except Exception as exc:
            logger.warning("[TaskBoard] TRIGGER: failed to create %s: %s", path, exc)
    return written
