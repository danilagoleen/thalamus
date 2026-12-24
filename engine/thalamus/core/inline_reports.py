"""THALAMUS core: one-off inline report storage (`task_reports` table).

Extracted from vetka_live_03/src/thalamus/core/inline_reports.py (commit 33c4b6d0e).
Class 1 (core) — stores one-off `result_class=report` bodies inside the board
SQLite DB atomically with task closure, with retention aging and dry-run purge.

Seam cleanup:
- Reads `result_class_of(task) == "report"` directly from `thalamus.core.contract`
  instead of pulling in `report_class.py` (which carries git subprocess helpers).
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from . import step_receipts as _step_receipts
from .contract import result_class_of

DEFAULT_RETENTION_DAYS = 14
RETENTION_SETTING = "report_retention_days"
SCHEMA = {
    "report_body": {
        "type": "string",
        "description": "Complete a one-off result_class=report task with this body, without a Git commit.",
    },
    "report_keep": {
        "type": "boolean",
        "description": "Keep the one-off report body through cleanup. Set on complete or update.",
    },
}
_ARGS = {"action", "role", "session_id", "include_inbox"}
_CLOSED = {"done", "done_main"}
_SUBMITTABLE = {"claimed", "running", "in_progress", "needs_fix"}


def _is_report(task: Optional[Dict[str, Any]]) -> bool:
    return result_class_of(task) == "report"


def ensure_schema(db: sqlite3.Connection) -> None:
    """Idempotently create the `task_reports` table."""
    if db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_reports'"
    ).fetchone():
        return
    with db:
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS task_reports (
                task_id TEXT PRIMARY KEY,
                body TEXT,
                keep INTEGER NOT NULL,
                body_bytes INTEGER NOT NULL,
                dropped_at TEXT,
                stub TEXT
            )
            """
        )


def write_submission(
    db: sqlite3.Connection,
    task_id: str,
    expected_status: str,
    body: str,
    keep: Optional[bool],
) -> bool:
    """Called inside the task save transaction. First write checks task state."""
    cursor = db.execute(
        """
        INSERT INTO task_reports (task_id, body, keep, body_bytes)
        SELECT id, ?, COALESCE(?, 0), ? FROM tasks
        WHERE id = ? AND status = ? AND json_extract(extra, '$.result_class') = 'report'
        ON CONFLICT(task_id) DO UPDATE SET
            body = excluded.body, keep = COALESCE(?, task_reports.keep),
            body_bytes = excluded.body_bytes, dropped_at = NULL, stub = NULL
        """,
        (body, keep, len(body.encode("utf-8")), task_id, expected_status, keep),
    )
    return cursor.rowcount == 1


def remove(db: sqlite3.Connection, task_id: str) -> None:
    db.execute("DELETE FROM task_reports WHERE task_id = ?", (task_id,))


def read(db: sqlite3.Connection, task_id: str) -> Optional[Dict[str, Any]]:
    row = db.execute(
        "SELECT body, keep, body_bytes, dropped_at, stub FROM task_reports WHERE task_id = ?",
        (task_id,),
    ).fetchone()
    if row is None:
        return None
    body, keep, size, dropped_at, stub = row
    result: Dict[str, Any] = {"body": body, "keep": bool(keep), "bytes": size}
    if dropped_at:
        result.update(dropped_at=dropped_at, stub=stub)
    return result


def is_inline(board: Any, task: Dict[str, Any]) -> bool:
    if not _is_report(task) or task.get("commit_hash"):
        return False
    db = board.db
    task_id = task["id"]
    return (
        db.execute(
            "SELECT 1 FROM task_reports WHERE task_id = ?", (task_id,)
        ).fetchone()
        is not None
    )


def _refuse(error: str) -> Dict[str, Any]:
    return {"success": False, "error": error}


def argument_problem(arguments: Dict[str, Any]) -> Optional[str]:
    action = arguments["action"]
    if "report_body" in arguments and action != "complete":
        return "report_body is only accepted by action=complete."
    if "report_keep" in arguments:
        if type(arguments["report_keep"]) is not bool:
            return "report_keep must be a boolean."
        if action != "update" and not (
            action == "complete" and "report_body" in arguments
        ):
            return "report_keep requires report_body on complete, or a separate update."
    return None


def complete(
    board: Any,
    task: Dict[str, Any],
    arguments: Dict[str, Any],
    debrief: Dict[str, Any],
) -> Dict[str, Any]:
    body = arguments["report_body"]
    if not isinstance(body, str) or not body.strip():
        return _refuse("report_body must contain text.")
    try:
        body.encode("utf-8")
    except UnicodeEncodeError:
        return _refuse("report_body must be valid UTF-8.")
    if not _is_report(task):
        return _refuse("report_body requires result_class=report.")
    if any(
        arguments.get(key)
        for key in (
            "commit_hash",
            "branch",
            "worktree_path",
            "closure_files",
            "heading_ids",
            "upd_note",
        )
    ):
        return _refuse(
            "report_body cannot complete a Git result. Submit that result through the regular complete door."
        )
    if task.get("commit_hash") or (task.get("extra") or {}).get("workplace"):
        return _refuse(
            "This task already has a Git result or issued workplace. Use its regular complete door."
        )
    task_id = task["id"]
    owner = str(task.get("assigned_to") or "")
    closer = str(debrief["closed_by"] or "").strip()
    if not owner or closer.casefold() != owner.casefold():
        return _refuse(
            f"Claim {task_id} before submitting its report_body, or have the owner {owner} submit it."
        )
    if task.get("status") not in _SUBMITTABLE:
        return _refuse(
            f"Cannot submit report_body while {task_id} is {task.get('status')}."
        )
    stop = _step_receipts.board_refusal(board, task)
    if stop:
        return {"success": False, "task_id": task_id, "closed": False, "error": stop}
    keep = arguments.get("report_keep")
    now = datetime.now(timezone.utc).isoformat()
    ok = board.update_task(
        task_id,
        status="done_main",
        completed_at=now,
        closed_at=now,
        closed_by=closer,
        _inline_report=(task["status"], body, keep),
        _lifecycle_override=True,
        _history_event="submitted_inline_report",
        _history_source="task_board_complete",
        _history_agent_name=closer,
    )
    if not ok:
        return _refuse(
            f"Report submission refused for {task_id}. Read the task state and retry."
        )
    result: Dict[str, Any] = {
        "success": True,
        "task_id": task_id,
        "status": "done_main",
        "closed": True,
        "result_class": "report",
        "commit_created": False,
    }
    answers = tuple(
        debrief[k]
        for k in ("q1_bugs", "q2_worked", "q3_idea", "q4_handoff", "q5_hot_files")
    )
    if any(answers):
        board._persist_debrief_or_shout(
            task_id=task_id,
            answers=answers,
            role=closer,
            domain=task.get("domain") or "general",
            session_id=debrief["debrief_session_id"] or task_id,
            result=result,
            context="complete_inline_report",
        )
    return result


def set_keep(board: Any, arguments: Dict[str, Any]) -> Dict[str, Any]:
    stray = set(arguments) - _ARGS - {"task_id", "report_keep"}
    if stray:
        return _refuse(
            "Update report_keep separately from " + ", ".join(sorted(stray)) + "."
        )
    task_id = arguments.get("task_id")
    keep = arguments["report_keep"]
    with board.db:
        cursor = board.db.execute(
            "UPDATE task_reports SET keep = ? WHERE task_id = ? AND body IS NOT NULL",
            (keep, task_id),
        )
    if not cursor.rowcount:
        return _refuse(f"Task {task_id} has no retained report body.")
    return {"success": True, "task_id": task_id, "report_keep": keep}


def _plan(
    db: sqlite3.Connection,
    now: datetime,
    days: int,
    project_id: Optional[str],
    dry_run: bool,
) -> Dict[str, Any]:
    answer: Dict[str, Any] = dict(
        success=True,
        dry_run=dry_run,
        days=days,
        project_id=project_id,
        count=0,
        bytes=0,
        dropped_count=0,
        dropped_bytes=0,
        skipped_keep=0,
        skipped_open=0,
        skipped_young=0,
        skipped_purged=0,
    )
    rows = db.execute(
        """
        SELECT r.task_id, r.keep, r.body_bytes, r.dropped_at, t.title, t.status, t.closed_at,
               json_extract(t.extra, '$.acceptance.state')
        FROM task_reports r JOIN tasks t ON r.task_id = t.id
        WHERE (? IS NULL OR t.project_id = ?)
        """,
        (project_id, project_id),
    )
    dropped_at = now.isoformat()
    writes = []
    for task_id, keep, size, dropped, title, status, closed_at, state in rows:
        if dropped:
            answer["skipped_purged"] += 1
        elif keep:
            answer["skipped_keep"] += 1
        elif status not in _CLOSED or not closed_at or state in ("awaiting", "rejected"):
            answer["skipped_open"] += 1
        else:
            try:
                closed = datetime.fromisoformat(closed_at)
            except ValueError:
                answer["skipped_open"] += 1
                continue
            if closed.tzinfo is None:
                closed = closed.replace(tzinfo=timezone.utc)
            if (now - closed).total_seconds() < days * 86400:
                answer["skipped_young"] += 1
                continue
            answer["count"] += 1
            answer["bytes"] += size
            if not dry_run:
                flat_title = " ".join(title.split())
                stub = f"{flat_title} ({size} bytes, dropped {dropped_at[:10]})"
                writes.append((dropped_at, stub, task_id))
    if writes:
        db.executemany(
            "UPDATE task_reports SET body = NULL, dropped_at = ?, stub = ? WHERE task_id = ?",
            writes,
        )
        answer.update(dropped_count=answer["count"], dropped_bytes=answer["bytes"])
    return answer


def purge(
    board: Any, *, days: int, dry_run: bool = True, project_id: Optional[str] = None
) -> Dict[str, Any]:
    if type(days) is not int or days < 0:
        return _refuse("days must be a non-negative integer.")
    if type(dry_run) is not bool:
        return _refuse("dry_run must be a boolean.")
    if project_id is not None and (
        not isinstance(project_id, str) or not project_id.strip()
    ):
        return _refuse("project_id must be a non-empty project ID.")
    db = board.db
    now = datetime.now(timezone.utc)
    if dry_run:
        return _plan(db, now, days, project_id, dry_run=True)
    with db:
        db.execute("BEGIN IMMEDIATE")
        return _plan(db, now, days, project_id, dry_run=False)


def purge_door(board: Any, arguments: Dict[str, Any]) -> Dict[str, Any]:
    stray = set(arguments) - _ARGS - {"days", "dry_run", "project_id"}
    if stray:
        return _refuse(
            "Unsupported purge_reports arguments: " + ", ".join(sorted(stray))
        )
    if "project_id" in arguments and arguments["project_id"] is None:
        return _refuse("project_id must be a non-empty project ID.")
    return purge(
        board,
        days=arguments.get("days", 0),
        dry_run=arguments.get("dry_run", True),
        project_id=arguments.get("project_id"),
    )


def collect_expired(board: Any) -> Dict[str, Any]:
    days = board.settings.get(RETENTION_SETTING, DEFAULT_RETENTION_DAYS)
    try:
        preview = purge(board, days=days)
        if preview.get("count"):
            return purge(board, days=days, dry_run=False)
        return preview
    except sqlite3.Error as exc:
        return _refuse(f"Could not clean up expired report bodies: {exc}")
