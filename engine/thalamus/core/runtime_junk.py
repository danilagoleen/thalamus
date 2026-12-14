"""THALAMUS module: runtime litter filter shared by staging and report doors.

Extracted from vetka_live_03/src/thalamus/core/runtime_junk.py (commit 33c4b6d0e).
Class 2 (THALAMUS module) — pluggable hygiene mechanism for code-agent
workplaces and report-class validation.
"""

from __future__ import annotations

from pathlib import Path
from typing import AbstractSet, Any, Iterable, List, Optional, Tuple

RUNTIME_JUNK_BASENAMES = frozenset({
    "chat_history.json",
    ".agent_lock",
    ".thalamus_role_state.json",
    ".vetka_role_state.json",
    "CLAUDE.md",
    "AGENTS.md",
})


def is_runtime_junk(
    path: object,
    *,
    extra_basenames: Optional[AbstractSet[str]] = None,
) -> bool:
    """True when `path` matches a known runtime-litter basename."""
    try:
        name = Path(str(path)).name
        if name in RUNTIME_JUNK_BASENAMES:
            return True
        if extra_basenames and name in extra_basenames:
            return True
        return False
    except Exception:
        return False


def split_junk(
    files: object,
    *,
    extra_basenames: Optional[AbstractSet[str]] = None,
) -> Tuple[List[str], List[str]]:
    """Order-preserving split into `(kept, junk)`."""
    kept: List[str] = []
    junk: List[str] = []
    try:
        items: Iterable[Any] = list(files or [])  # type: ignore[name-defined]
    except TypeError:
        return [], []
    for item in items:
        (junk if is_runtime_junk(item, extra_basenames=extra_basenames) else kept).append(item)
    return kept, junk


def hygiene_verdict(
    scope_source: str,
    closure_files: object,
    all_changed: object,
    *,
    extra_basenames: Optional[AbstractSet[str]] = None,
) -> Optional[dict]:
    """Judge a staging set when nothing committable survived the junk filter."""
    closure = [str(f) for f in (closure_files or [])]
    dirty = [str(f) for f in (all_changed or [])]
    if closure or not dirty:
        return None
    junk = [f for f in dirty if is_runtime_junk(f, extra_basenames=extra_basenames)]
    if not junk:
        return None
    if scope_source == "all_dirty" and len(junk) == len(dirty):
        return {
            "attempted": False,
            "success": True,
            "hash": None,
            "message": None,
            "note": (
                "nothing to commit: the task names no scope and every dirty file "
                f"is runtime litter ({', '.join(sorted(set(junk)))}) — "
                "closed without a commit"
            ),
            "scope_source": scope_source,
            "filtered_runtime_files": sorted(set(junk)),
        }
    return {
        "attempted": False,
        "success": False,
        "error": (
            "No task-relevant files to commit. All dirty files are runtime "
            f"artifacts: {junk}. If you already committed your work manually, "
            "pass commit_hash=<hash> to action=complete."
        ),
        "dirty_files": dirty,
        "filtered_runtime_files": junk,
    }
