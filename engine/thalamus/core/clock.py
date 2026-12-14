"""THALAMUS core: canonical UTC clock and merge-horizon timing helpers.

Extracted from vetka_live_03/src/thalamus/core/clock.py (commit 33c4b6d0e).
Class 1 (core) — pure stdlib, zero external imports.
"""

from __future__ import annotations

import os
from datetime import datetime, timezone
from typing import Any, Dict, Optional, Tuple


def _env_int(primary: str, legacy: str, default: int) -> int:
    raw = os.environ.get(primary)
    if raw is None or not raw.strip():
        raw = os.environ.get(legacy)
    if raw is None or not raw.strip():
        return default
    return int(raw)


# MARKER_ONE_STALE_MERGE_HORIZON: how long a task may sit in `merging` before
# the board treats it as dead. Declared once; derived dynamically when budgets
# are recorded on the task.
MERGE_STALE_MINUTES = _env_int(
    "THALAMUS_MERGE_STALE_MINUTES", "VETKA_MERGE_STALE_MINUTES", 30
)

# MARKER_G154.THREAD_HEARTBEAT: advisory silence threshold for a merge thread.
MERGE_THREAD_SILENCE_SEC = _env_int(
    "THALAMUS_MERGE_THREAD_SILENCE_SEC", "VETKA_MERGE_THREAD_SILENCE_SEC", 900
)

# Short horizon for merges that ran no test gate (e.g., docs-only merges).
MERGE_NO_GATE_HORIZON_MIN = _env_int(
    "THALAMUS_MERGE_NO_GATE_HORIZON_MIN", "VETKA_MERGE_NO_GATE_HORIZON_MIN", 5
)

# Station build + fetch + landing margin added around gate budgets (seconds).
_MERGE_STALE_MARGIN_S = 300

# MCP door wait cap (seconds) — kept strictly below typical 30s client timeouts.
MERGE_WAIT_DOOR_CAP_S = _env_int(
    "THALAMUS_MERGE_WAIT_DOOR_CAP_S", "VETKA_MERGE_WAIT_DOOR_CAP_S", 20
)


def _stale_horizon_minutes(
    task: Dict[str, Any], default_minutes: int = MERGE_STALE_MINUTES
) -> Tuple[int, str]:
    """Compute ONE stale-merge horizon (minutes, reason) for a task.

    Worst honest case = 2 * python gate (base + head) + js budget + margin.
    Reads `merge_budgets` from both `task['extra']` and top-level `task`
    because `_row_to_task` hoists extra keys to top level.
    """
    try:
        extra = task.get("extra") or {}
        budgets = (
            extra.get("merge_budgets") if isinstance(extra, dict) else None
        ) or {}
        if not budgets:
            budgets = task.get("merge_budgets") or {}
        gate = float(budgets.get("gate_budget_s") or 0)
        js = float(budgets.get("js_budget_s") or 0)
        no_gate = bool(budgets.get("no_gate"))
    except (TypeError, ValueError, AttributeError):
        gate, js, no_gate = 0.0, 0.0, False

    if no_gate and gate <= 0 and js <= 0:
        return (
            MERGE_NO_GATE_HORIZON_MIN,
            "no test gate ran (docs-only merge) — short horizon",
        )
    if gate <= 0 and js <= 0:
        return (int(default_minutes), "no recorded budgets — literal floor")

    total = 2 * gate + js + _MERGE_STALE_MARGIN_S
    minutes = max(int(default_minutes), int(-(-total // 60)))
    return (
        minutes,
        f"2x{int(gate)}s gate + {int(js)}s js + {_MERGE_STALE_MARGIN_S}s margin",
    )


def now_utc() -> datetime:
    """MARKER_G124.UTC_CLOCK: single canonical UTC clock for the board."""
    return datetime.now(timezone.utc)


def now_utc_iso() -> str:
    """ISO-8601 UTC timestamp string with explicit +00:00 offset."""
    return now_utc().isoformat()


def parse_ts(value: Any, naive_tz: Any = "utc") -> Optional[datetime]:
    """Parse a timestamp string into a timezone-aware datetime (or None).

    - Aware timestamps are preserved as-is.
    - Invalid/empty values return None (never raise).
    - Naive timestamps are assigned `naive_tz`:
        "utc"   — tasks/history/pins written in UTC (default)
        "local" — legacy local-time notifications
        tzinfo  — explicit timezone (for deterministic tests)
    """
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        dt = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except (ValueError, TypeError):
        return None
    if dt.tzinfo is None:
        if isinstance(naive_tz, str):
            if naive_tz == "local":
                dt = dt.replace(tzinfo=datetime.now().astimezone().tzinfo)
            else:
                dt = dt.replace(tzinfo=timezone.utc)
        else:
            dt = dt.replace(tzinfo=naive_tz)
    return dt
