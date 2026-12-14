"""THALAMUS module: resolve which git checkout a code-agent task targets.

Extracted from vetka_live_03/src/thalamus/core/task_repo.py (commit 33c4b6d0e).
Class 2 (THALAMUS module) — workplace / git checkout resolution mechanism for
code agents.

Seams created for back-port:
- `set_project_repo_resolver(fn)` / per-call `resolver` parameter replaces the
  hardcoded `src.orchestration.project_repos.project_repo` import.
- `set_main_root_resolver(fn)` / per-call `root` parameter replaces reading
  `src.orchestration.task_board.PROJECT_ROOT`.
"""

from __future__ import annotations

import logging
import subprocess
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Tuple

from .paths import PROJECT_ROOT
from .ports import ProjectRepoResolver

logger = logging.getLogger(__name__)

# Labels that never had a checkout (tests and legacy rows).
LEGACY_CHECKOUT_LABELS = frozenset({"TEST"})

_PROJECT_REPO_RESOLVER: Optional[ProjectRepoResolver] = None
_MAIN_ROOT_RESOLVER: Optional[Callable[[], Path]] = None


def set_project_repo_resolver(resolver: Optional[ProjectRepoResolver]) -> None:
    """Register (or clear) the module-level `project_id -> Path` checkout resolver."""
    global _PROJECT_REPO_RESOLVER
    _PROJECT_REPO_RESOLVER = resolver


def set_main_root_resolver(resolver: Optional[Callable[[], Path]]) -> None:
    """Register (or clear) the default main repository root resolver."""
    global _MAIN_ROOT_RESOLVER
    _MAIN_ROOT_RESOLVER = resolver


def main_root(*, root: Optional[Path] = None) -> Path:
    """Return the main checkout root."""
    if root is not None:
        return Path(root)
    if _MAIN_ROOT_RESOLVER is not None:
        return Path(_MAIN_ROOT_RESOLVER())
    return Path(PROJECT_ROOT)


def task_repo(
    task: Optional[Dict[str, Any]],
    *,
    resolver: Optional[ProjectRepoResolver] = None,
    root: Optional[Path] = None,
) -> Path:
    """Return the checkout root for `task` (fail-loud on unknown project_id)."""
    project_id = str((task or {}).get("project_id") or "").strip()
    if not project_id:
        return main_root(root=root)
    active_resolver = resolver or _PROJECT_REPO_RESOLVER
    if active_resolver is None:
        raise KeyError(
            f"No project_repo_resolver configured to resolve project {project_id!r}."
        )
    return Path(active_resolver(project_id))


def is_main_repo(repo: Path, *, root: Optional[Path] = None) -> bool:
    return Path(repo).resolve() == main_root(root=root).resolve()


def task_repo_or_main(
    task: Optional[Dict[str, Any]],
    *,
    resolver: Optional[ProjectRepoResolver] = None,
    root: Optional[Path] = None,
) -> Path:
    """Tolerant variant for legacy callers; warns instead of failing silently."""
    try:
        return task_repo(task, resolver=resolver, root=root)
    except Exception as exc:
        logger.warning("[TaskRepo] %s — falling back to main_root", exc)
        return main_root(root=root)


def resolved_task(
    task: Optional[Dict[str, Any]],
    *,
    resolver: Optional[ProjectRepoResolver] = None,
    root: Optional[Path] = None,
) -> Optional[Dict[str, Any]]:
    """Return `task` when its project has a checkout, else None."""
    try:
        task_repo(task, resolver=resolver, root=root)
        return task
    except Exception:
        return None


def resolve_branch_head(
    task: Dict[str, Any],
    *,
    resolver: Optional[ProjectRepoResolver] = None,
    root: Optional[Path] = None,
) -> Tuple[Optional[str], Optional[str]]:
    """Return `(head_hash, error)` for the task's branch in its own repo."""
    task = task or {}
    branch = str(task.get("branch_name") or "").strip()
    if not branch:
        return None, None
    try:
        repo = task_repo(task, resolver=resolver, root=root)
    except Exception as exc:
        return None, (
            "MARKER_TB1792462802.COMMIT_PINNING: verify pass refused — "
            f"cannot resolve the repo of project {task.get('project_id')!r}: "
            f"{exc}. Configure a project_repo_resolver or leave project_id "
            "empty when the task belongs to the main repo."
        )
    try:
        proc = subprocess.run(
            ["git", "rev-parse", branch],
            capture_output=True,
            text=True,
            cwd=str(repo),
            timeout=10,
        )
    except Exception as exc:
        return None, (
            "MARKER_TB1792462802.COMMIT_PINNING: verify pass refused — "
            f"git rev-parse {branch} in {repo} failed: {exc}"
        )
    if proc.returncode == 0:
        return proc.stdout.strip(), None
    detail = (
        f"git rev-parse {branch} in {repo}: rc={proc.returncode} "
        f"{(proc.stderr or '').strip()[:200]}"
    )
    if is_main_repo(repo, root=root):
        logger.warning(
            "[CommitPinning] %s — verified_commit_hash not recorded", detail
        )
        return None, None
    return None, (
        "MARKER_TB1792462802.COMMIT_PINNING: verify pass refused — cannot pin "
        f"{branch} for project {task.get('project_id')!r}: {detail}. Pinning "
        "must not switch off silently for a foreign repo; fix branch_name or "
        "the project checkout mapping."
    )


def verify_root(
    task: Optional[Dict[str, Any]],
    is_report: bool,
    *,
    resolver: Optional[ProjectRepoResolver] = None,
    root: Optional[Path] = None,
) -> Path:
    """Checkout root read by PASS verification (fail-loud on unknown projects)."""
    project_id = str((task or {}).get("project_id") or "").strip()
    if not is_report and project_id in LEGACY_CHECKOUT_LABELS:
        return main_root(root=root)
    return task_repo(task, resolver=resolver, root=root)
