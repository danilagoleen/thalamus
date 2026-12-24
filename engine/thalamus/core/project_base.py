"""THALAMUS core: a task's project repository and what has landed on its base branch.

Ported from vetka_live_03 main (`foreign_landing.unlanded_on_base` 39783073b,
`step_receipts._landed_file` 0bc946f0d). The host's project table is a Class 3
setting and stays outside: `EnginePorts.project_base_resolver(project_id)`
returns a `ProjectBase`, or None when the project lives in the board's own repo.
"""

from __future__ import annotations

import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, Optional


@dataclass(frozen=True)
class ProjectBase:
    project_id: str
    repo_root: Path
    base_branch: str = "main"
    merge_mode: str = "local"  # "local": the board lands it; "pr": a pull request does


ProjectBaseResolver = Callable[[str], Optional[ProjectBase]]


def git_text(repo: Any, *args: str) -> Optional[str]:
    """stdout of a git command, or None when it failed."""
    try:
        done = subprocess.run(
            ["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=20
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout if done.returncode == 0 else None


def landed_file(project: ProjectBase, rel: str) -> Optional[str]:
    """`rel` as the base branch holds it, or None when the base has none.

    Only a folder that is not a git repo at all is read as plain files: an
    uncommitted file, or a file in an agent branch, does not count as landed.
    """
    root = Path(project.repo_root)
    if git_text(root, "rev-parse", "--git-dir") is None:
        path = root / rel
        return path.read_text(encoding="utf-8") if path.is_file() else None
    for ref in (
        f"refs/heads/{project.base_branch}",
        f"refs/remotes/origin/{project.base_branch}",
    ):
        if git_text(root, "rev-parse", "--verify", "-q", ref) is not None:
            return git_text(root, "show", f"{ref}:{rel}")
    return None


def unlanded_on_base(
    task: Dict[str, Any],
    commit_hash: Optional[str],
    worktree_path: Optional[str],
    resolver: Optional[ProjectBaseResolver],
) -> Optional[Dict[str, str]]:
    """Why `complete` with branch=main may not answer done_main, or None.

    None: the board's own project, or the commit is on the project's base
    (origin/<base>; the local base when the repo has no remote). Otherwise
    `{branch, note}`. A git command that did not answer also means "not landed":
    unverified is not landed.
    """
    project_id = str(task.get("project_id") or "").strip()
    if resolver is None or not project_id:
        return None
    if str(task.get("result_class") or "") in ("none", "out_of_tree"):
        return None
    task_id = task.get("id", "")
    try:
        project = resolver(project_id)
    except Exception as exc:
        return {
            "branch": "",
            "note": f"cannot place project {project_id!r} of {task_id}: {exc}; "
            "the landing is unverified: done_worktree, not done_main.",
        }
    if project is None:
        return None
    root, base = project.repo_root, project.base_branch
    ref = f"refs/remotes/origin/{base}"
    if git_text(root, "rev-parse", "--verify", ref) is None:
        remotes = git_text(root, "remote")
        ref = f"refs/heads/{base}" if remotes is not None and not remotes.strip() else ""
    if (
        commit_hash
        and ref
        and git_text(root, "merge-base", "--is-ancestor", commit_hash, ref) is not None
    ):
        return None
    branch = ""
    if worktree_path:
        branch = (git_text(worktree_path, "rev-parse", "--abbrev-ref", "HEAD") or "").strip()
    if branch in ("HEAD", "main", base):
        branch = ""
    step = (
        "land it by the PR flow, then close it with the landed hash"
        if project.merge_mode == "pr"
        else f"next step: action=merge_request task_id={task_id}"
    )
    return {
        "branch": branch,
        "note": (
            f"commit {str(commit_hash or '-')[:12]} is not on the base {base!r} of "
            f"{project.project_id}: done_worktree, not done_main; {step}."
        ),
    }
