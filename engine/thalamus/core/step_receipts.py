"""THALAMUS core: step receipt gate.

Ported from vetka_live_03 main `src/thalamus/core/step_receipts.py` (0bc946f0d).
A step closes only on a verifiable tool receipt; the parent closes only when
every step that declares receipts has one. The tool wrote the file, the board
checks it; the agent does not write receipts by hand.

Declaration, in the task's completion_contract:
  receipt:<kind>          one line per required kind
  artifact:<path>         the default file for kinds without their own line
  artifact:<kind>=<path>  the file that kind's receipt hashes, one line per kind

One deliberate difference from the host (operator's word, 17.12): receipts and
the common kinds list belong to the board's DATA, like task_board.db. They are
found beside the board's own database file, never from where this code lives:
  <data dir>/step_receipt_kinds.json, <data dir>/step_receipts/<task>/<kind>.json
A registry template that starts with "data/" (the host's spelling, written from
its repo root) names the same place. Another project may add kinds in
<its repo>/data/step_receipt_kinds.json, read from its landed base branch.

Check operators:
  {"field": f, "present": true}          the field is set and not empty
  {"field": f, "equals": v}              the field equals v
  {"field": f, "sha_of_artifact": true}  the field equals sha256 of the artifact
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from .project_base import ProjectBaseResolver, landed_file

REGISTRY_NAME = "step_receipt_kinds.json"
PROJECT_REGISTRY_REL = f"data/{REGISTRY_NAME}"
CLOSED_STATUSES = frozenset({"done_main", "done_worktree", "done", "verified"})
RECEIPT_PREFIX = "receipt:"
ARTIFACT_PREFIX = "artifact:"
_KIND_NAME = re.compile(r"[A-Za-z0-9_]+")

Registry = Dict[str, Any]


def board_data_dir(board: Any) -> Path:
    """The folder of the board's own database: the one resolver for board data."""
    return Path(board.db_path).expanduser().resolve().parent


def _parse_registry(text: str) -> Registry:
    data = json.loads(text)
    if not isinstance(data, dict) or not isinstance(data.get("kinds"), dict):
        raise ValueError("no 'kinds' object")
    return data


def load_registry(path: Any) -> Registry:
    """Read a kinds list. A broken file raises; the door reports it."""
    return _parse_registry(Path(path).read_text(encoding="utf-8"))


def _contract_lines(task: Dict[str, Any], prefix: str) -> List[str]:
    lines = [str(item).strip() for item in task.get("completion_contract") or []]
    return [t[len(prefix):].strip() for t in lines if t.lower().startswith(prefix)]


def declared_kinds(task: Dict[str, Any]) -> List[str]:
    """Receipt kinds a task declares, in declaration order, without repeats."""
    return list(dict.fromkeys(k for k in _contract_lines(task, RECEIPT_PREFIX) if k))


def declared_artifacts(
    task: Dict[str, Any],
) -> Tuple[Optional[str], Dict[str, str], List[str]]:
    """(default artifact, {kind: artifact}, kinds with two lines).

    A line is per-kind when the text before the first '=' is a bare name;
    anything else, a folder named a=b included, is a plain path.
    """
    default: Optional[str] = None
    per_kind: Dict[str, str] = {}
    repeated: List[str] = []
    for body in _contract_lines(task, ARTIFACT_PREFIX):
        head, _, tail = body.partition("=")
        kind = head.strip()
        if _KIND_NAME.fullmatch(kind) and tail.strip():
            if kind in per_kind and kind not in repeated:
                repeated.append(kind)
            per_kind.setdefault(kind, tail.strip())
        elif default is None and body:
            default = body
    return default, per_kind, repeated


def receipt_path(task_id: str, kind: str, registry: Registry, data_dir: Path) -> Path:
    rel = str(registry["kinds"][kind]["receipt"]).format(task_id=task_id, kind=kind)
    return Path(data_dir) / rel.removeprefix("data/")


def _artifact_file(artifact: str, data_dir: Path) -> Path:
    """Absolute as is; relative to the folder that holds the board's data/."""
    data_dir = Path(data_dir)
    home = data_dir.parent if data_dir.name == "data" else data_dir
    return home / Path(artifact).expanduser()


def _where(registry: Registry) -> str:
    sources = registry.get("sources") or []
    return f" (lists read: {', '.join(sources)})" if sources else ""


def _check_failure(
    check: Dict[str, Any], receipt: Dict[str, Any], artifact: Optional[Path]
) -> Optional[str]:
    field = check.get("field")
    value = receipt.get(field)
    if check.get("present"):
        return f"field '{field}' is missing" if value in (None, "", [], {}) else None
    if "equals" in check:
        if value == check["equals"]:
            return None
        return f"field '{field}' is {value!r}, expected {check['equals']!r}"
    if check.get("sha_of_artifact"):
        if artifact is None or not artifact.is_file():
            return (
                f"field '{field}' cannot be checked: "
                f"the declared artifact is not on disk at {artifact}"
            )
        if value == hashlib.sha256(artifact.read_bytes()).hexdigest():
            return None
        return f"field '{field}' does not match the artifact sha256 of {artifact}"
    return f"check on field '{field}' uses no known operator"


def _kind_refusal(
    task_id: str, kind: str, registry: Registry, data_dir: Path, artifact: Optional[str]
) -> Optional[str]:
    entry = registry["kinds"].get(kind)
    if entry is None:
        return (
            f"receipt kind '{kind}' is not registered in {REGISTRY_NAME}"
            f"{_where(registry)}; register it there or drop the receipt: line"
        )
    path = receipt_path(task_id, kind, registry, data_dir)
    if not path.is_file():
        return (
            f"step {task_id} needs receipt '{kind}' (tool {entry.get('tool', 'its tool')}): "
            f"no file at {path}. {entry.get('how') or ''}"
        ).rstrip()
    try:
        receipt = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return f"receipt '{kind}' at {path} is not readable JSON: {exc}"
    if not isinstance(receipt, dict):
        return f"receipt '{kind}' at {path} is not a JSON object"
    if receipt.get("kind") != kind or receipt.get("task_id") != task_id:
        return (
            f"receipt '{kind}' at {path} belongs to "
            f"{receipt.get('task_id')}/{receipt.get('kind')}, not {task_id}/{kind}"
        )
    for check in entry.get("checks") or []:
        if check.get("sha_of_artifact") and artifact is None:
            return (
                f"step {task_id} declares no artifact for receipt '{kind}': add "
                f"artifact:{kind}=<path> or a plain artifact:<path> "
                "to its completion_contract"
            )
        failure = _check_failure(
            check, receipt, _artifact_file(artifact, data_dir) if artifact else None
        )
        if failure:
            return f"receipt '{kind}' refused: {failure}"
    return None


def receipt_refusal(
    task: Dict[str, Any], registry: Registry, data_dir: Path
) -> Optional[str]:
    """Why this task may not close yet, or None. Declaring no kinds means no gate."""
    kinds = declared_kinds(task)
    if not kinds:
        return None
    task_id = str(task.get("id") or "")
    default, per_kind, repeated = declared_artifacts(task)
    if repeated:
        return (
            f"step {task_id} declares artifact:{repeated[0]}=<path> twice: "
            "keep one line for the kind"
        )
    for kind in per_kind:
        if kind not in registry["kinds"]:
            return (
                f"artifact:{kind}=<path> names kind '{kind}', which is not registered "
                f"in {REGISTRY_NAME}{_where(registry)}; fix the name or register the kind"
            )
    for kind in kinds:
        failure = _kind_refusal(
            task_id, kind, registry, data_dir, per_kind.get(kind, default)
        )
        if failure:
            return failure
    return None


def task_registry(
    task: Dict[str, Any],
    data_dir: Path,
    project_base: Optional[ProjectBaseResolver] = None,
) -> Tuple[Optional[Registry], Optional[str]]:
    """(kinds list for the task's project, refusal): the common list plus the project's."""
    common_path = Path(data_dir) / REGISTRY_NAME
    try:
        common = load_registry(common_path)
    except (OSError, ValueError) as exc:
        return None, f"step receipts: registry unreadable ({common_path}): {exc}"
    common["sources"] = [str(common_path)]
    project_id = str(task.get("project_id") or "").strip()
    if not project_id or project_base is None:
        return common, None
    try:
        project = project_base(project_id)
    except Exception as exc:
        return None, (
            f"step receipts: cannot place project {project_id!r} "
            f"for task {task.get('id')}: {exc}"
        )
    if project is None:
        return common, None
    own_path = Path(project.repo_root) / PROJECT_REGISTRY_REL
    if own_path.resolve() == common_path.resolve():
        return common, None
    try:
        text = landed_file(project, PROJECT_REGISTRY_REL)
        own = _parse_registry(text)["kinds"] if text is not None else {}
    except (OSError, ValueError) as exc:
        return None, (
            f"step receipts: registry unreadable ({own_path}, "
            f"{project.base_branch} of {project.project_id}): {exc}"
        )
    clash = sorted(set(own) & set(common["kinds"]))
    if clash:
        return None, (
            f"step receipts: kind(s) {', '.join(clash)} are in both {common_path} and "
            f"{own_path}: a project kind may not take a common name; "
            "rename it in the project's file"
        )
    absent = "" if text is not None else f" (none landed on {project.base_branch})"
    return {
        **common,
        "kinds": {**common["kinds"], **own},
        "sources": [str(common_path), f"{own_path}{absent}"],
    }, None


def door_refusal(
    task: Dict[str, Any],
    children: List[Dict[str, Any]],
    data_dir: Path,
    project_base: Optional[ProjectBaseResolver] = None,
) -> Optional[str]:
    """The step's own receipts first, then the parent's wait for its steps.

    Reads nothing when neither the task nor a child declares receipts.
    Children that declare no kinds never block the parent.
    """

    def refusal(item: Dict[str, Any]) -> Optional[str]:
        registry, stop = task_registry(item, data_dir, project_base)
        return stop or receipt_refusal(item, registry or {}, data_dir)

    if declared_kinds(task):
        own = refusal(task)
        if own:
            return own
    parent_id = str(task.get("id") or "")
    for child in children:
        if not declared_kinds(child):
            continue
        status = str(child.get("status") or "")
        if status not in CLOSED_STATUSES:
            return (
                f"parent {parent_id} waits: step {child.get('id')} is still open "
                f"(status {status}); a step closes only on its receipt"
            )
        failure = refusal(child)
        if failure:
            return f"parent {parent_id} waits: {failure}"
    return None


def board_refusal(board: Any, task: Dict[str, Any]) -> Optional[str]:
    """The one call every close road makes before it changes anything."""
    # Read from SQLite, not the cache: another process may have closed a step.
    child_ids = board.db.execute(
        "SELECT id FROM tasks WHERE parent_task_id = ?", (str(task.get("id") or ""),)
    ).fetchall()
    children = [child for (cid,) in child_ids if (child := board._load_task(cid))]
    if not declared_kinds(task) and not any(declared_kinds(c) for c in children):
        return None
    resolver: Optional[Callable[..., Any]] = getattr(
        getattr(board, "ports", None), "project_base_resolver", None
    )
    return door_refusal(task, children, board_data_dir(board), resolver)
