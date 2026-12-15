"""THALAMUS module (Class 2): Workplaces & Pluggable Verification Gate mechanism.

Provides isolated workplace tracking (`workplaces` SQLite table with
single-holder exclusivity per path/branch), missing-workplace detection,
and a pluggable verification gate runner for code-agent workflows — with
zero hardcoded repository paths or local branch naming conventions.
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from ..core.ports import EnginePorts

GateValidator = Callable[[Dict[str, Any]], Tuple[bool, str]]
"""Validator callable `(task_dict) -> (passed, detail_message)`."""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass(frozen=True)
class GateVerdict:
    """Structured outcome of a pluggable verification gate."""

    passed: bool
    reason: str
    checks: List[Dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "passed": self.passed,
            "reason": self.reason,
            "checks": list(self.checks),
        }


def ensure_workplaces_schema(db: sqlite3.Connection) -> None:
    """Create Class 2 `workplaces` table idempotently."""
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS workplaces (
            task_id TEXT PRIMARY KEY,
            role TEXT NOT NULL,
            worktree_path TEXT NOT NULL,
            branch TEXT NOT NULL DEFAULT '',
            repo_root TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'open',
            issued_at TEXT NOT NULL,
            settled_at TEXT DEFAULT NULL,
            settle_reason TEXT DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_workplaces_status ON workplaces(status);
        """
    )
    db.commit()


class WorkplaceManager:
    """Portable workplace allocation and verification gate manager."""

    def __init__(self, validators: Optional[Dict[str, GateValidator]] = None) -> None:
        self._validators: Dict[str, GateValidator] = dict(validators or {})

    def register_validator(self, name: str, fn: GateValidator) -> None:
        self._validators[str(name).strip()] = fn

    def issue(
        self,
        db: sqlite3.Connection,
        *,
        task_id: str,
        role: str,
        worktree_path: str,
        branch: str = "",
        repo_root: str = "",
    ) -> Dict[str, Any]:
        """Register an exclusive workplace for `task_id` (refuses overlapping open holders)."""
        norm_path = str(Path(worktree_path).resolve()) if worktree_path else ""
        if not norm_path:
            return {"success": False, "error": "worktree_path is required"}
        ensure_workplaces_schema(db)

        # Enforce single-holder exclusivity on open workplaces
        conflicts = db.execute(
            """
            SELECT task_id, role, worktree_path, branch
            FROM workplaces
            WHERE status = 'open' AND task_id != ?
              AND (worktree_path = ? OR (branch != '' AND branch = ?))
            """,
            (task_id, norm_path, branch),
        ).fetchall()
        if conflicts:
            other = conflicts[0]
            return {
                "success": False,
                "error": (
                    f"Workplace conflict: '{norm_path}' / branch '{branch}' "
                    f"is already held by open task {other[0]} (role={other[1]})"
                ),
                "conflict": {
                    "task_id": other[0],
                    "role": other[1],
                    "worktree_path": other[2],
                    "branch": other[3],
                },
            }

        now = _utc_now()
        db.execute(
            """
            INSERT INTO workplaces (task_id, role, worktree_path, branch, repo_root, status, issued_at)
            VALUES (?, ?, ?, ?, ?, 'open', ?)
            ON CONFLICT(task_id) DO UPDATE SET
                role = excluded.role,
                worktree_path = excluded.worktree_path,
                branch = excluded.branch,
                repo_root = excluded.repo_root,
                status = 'open',
                issued_at = excluded.issued_at,
                settled_at = NULL,
                settle_reason = ''
            """,
            (task_id, role, norm_path, branch, repo_root, now),
        )
        db.commit()
        return {
            "success": True,
            "workplace": {
                "task_id": task_id,
                "role": role,
                "worktree_path": norm_path,
                "branch": branch,
                "repo_root": repo_root,
                "status": "open",
                "issued_at": now,
            },
        }

    def get(self, db: sqlite3.Connection, task_id: str) -> Optional[Dict[str, Any]]:
        try:
            row = db.execute(
                """
                SELECT task_id, role, worktree_path, branch, repo_root,
                       status, issued_at, settled_at, settle_reason
                FROM workplaces WHERE task_id = ?
                """,
                (task_id,),
            ).fetchone()
        except sqlite3.OperationalError:
            return None
        if not row:
            return None
        return self._row_to_dict(row)

    def list_open(
        self,
        db: sqlite3.Connection,
        *,
        role: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        try:
            if role:
                rows = db.execute(
                    """
                    SELECT task_id, role, worktree_path, branch, repo_root,
                           status, issued_at, settled_at, settle_reason
                    FROM workplaces WHERE status = 'open' AND role = ?
                    ORDER BY issued_at DESC
                    """,
                    (role,),
                ).fetchall()
            else:
                rows = db.execute(
                    """
                    SELECT task_id, role, worktree_path, branch, repo_root,
                           status, issued_at, settled_at, settle_reason
                    FROM workplaces WHERE status = 'open'
                    ORDER BY issued_at DESC
                    """
                ).fetchall()
            return [self._row_to_dict(r) for r in rows]
        except sqlite3.OperationalError:
            return []

    def settle(
        self,
        db: sqlite3.Connection,
        task_id: str,
        *,
        reason: str = "completed",
    ) -> Dict[str, Any]:
        ensure_workplaces_schema(db)
        now = _utc_now()
        cur = db.execute(
            """
            UPDATE workplaces
            SET status = 'settled', settled_at = ?, settle_reason = ?
            WHERE task_id = ? AND status = 'open'
            """,
            (now, reason, task_id),
        )
        db.commit()
        return {
            "success": True,
            "task_id": task_id,
            "settled": cur.rowcount > 0,
            "reason": reason,
        }

    def missing_workplace_check(
        self,
        task: Dict[str, Any],
        worktree_path: Optional[str],
        branch: Optional[str],
    ) -> Tuple[str, str]:
        """Implements `EnginePorts.missing_workplace_hook`."""
        candidate = str(worktree_path or task.get("worktree_hint") or "").strip()
        if not candidate:
            return "", ""
        if not Path(candidate).exists():
            source = "arg:worktree_path" if worktree_path else "task:worktree_hint"
            return candidate, source
        return "", ""

    def run_gate(
        self,
        task: Dict[str, Any],
        *,
        extra_validators: Optional[Dict[str, GateValidator]] = None,
    ) -> GateVerdict:
        """Execute all registered gate validators against `task`."""
        checks: List[Dict[str, Any]] = []
        combined = {**self._validators, **(extra_validators or {})}
        failed: List[str] = []
        for name, fn in combined.items():
            ok, detail = fn(task)
            checks.append({"name": name, "passed": bool(ok), "detail": detail})
            if not ok:
                failed.append(f"{name}: {detail}")
        if failed:
            return GateVerdict(passed=False, reason="; ".join(failed), checks=checks)
        return GateVerdict(
            passed=True,
            reason=f"all {len(checks)} gate check(s) passed",
            checks=checks,
        )

    def wire_ports(self, ports: EnginePorts) -> EnginePorts:
        if ports.missing_workplace_hook is None:
            ports.missing_workplace_hook = self.missing_workplace_check
        return ports

    @staticmethod
    def _row_to_dict(row: tuple) -> Dict[str, Any]:
        return {
            "task_id": row[0],
            "role": row[1],
            "worktree_path": row[2],
            "branch": row[3],
            "repo_root": row[4],
            "status": row[5],
            "issued_at": row[6],
            "settled_at": row[7],
            "settle_reason": row[8],
        }


def workplaces_manifest_entry(manager: Optional[WorkplaceManager] = None) -> Dict[str, Any]:
    return {
        "module": "workplaces_gate",
        "layer": "thalamus_module",
        "optional": True,
        "enabled": manager is not None,
        "validators": sorted(manager._validators.keys()) if manager is not None else [],
        "actions": ["workplace_issue", "workplace_list", "workplace_settle", "workplace_gate"],
        "ports_wired": ["missing_workplace_hook"],
    }


__all__ = [
    "GateVerdict",
    "WorkplaceManager",
    "ensure_workplaces_schema",
    "workplaces_manifest_entry",
]
