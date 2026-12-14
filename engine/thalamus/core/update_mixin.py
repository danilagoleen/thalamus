"""THALAMUS core: Knot 2 — `update_task`, `remove_task`, history, and cycle guards.

Extracted from vetka_live_03/src/orchestration/task_board.py (commit 790dcb183):
- _history_entry / _append_history / get_task_history: lines 2110-2169
- _normalize_phase_type / _normalize_protocol_fields: lines 2404-2438
- _would_create_parent_cycle: lines 3603-3625
- update_task / remove_task: lines 4833-5175
Class 1 (core) — write path, lifecycle FSM, G68 classify_updates, G71 leak guard,
ownership guard, parent cycle guard, and atomic persistence stay intact; all 9
external side-effect hooks route cleanly through `EnginePorts`.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional

from . import inline_reports as _inline_reports
from .clock import now_utc_iso
from .contract import (
    LEGACY_EXECUTION_MODE_ALIASES,
    LIFECYCLE_TRANSITIONS,
    VALID_PHASE_TYPES,
    VALID_PROOF_MODES,
    VALID_STATUSES,
    _LEAK_PRONE_FIELDS,
    _lawful_exit_hint,
    _normalize_proof_mode,
    _normalize_status,
    _proof_value_in_mode_field_message,
    _reject_call_argument_leak,
    classify_updates,
    normalize_result_class,
    result_class_of,
)
from .paths import _fire_done_main_triggers

logger = logging.getLogger("THALAMUS_TASK_BOARD")

DEFAULT_PROTOCOL_VERSION = "multitask_mcp_v1"


class UpdateMixin:
    """Core task update, lifecycle enforcement, history recording, and deletion."""

    @staticmethod
    def _history_entry(
        *,
        event: str,
        status: str,
        agent_name: str = "",
        agent_type: str = "",
        source: str = "task_board",
        reason: str = "",
        extra: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        entry: Dict[str, Any] = {
            "ts": now_utc_iso(),
            "event": event,
            "status": status,
            "agent_name": agent_name or "",
            "agent_type": agent_type or "",
            "source": source or "task_board",
            "reason": reason or "",
        }
        if extra:
            entry["extra"] = extra
        return entry

    def _append_history(
        self,
        task: Dict[str, Any],
        *,
        event: str,
        status: str,
        agent_name: str = "",
        agent_type: str = "",
        source: str = "task_board",
        reason: str = "",
        extra: Optional[Dict[str, Any]] = None,
    ) -> None:
        history = task.setdefault("status_history", [])
        if not isinstance(history, list):
            history = []
            task["status_history"] = history
        history.append(
            self._history_entry(
                event=event,
                status=status,
                agent_name=agent_name,
                agent_type=agent_type,
                source=source,
                reason=reason,
                extra=extra,
            )
        )
        task["status_history"] = history[-50:]

    def get_task_history(self, task_id: str) -> List[Dict[str, Any]]:
        task = self.get_task(task_id)
        if not task:
            return []
        history = task.get("status_history")
        return list(history) if isinstance(history, list) else []

    @staticmethod
    def _normalize_phase_type(phase_type: Optional[str]) -> str:
        value = str(phase_type or "build").strip().lower()
        if value in VALID_PHASE_TYPES:
            return value
        raise ValueError(
            f"Invalid phase_type '{phase_type}'. Expected one of: {sorted(VALID_PHASE_TYPES)}"
        )

    @staticmethod
    def _normalize_doc_refs(refs: Any) -> List[str]:
        if refs is None:
            return []
        if isinstance(refs, str):
            refs = [refs]
        if not isinstance(refs, (list, tuple, set)):
            return []
        out: List[str] = []
        for item in refs:
            text = str(item or "").strip()
            if text and text not in out:
                out.append(text)
        return out

    @staticmethod
    def _normalize_test_commands(commands: Any) -> List[str]:
        return UpdateMixin._normalize_doc_refs(commands)

    def _normalize_protocol_fields(
        self,
        *,
        architecture_docs: Any,
        recon_docs: Any,
        protocol_version: Optional[str],
        require_closure_proof: bool,
        closure_tests: Any,
        closure_files: Any,
    ) -> Dict[str, Any]:
        docs = self._normalize_doc_refs(architecture_docs)
        recon = self._normalize_doc_refs(recon_docs)
        tests = self._normalize_test_commands(closure_tests)
        files = self._normalize_doc_refs(closure_files)
        proof_required = bool(require_closure_proof or tests)
        protocol = protocol_version or (
            DEFAULT_PROTOCOL_VERSION if (proof_required or docs or recon) else None
        )
        return {
            "architecture_docs": docs,
            "recon_docs": recon,
            "protocol_version": protocol,
            "require_closure_proof": proof_required,
            "closure_tests": tests,
            "closure_files": files,
        }

    def _would_create_parent_cycle(self, task_id: str, new_parent_id: str) -> bool:
        """True iff setting `task_id.parent_task_id = new_parent_id` creates a cycle."""
        if new_parent_id == task_id:
            return True
        seen = set()
        current_id = new_parent_id
        max_depth = getattr(self, "_TRAVERSAL_MAX_DEPTH", 100)
        for _ in range(max_depth):
            if current_id in seen:
                return False
            seen.add(current_id)
            current = self.get_task(current_id)
            if not current:
                return False
            parent_id = current.get("parent_task_id")
            if not parent_id:
                return False
            if parent_id == task_id:
                return True
            current_id = parent_id
        return False

    def update_task(self, task_id: str, **updates: Any) -> bool:
        """Update task fields enforcing FSM, G68, G71, ownership, and cycle invariants."""
        inline_report = updates.pop("_inline_report", None)
        task = (
            self._load_task(task_id)
            if inline_report is not None
            else (self.tasks.get(task_id) or self._load_task(task_id))
        )
        if not task:
            logger.warning("[TaskBoard] Task %s not found for update", task_id)
            return False

        ports = getattr(self, "ports", None)

        # Seam 1: optional TDD contract refusal hook
        tdd_hook = getattr(ports, "on_tdd_contract_refusal", None) if ports else None
        if tdd_hook is not None:
            refusal = tdd_hook(task, updates)
            if refusal:
                raise ValueError(refusal)

        # MARKER_ONE_CALL_ARGUMENT_LEAK (G71)
        if not updates.pop("allow_markup", False):
            _reject_call_argument_leak(
                {k: v for k, v in updates.items() if k in _LEAK_PRONE_FIELDS},
                "update",
            )

        # Seam 2: optional lineage/root normalization hook
        norm_hook = getattr(ports, "on_normalize_update", None) if ports else None
        if norm_hook is not None:
            norm_hook(self, updates)

        # Seam 3: optional defer / undefer captain-override hooks
        defer = updates.pop("_defer", None)
        if defer is not None:
            defer_hook = getattr(ports, "on_defer_updates", None) if ports else None
            if defer_hook is not None:
                updates = defer_hook(self, task, updates, defer)

        undefer = updates.pop("_undefer", None)
        undefer_hook = getattr(ports, "on_undefer_updates", None) if ports else None
        if undefer_hook is not None:
            updates = undefer_hook(task, updates, undefer)

        history_event = updates.pop("_history_event", None)
        history_source = updates.pop("_history_source", "task_board")
        history_reason = updates.pop("_history_reason", "")
        history_agent_name = updates.pop("_history_agent_name", "")
        history_agent_type = updates.pop("_history_agent_type", "")
        history_extra = updates.pop("_history_extra", None)
        captain_role = updates.pop("_captain_role", "")
        captain_reason = updates.pop("_captain_reason", "")
        handoff_kind = updates.pop("handoff_kind", None)

        # Seam 4: optional handoff journal hook
        handoff_hook = getattr(ports, "on_handoff_update", None) if ports else None
        if handoff_hook is not None:
            handoff_hook(
                task,
                updates,
                history_agent_name or str(task.get("role") or ""),
                handoff_kind,
            )

        old_status = _normalize_status(str(task.get("status") or ""))
        new_status = _normalize_status(str(updates.get("status") or old_status))
        fire_done_main_later = False

        if "status" in updates:
            if updates["status"] not in VALID_STATUSES:
                logger.warning("[TaskBoard] Invalid status: %s", updates["status"])
                return False
            manual_override = updates.pop("_lifecycle_override", False)
            if old_status != updates["status"] and not manual_override:
                allowed = LIFECYCLE_TRANSITIONS.get(old_status, set())
                if updates["status"] not in allowed:
                    exit_hint = ""
                    if old_status == "verified" and updates["status"] == "claimed":
                        exit_hint = (
                            " Lawful exit: action=update status=needs_fix, "
                            "then action=complete."
                        )
                    if old_status == "done_worktree" and updates["status"] == "claimed":
                        exit_hint = (
                            " Lawful exit: do NOT re-claim a handed-off task — "
                            "repeat action=complete with the fix inside the task scope."
                        )
                    if not exit_hint:
                        exit_hint = _lawful_exit_hint(old_status)
                    logger.warning(
                        "[TaskBoard] LIFECYCLE BLOCKED: %s '%s' -> '%s' is not legal. "
                        "Allowed: %s.%s",
                        task_id,
                        old_status,
                        updates["status"],
                        sorted(allowed),
                        exit_hint,
                    )
                    return False

            # Guard: block done_worktree without commit_hash
            if updates["status"] == "done_worktree":
                has_commit = updates.get("commit_hash") or task.get("commit_hash")
                if not has_commit:
                    logger.warning(
                        "[TaskBoard] Blocked done_worktree for %s: no commit_hash",
                        task_id,
                    )
                    return False

            # Seam 5: board-addressed trigger files on done_worktree / done_main
            if updates["status"] == "done_worktree" and old_status != "done_worktree":
                _fire_done_main_triggers(task_id, getattr(self, "db_path", None))

            fire_done_main_later = (
                updates["status"] == "done_main"
                and old_status != "done_main"
                and result_class_of({**task, **updates}) != "none"
            )
            if (
                fire_done_main_later
                and inline_report is None
                and not _inline_reports.is_inline(self, task)
            ):
                landing_hook = getattr(ports, "on_landing_trigger", None) if ports else None
                if landing_hook is not None:
                    landing_hook(self, task_id)
                else:
                    _fire_done_main_triggers(task_id, getattr(self, "db_path", None))

        if "phase_type" in updates:
            try:
                updates["phase_type"] = self._normalize_phase_type(updates["phase_type"])
            except ValueError as exc:
                logger.warning("[TaskBoard] %s", exc)
                return False

        if "proof_mode" in updates:
            updates["proof_mode"] = _normalize_proof_mode(updates["proof_mode"])
            if updates["proof_mode"] is None:
                updates.pop("proof_mode")
            elif "proof_mode_source" in task and "proof_mode_source" not in updates:
                updates["proof_mode_source"] = "explicit"

        # Seam 6: optional heading_ids -> repo link validation
        if updates.get("heading_ids"):
            heading_hook = getattr(ports, "on_heading_repos", None) if ports else None
            if heading_hook is not None:
                hr = heading_hook(task.get("project_id"), updates["heading_ids"])
                updates["extra"] = {**dict(task.get("extra") or {}), "heading_repos": hr}

        if "result_class" in updates:
            updates["result_class"] = normalize_result_class(updates["result_class"])
            if updates["result_class"] is None:
                updates.pop("result_class")

        # Seam 7: execution_mode normalization + optional mode-change hook
        if "execution_mode" in updates:
            em = str(updates["execution_mode"] or "").strip().lower()
            if em in VALID_PROOF_MODES:
                raise ValueError(_proof_value_in_mode_field_message(em))
            updates["execution_mode"] = LEGACY_EXECUTION_MODE_ALIASES.get(em, em)
            mode_hook = getattr(ports, "on_mode_change", None) if ports else None
            if mode_hook is not None:
                extra_updates = mode_hook(
                    self,
                    task,
                    updates["execution_mode"],
                    "verification_agent" in updates,
                    captain_role,
                    captain_reason,
                )
                if extra_updates:
                    updates.update(extra_updates)

        protocol_update_keys = {
            "architecture_docs",
            "recon_docs",
            "protocol_version",
            "require_closure_proof",
            "closure_tests",
            "closure_files",
        }
        if any(key in updates for key in protocol_update_keys):
            protocol_fields = self._normalize_protocol_fields(
                architecture_docs=updates.get(
                    "architecture_docs", task.get("architecture_docs")
                ),
                recon_docs=updates.get("recon_docs", task.get("recon_docs")),
                protocol_version=updates.get(
                    "protocol_version", task.get("protocol_version")
                ),
                require_closure_proof=bool(
                    updates.get(
                        "require_closure_proof", task.get("require_closure_proof")
                    )
                ),
                closure_tests=updates.get("closure_tests", task.get("closure_tests")),
                closure_files=updates.get("closure_files", task.get("closure_files")),
            )
            updates.update(protocol_fields)
            if "closure_subtask" not in updates:
                current = (
                    task.get("closure_subtask")
                    if isinstance(task.get("closure_subtask"), dict)
                    else {}
                )
                if current.get("status") not in {"done", "manual_override"}:
                    updates["closure_subtask"] = {
                        **current,
                        "status": (
                            "pending"
                            if protocol_fields["require_closure_proof"]
                            else "not_required"
                        ),
                        "tests": current.get("tests", []),
                        "finished_at": current.get("finished_at"),
                    }

        # Ownership guard: block reassignment of claimed/running tasks by non-owner
        ownership_fields = {"assigned_to", "owner_agent"}
        is_system_reset = new_status in ("pending", "needs_fix", "cancelled")
        if (
            old_status in ("claimed", "running")
            and ownership_fields & set(updates.keys())
            and not is_system_reset
        ):
            current_owner = task.get("assigned_to") or task.get("owner_agent") or ""
            caller = history_agent_name or ""
            new_owner = updates.get("assigned_to") or updates.get("owner_agent") or ""
            if current_owner and new_owner != current_owner and caller != current_owner:
                logger.warning(
                    "[TaskBoard] OWNERSHIP_GUARD: blocked reassignment of %s "
                    "from %s to %s (status=%s)",
                    task_id,
                    current_owner,
                    new_owner,
                    old_status,
                )
                return False

        # Parent cycle guard
        new_parent = updates.get("parent_task_id")
        if new_parent and self._would_create_parent_cycle(task_id, new_parent):
            logger.warning(
                "[TaskBoard] MARKER_TRAVERSAL cycle rejected: parent_task_id=%s on %s",
                new_parent,
                task_id,
            )
            return False

        # Seam 8: optional skills normalization + foreign-landing diff hooks
        if "skills" in updates:
            skills_hook = getattr(ports, "on_normalize_skills", None) if ports else None
            if skills_hook is not None:
                updates["skills"] = skills_hook(updates["skills"])

        verdict = classify_updates(task, updates)
        project_changes = None
        proj_diff_hook = (
            getattr(ports, "on_project_field_changes", None) if ports else None
        )
        if proj_diff_hook is not None:
            project_changes = proj_diff_hook(task, updates)

        for key in verdict["accepted"]:
            task[key] = updates[key]
        if verdict["rejected"]:
            logger.warning(
                "[TaskBoard] MARKER_G68_SECOND_GATE_SPEAKS: %s — dropped unknown "
                "field(s) %s. Accepted: %s",
                task_id,
                sorted(verdict["rejected"]),
                sorted(verdict["accepted"]),
            )

        if history_event or ("status" in updates and new_status != old_status):
            self._append_history(
                task,
                event=str(history_event or f"status_{new_status}"),
                status=new_status,
                agent_name=history_agent_name or str(task.get("assigned_to") or ""),
                agent_type=history_agent_type or str(task.get("agent_type") or ""),
                source=str(history_source or "task_board"),
                reason=str(history_reason or ""),
                extra=history_extra if isinstance(history_extra, dict) else None,
            )

        append_proj_hook = (
            getattr(ports, "on_append_project_changes", None) if ports else None
        )
        if append_proj_hook is not None and project_changes is not None:
            append_proj_hook(
                self, task, project_changes, new_status, history_agent_name, history_source
            )

        if inline_report is None:
            self._save_task(task)
        elif not self._save_task(task, inline_report=inline_report):
            return False

        # Seam 9: post-save hooks (QA child settle, done_main cascade, board update)
        if (
            "status" in updates
            and new_status != old_status
            and new_status in ("cancelled", "done", "failed")
        ):
            settle_hook = getattr(ports, "on_settle_qa_children", None) if ports else None
            if settle_hook is not None:
                try:
                    settle_hook(task_id, f"auto-closed: parent {task_id} -> {new_status}")
                except Exception as exc:
                    logger.warning("[TaskBoard] QA settle failed for %s: %s", task_id, exc)

        if fire_done_main_later:
            done_main_hook = getattr(ports, "on_done_main_hooks", None) if ports else None
            if done_main_hook is not None:
                try:
                    done_main_hook(task_id)
                except Exception as exc:
                    logger.error(
                        "[TaskBoard] on_done_main_hooks FAILED for %s: %s", task_id, exc
                    )

        updated_hook = getattr(ports, "on_board_updated", None) if ports else None
        if updated_hook is not None:
            try:
                updated_hook("updated")
            except Exception:
                pass

        return True

    def remove_task(self, task_id: str) -> bool:
        """Delete a task from SQLite and cache."""
        if not self.get_task(task_id):
            return False
        self._delete_task(task_id)
        ports = getattr(self, "ports", None)
        updated_hook = getattr(ports, "on_board_updated", None) if ports else None
        if updated_hook is not None:
            try:
                updated_hook("removed")
            except Exception:
                pass
        return True
