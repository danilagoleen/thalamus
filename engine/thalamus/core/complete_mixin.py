"""THALAMUS core: Knot 6 — `complete_task` and closure proof validation.

Extracted from vetka_live_03/src/orchestration/task_board.py (commit 790dcb183):
- _closure_threshold / preflight_closure_proof / _validate_closure_proof /
  _mark_closure_failed: lines 3028-3179
- complete_task: lines 6665-7751

Class 1 (core) — double-close idempotency (with retry debrief persistence), owner
convergence, proof_mode normalization, closure proof validation, pre-write debrief
gate (MARKER_PARTIAL_STATE_HONESTY), QA routing & main-hygiene audits, done_worktree
commit_hash guard, atomic persist, auto-unpin, and debrief counter tracking stay intact.

CRITICAL G173 CUT:
`complete_task` accepts `session_id: str = "default"` explicitly and delegates session
exhaustion checks to `ports.on_exhaustion_check(role, session_id)` — eliminating the
2 lazy `src.mcp.context_vars` imports from the core engine.
"""

from __future__ import annotations

import logging
import re
from typing import Any, Dict, List, Optional

from . import role_sessions as _role_sessions
from . import step_receipts as _step_receipts
from .clock import now_utc, now_utc_iso, parse_ts
from .contract import (
    VALID_EXECUTION_MODES,
    VALID_PROOF_MODES,
    _normalize_proof_mode,
    result_class_of,
)
from .project_base import unlanded_on_base

logger = logging.getLogger("THALAMUS_TASK_BOARD")


class CompleteMixin:
    """Core task completion (`complete_task`) and closure proof validation."""

    _UNKNOWN_BRANCH: str = "__unknown__"
    _DEBRIEF_EVERY_N: int = 3
    _DEBRIEF_QUESTIONS: Dict[str, str] = {
        "q1_bugs": "What bugs, pitfalls, or unexpected edge cases did you notice?",
        "q2_worked": "What worked unexpectedly well or saved significant time?",
        "q3_idea": "Any architectural improvement, shortcut, or automation idea?",
        "q4_handoff": "What must the next agent touching this area know?",
        "q5_hot_files": "Which key files or symbols were hottest during this task?",
    }

    # ------------------------------------------------------------------
    # Closure proof validation
    # ------------------------------------------------------------------

    def _closure_threshold(self, task: Dict[str, Any]) -> float:
        from .board_base import DEFAULT_VERIFIER_PASS_THRESHOLD

        try:
            return float(
                task.get("verifier_threshold") or DEFAULT_VERIFIER_PASS_THRESHOLD
            )
        except (TypeError, ValueError):
            return DEFAULT_VERIFIER_PASS_THRESHOLD

    def preflight_closure_proof(
        self,
        task: Dict[str, Any],
        closure_proof: Optional[Dict[str, Any]],
        *,
        manual_override: bool = False,
    ) -> Optional[str]:
        """Validate everything except `commit_hash` before auto-commit runs."""
        return self._validate_closure_proof(
            task,
            closure_proof,
            manual_override=manual_override,
            ignore_commit_hash=True,
        )

    def _validate_closure_proof(
        self,
        task: Dict[str, Any],
        closure_proof: Optional[Dict[str, Any]],
        *,
        manual_override: bool = False,
        ignore_commit_hash: bool = False,
    ) -> Optional[str]:
        if manual_override:
            return None

        if self.ports.tdd_red_refusal_hook is not None:
            tdd_stop = self.ports.tdd_red_refusal_hook(task)
            if tdd_stop:
                return tdd_stop

        if not task.get("require_closure_proof") or result_class_of(task) == "report":
            return None

        if not isinstance(closure_proof, dict):
            if ignore_commit_hash:
                closure_proof = {}
            else:
                return "closure_proof is required for protocol tasks"

        exec_mode = self._proof_mode(task)
        if exec_mode == "manual":
            if not ignore_commit_hash and not str(
                closure_proof.get("commit_hash") or ""
            ).strip():
                return "closure_proof.commit_hash is required for protocol task closure"
            tests = closure_proof.get("tests")
            if isinstance(tests, list) and tests:
                if any(
                    not isinstance(row, dict) or not row.get("passed") for row in tests
                ):
                    return "all closure_proof tests must pass before closing the task"
            return None

        # Full pipeline proof (proof_mode == "pipeline")
        stats = task.get("stats") if isinstance(task.get("stats"), dict) else {}
        if not bool(closure_proof.get("pipeline_success", stats.get("success"))):
            if not stats and "pipeline_success" not in closure_proof:
                return (
                    "proof_mode=pipeline requires pipeline_success, but this task has "
                    "no pipeline run to prove (task.stats is empty). Either set "
                    "proof_mode=manual or run the task through an automated pipeline."
                )
            return "pipeline_success must be true before closing the task"

        verifier_confidence = closure_proof.get(
            "verifier_confidence", stats.get("verifier_avg_confidence", 0)
        )
        try:
            verifier_confidence = float(verifier_confidence or 0)
        except (TypeError, ValueError):
            verifier_confidence = 0.0
        if verifier_confidence < self._closure_threshold(task):
            return f"verifier_confidence {verifier_confidence:.2f} is below threshold"

        tests = closure_proof.get("tests")
        if not isinstance(tests, list) or not tests:
            return "closure_proof.tests must contain at least one passing test"
        if any(not isinstance(row, dict) or not row.get("passed") for row in tests):
            return "all closure_proof tests must pass before closing the task"

        if not ignore_commit_hash and not str(
            closure_proof.get("commit_hash") or ""
        ).strip():
            return "closure_proof.commit_hash is required for protocol task closure"
        return None

    def _mark_closure_failed(
        self,
        task_id: str,
        *,
        reason: str,
        activating_agent: str = "",
        agent_type: str = "",
        closure_results: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        self.update_task(
            task_id,
            status="failed",
            completed_at=now_utc_iso(),
            result_summary=str(reason)[:500],
            closure_subtask={
                "status": "failed",
                "finished_at": now_utc_iso(),
                "tests": closure_results or [],
                "reason": reason[:500],
            },
            _history_event="closure_failed",
            _history_source="closure_protocol",
            _history_reason=reason[:300],
            _history_agent_name=activating_agent,
            _history_agent_type=agent_type,
        )
        return {
            "success": False,
            "error": reason,
            "task_id": task_id,
            "tests": closure_results or [],
        }

    @staticmethod
    def _extract_phase_prefix(title: str) -> Optional[str]:
        match = re.match(r"^(Phase\s+\d+(?:\.\d+)?)", str(title or "").strip(), re.I)
        return match.group(1) if match else None

    def _count_pending_for_phase(self, phase_prefix: str) -> int:
        prefix_low = phase_prefix.lower()
        return sum(
            1
            for t in self.tasks.values()
            if str(t.get("title") or "").strip().lower().startswith(prefix_low)
            and str(t.get("status") or "") not in ("done", "done_main", "done_worktree", "verified", "cancelled")
        )

    # ------------------------------------------------------------------
    # Knot 6: complete_task (G173: explicit session_id, zero MCP imports)
    # ------------------------------------------------------------------

    def complete_task(
        self,
        task_id: str,
        commit_hash: Optional[str] = None,
        commit_message: Optional[str] = None,
        *,
        closure_proof: Optional[Dict[str, Any]] = None,
        closed_by: Optional[str] = None,
        manual_override: bool = False,
        override_reason: Optional[str] = None,
        branch: Optional[str] = None,
        worktree_path: Optional[str] = None,
        recall_verdicts: Optional[Dict[str, Any]] = None,
        execution_mode: Optional[str] = None,
        proof_mode: Optional[str] = None,
        q1_bugs: Optional[str] = None,
        q2_worked: Optional[str] = None,
        q3_idea: Optional[str] = None,
        q4_handoff: Optional[str] = None,
        q5_hot_files: Optional[str] = None,
        debrief_role: Optional[str] = None,
        debrief_domain: Optional[str] = None,
        debrief_session_id: Optional[str] = None,
        session_id: str = "default",
    ) -> Dict[str, Any]:
        """Complete a task with proof validation, debrief persistence, and QA/hygiene routing."""
        task = self.get_task(task_id)
        if not task:
            return {"success": False, "error": f"Task {task_id} not found"}

        replaced = _role_sessions.replaced_refusal(
            self,
            role=str(debrief_role or closed_by or task.get("assigned_to") or ""),
            session_id=debrief_session_id if session_id == "default" else session_id,
        )
        if replaced:
            return {"success": False, "error": replaced, "session_replaced": True}

        # Double-close idempotency guard (done*, verified, need_qa)
        current_status = str(task.get("status") or "")
        if (
            current_status.startswith("done")
            or current_status == "verified"
            or current_status == "need_qa"
        ):
            existing_commit = str(task.get("commit_hash") or "")
            early: Dict[str, Any] = {
                "success": True,
                "task_id": task_id,
                "status": current_status,
                "closed": True,
                "commit_created": False,
                "note": (
                    "already closed"
                    if current_status.startswith("done")
                    else "already in post-close state"
                ),
            }
            if not current_status.startswith("done"):
                early["next_step"] = (
                    f"Task {task_id} needs no re-close (status={current_status}). "
                    + (
                        "To land it: action=merge_request, or action=promote_to_main "
                        "commit_hash=<ancestor of main>."
                        if current_status == "verified"
                        else "To land it: action=verify verdict=pass/fail, "
                        "then action=promote_to_main."
                    )
                )
                passed_hash = str(commit_hash or "")
                if passed_hash and passed_hash != existing_commit:
                    early["ignored_commit_hash"] = passed_hash
                    early["next_step"] += (
                        f" Passed commit_hash {passed_hash[:12]} was not recorded "
                        f"(row keeps {existing_commit[:12] or 'none'})."
                    )

            if self.ports.on_repeat_close is not None:
                try:
                    rc_extra = self.ports.on_repeat_close(
                        self, task_id, task, branch, closed_by, recall_verdicts
                    )
                    if isinstance(rc_extra, dict):
                        early.update(rc_extra)
                except Exception as exc:
                    logger.debug("[TaskBoard] on_repeat_close failed: %s", exc)

            # MARKER_PARTIAL_STATE_HONESTY: persist retry debrief answers instead of dropping them
            early_answers = self._resolve_debrief_answers(
                task, q1_bugs, q2_worked, q3_idea, q4_handoff, q5_hot_files
            )
            if any(early_answers):
                self._persist_debrief_or_shout(
                    task_id=task_id,
                    answers=early_answers,
                    role=str(
                        debrief_role
                        or task.get("assigned_to")
                        or closed_by
                        or "unknown"
                    ).strip(),
                    domain=debrief_domain or task.get("project_id") or "research",
                    session_id=debrief_session_id or task_id,
                    result=early,
                    context="retry_post_close",
                )
                try:
                    self.update_task(
                        task_id,
                        debrief={
                            "q1": early_answers[0],
                            "q2": early_answers[1],
                            "q3": early_answers[2],
                            "q4": early_answers[3],
                            "q5": early_answers[4],
                            "provided_at": now_utc_iso(),
                            "provided_on_retry": True,
                        },
                        _lifecycle_override=True,
                    )
                except Exception as exc:
                    logger.warning(
                        "[TaskBoard] Could not attach retry debrief to task %s: %s",
                        task_id,
                        exc,
                    )
            return early

        # Owner convergence (`assigned_to` and `owner_agent` stay equal)
        owner_now = str(
            task.get("assigned_to") or task.get("owner_agent") or ""
        ).strip()
        if not owner_now:
            if self.ports.resolve_closer_hook is not None:
                try:
                    closer = self.ports.resolve_closer_hook(
                        closed_by, branch, worktree_path, task
                    )
                except ValueError as exc:
                    return {"success": False, "task_id": task_id, "error": str(exc)}
            else:
                closer = str(closed_by or "").strip() or None
            if closer:
                task["assigned_to"] = closer
                task["owner_agent"] = closer
        elif not str(task.get("owner_agent") or "").strip():
            task["owner_agent"] = owner_now
        elif not str(task.get("assigned_to") or "").strip():
            task["assigned_to"] = owner_now

        # Normalize proof_mode override at close time
        try:
            pm = _normalize_proof_mode(proof_mode)
        except ValueError as exc:
            return {"success": False, "task_id": task_id, "error": str(exc)}
        if pm:
            task["proof_mode"] = pm
        elif execution_mode and execution_mode in VALID_PROOF_MODES:
            task["proof_mode"] = execution_mode
        elif execution_mode and execution_mode in VALID_EXECUTION_MODES:
            logger.warning(
                "[TaskBoard] complete(%s) got team execution_mode=%r; pass proof_mode=%s instead.",
                task_id,
                execution_mode,
                sorted(VALID_PROOF_MODES),
            )

        proof = dict(closure_proof or {})
        if commit_hash and not proof.get("commit_hash"):
            proof["commit_hash"] = commit_hash
        if commit_message and not proof.get("commit_message"):
            proof["commit_message"] = commit_message[:200]
        if closed_by and not proof.get("activating_agent"):
            proof["activating_agent"] = closed_by
        if override_reason and not proof.get("override_reason"):
            proof["override_reason"] = override_reason[:300]

        proof_error = self._validate_closure_proof(
            task, proof if proof else closure_proof, manual_override=manual_override
        )
        if proof_error:
            return {"success": False, "error": proof_error, "task_id": task_id}

        # A step with declared receipts closes only on them; a parent waits for its steps.
        receipt_stop = _step_receipts.board_refusal(self, task)
        if receipt_stop:
            return {"success": False, "error": receipt_stop, "task_id": task_id}

        # MARKER_DEBRIEF_GATE + MARKER_PARTIAL_STATE_HONESTY:
        # Enforce overdue debrief BEFORE any mutation to task or history.
        deb_q1, deb_q2, deb_q3, deb_q4, deb_q5 = self._resolve_debrief_answers(
            task, q1_bugs, q2_worked, q3_idea, q4_handoff, q5_hot_files
        )
        deb_has_answers = bool(deb_q1 or deb_q2 or deb_q3 or deb_q4 or deb_q5)
        deb_role = str(
            debrief_role or task.get("assigned_to") or closed_by or ""
        ).strip()
        deb_due = False
        deb_completions, deb_missed = 0, 0
        if deb_role:
            deb_completions, deb_missed = self._get_debrief_counters(deb_role)
            deb_due = (deb_completions + 1) % self._DEBRIEF_EVERY_N == 0
            if deb_due and not deb_has_answers and deb_missed >= 1:
                return {
                    "success": False,
                    "task_id": task_id,
                    "closed": False,
                    "commit_created": False,
                    "debrief_saved": False,
                    "error": (
                        f"MARKER_DEBRIEF_GATE: debrief overdue for {deb_role} — "
                        f"{deb_missed + 1} consecutive debriefs skipped. "
                        "Task NOT closed. Re-call complete with q1_bugs/q2_worked/q3_idea."
                    ),
                    "debrief_required": True,
                    "debrief_questions": dict(self._DEBRIEF_QUESTIONS),
                }

        # Branch detection via port (standalone default when omitted: 'main')
        if branch is None:
            if self.ports.detect_branch_hook is not None:
                try:
                    branch = self.ports.detect_branch_hook(worktree_path)
                except Exception:
                    branch = None
            if branch is None:
                branch = "main"

        wt_path, wt_src = "", ""
        if self.ports.missing_workplace_hook is not None:
            try:
                wt_path, wt_src = self.ports.missing_workplace_hook(
                    task, worktree_path, branch
                )
            except Exception:
                wt_path, wt_src = "", ""
        wt_gone = bool(wt_path)
        is_worktree = branch != "main"
        # Another project's commit that is not on its base has not landed.
        unlanded = None
        if not is_worktree and not manual_override:
            unlanded = unlanded_on_base(
                task, commit_hash, worktree_path, self.ports.project_base_resolver
            )
            if unlanded:
                is_worktree, branch = True, unlanded["branch"] or branch

        is_auto_close = (closure_proof or {}).get("auto_close_method") == "commit_match"

        # QA-axis routing (task's own mode decides)
        if not is_worktree and is_auto_close:
            declared_mode = str(task.get("execution_mode") or "").strip()
            if declared_mode == "" or self._task_requires_qa(task):
                final_status = "need_qa"
            else:
                final_status = "done_main"
                self._append_history(
                    task,
                    event="qa_mode_solo",
                    status="done_main",
                    agent_name=str(task.get("assigned_to") or ""),
                    agent_type="system",
                    source="complete_task",
                    reason="auto-close on main with solo mode -> done_main",
                )
                self._save_task(task)
        elif not is_worktree and self._task_requires_qa(task):
            phase = str(task.get("phase_type") or "")
            final_status = "done_main" if phase in self.QA_BYPASS_PHASES else "need_qa"
        elif not is_worktree:
            final_status = "done_main"
            self._append_history(
                task,
                event="qa_mode_solo",
                status="done_main",
                agent_name=str(task.get("assigned_to") or ""),
                agent_type="system",
                source="complete_task",
                reason="solo task self-verifies -> done_main without verifier",
            )
            self._save_task(task)
        else:
            final_status = "done_worktree"

        # Delivery registration vs main-workplace hygiene audit
        delivery_registration = False
        if not is_worktree and commit_hash and self.ports.is_delivery_registration_hook is not None:
            try:
                delivery_registration = bool(
                    self.ports.is_delivery_registration_hook(commit_hash)
                )
            except Exception:
                delivery_registration = False

        # Non-commit result classes (out_of_tree / report / none) do not edit main checkout
        rclass = result_class_of(task)
        main_workplace_violation = (
            not is_worktree
            and not is_auto_close
            and not delivery_registration
            and rclass == "commit"
        )
        if main_workplace_violation:
            violator = (
                task.get("assigned_to") or closed_by or task.get("role") or "unknown"
            )
            self._append_history(
                task,
                event="main_workplace_violation",
                status=final_status,
                agent_name=str(violator),
                agent_type="system",
                source="complete_task",
                reason=(
                    "completed on branch=main — main is not a workplace "
                    f"(execution_mode={task.get('execution_mode', '')})"
                ),
                extra={
                    "branch": branch,
                    "execution_mode": task.get("execution_mode", ""),
                    "routed_status": final_status,
                },
            )
            self._save_task(task)

        if delivery_registration:
            registrar = (
                task.get("assigned_to") or closed_by or task.get("role") or "unknown"
            )
            self._append_history(
                task,
                event="delivery_registered",
                status=final_status,
                agent_name=str(registrar),
                agent_type="system",
                source="complete_task",
                reason=(
                    f"commit {str(commit_hash)[:12]} is already an ancestor of main — "
                    "registering already-landed delivery"
                ),
                extra={
                    "branch": branch,
                    "commit_hash": commit_hash,
                    "ancestor_of": "main",
                },
            )
            self._save_task(task)

        if branch and branch != "main" and self.ports.on_branch_guard is not None:
            try:
                self.ports.on_branch_guard(task, branch)
            except Exception:
                pass

        # Optional QA no-commit close hook
        qa_nocommit_summary = ""
        if (
            final_status in ("done_worktree", "need_qa", "done_main")
            and not commit_hash
            and not manual_override
            and self.ports.on_qa_nocommit_close is not None
        ):
            try:
                final_status, qa_nocommit_summary = self.ports.on_qa_nocommit_close(
                    task, final_status, closure_proof
                )
            except Exception:
                pass

        # Guard: refuse phantom done_worktree closure without commit_hash
        if final_status == "done_worktree" and not commit_hash and not manual_override:
            wt_tail = (
                f" worktree_path {wt_path} ({wt_src}) not found on disk."
                if wt_gone
                else ""
            )
            return {
                "success": False,
                "error": (
                    f"Cannot mark task {task_id} as done_worktree without commit_hash. "
                    "Provide commit_hash, use manual_override=True, or close with "
                    "result_class=none if no commit was produced."
                    + wt_tail
                    + (f" {unlanded['note']}" if unlanded else "")
                ),
                "task_id": task_id,
                "closed": False,
                "commit_created": False,
                "debrief_saved": False,
                **({"worktree_warning": wt_tail.strip()} if wt_gone else {}),
            }

        # Build persisted update payload
        now_iso = now_utc_iso()
        update: Dict[str, Any] = {
            "status": final_status,
            "completed_at": now_iso,
            "closed_at": now_iso,
            "closed_by": closed_by or task.get("assigned_to"),
            "closure_proof": proof or None,
        }
        if task.get("assigned_to"):
            update["assigned_to"] = task["assigned_to"]
        if task.get("owner_agent"):
            update["owner_agent"] = task["owner_agent"]
        if task.get("proof_mode"):
            update["proof_mode"] = task["proof_mode"]
        if deb_has_answers:
            update["debrief"] = {
                "q1": deb_q1,
                "q2": deb_q2,
                "q3": deb_q3,
                "q4": deb_q4,
                "q5": deb_q5,
                "provided_at": now_iso,
            }

        branch_unknown = branch == self._UNKNOWN_BRANCH
        if branch and branch != "main" and not branch_unknown:
            update["branch_name"] = branch
        if commit_hash:
            update["commit_hash"] = commit_hash
        elif manual_override and final_status == "done_worktree":
            update["commit_hash"] = "manual_override"
        if commit_message:
            update["commit_message"] = commit_message[:200]
        if qa_nocommit_summary:
            update["result_summary"] = qa_nocommit_summary
        if task.get("require_closure_proof"):
            update["closure_subtask"] = {
                "status": "done" if not manual_override else "manual_override",
                "tests": (proof or {}).get("tests", []),
                "finished_at": now_iso,
                "commit_hash": (proof or {}).get("commit_hash"),
            }

        hist_agent = closed_by or task.get("assigned_to") or ""
        if not hist_agent or hist_agent == "unknown":
            hist_agent = task.get("role") or ""

        if (
            commit_hash
            and not manual_override
            and self.ports.on_qa_child_landing_refusal is not None
        ):
            qa_refusal = self.ports.on_qa_child_landing_refusal(
                self, task, task_id, commit_hash
            )
            if qa_refusal:
                return qa_refusal

        persist_ok = self.update_task(
            task_id,
            **update,
            _history_event="closed_manual" if manual_override else "closed",
            _history_source="task_board",
            _history_reason=(
                override_reason
                or (
                    "task closed by closure protocol"
                    if task.get("require_closure_proof")
                    else "task completed"
                )
            )
            + (
                f"; branch unknown for commit {commit_hash} — branch_name left empty"
                if branch_unknown
                else ""
            ),
            _history_agent_name=str(hist_agent),
            _history_agent_type=str(task.get("agent_type") or ""),
            _lifecycle_override=True,
        )
        if not persist_ok:
            return {
                "success": False,
                "error": (
                    f"Failed to persist task {task_id} status={final_status}. "
                    "Task NOT closed."
                ),
                "task_id": task_id,
                "attempted_status": final_status,
                "closed": False,
                "commit_created": False,
                "debrief_saved": False,
            }

        # Recall book & verdicts (pluggable seams)
        sounded: List[Dict[str, Any]] = []
        if self.ports.on_sounded_at_door is not None:
            try:
                sounded = list(self.ports.on_sounded_at_door(self, task_id) or [])
            except Exception:
                sounded = []

        verdict_outcome: Dict[str, Any] = {}
        if recall_verdicts and self.ports.on_apply_recall_verdicts is not None:
            try:
                verdict_outcome = dict(
                    self.ports.on_apply_recall_verdicts(
                        self, task_id, str(hist_agent or ""), recall_verdicts
                    )
                    or {}
                )
            except Exception:
                verdict_outcome = {}

        # Persist debrief immediately after status transition lands
        deb_outcome: Dict[str, Any] = {}
        if deb_has_answers:
            self._persist_debrief_or_shout(
                task_id=task_id,
                answers=(deb_q1, deb_q2, deb_q3, deb_q4, deb_q5),
                role=str(
                    debrief_role
                    or task.get("assigned_to")
                    or closed_by
                    or "unknown"
                ).strip(),
                domain=debrief_domain or task.get("project_id") or "research",
                session_id=debrief_session_id or task_id,
                result=deb_outcome,
                context="complete",
            )

        # Optional advisory Q3 button offer
        boffer: Optional[Dict[str, Any]] = None
        if deb_q3 and str(deb_q3).strip() and self.ports.on_button_offer is not None:
            try:
                boffer = self.ports.on_button_offer(self, task_id, deb_q3, task)
            except Exception:
                boffer = None

        # Event sinks
        if self.ports.on_board_updated is not None:
            try:
                self.ports.on_board_updated("task_completed")
            except Exception:
                pass
        if self.ports.on_task_event is not None:
            try:
                self.ports.on_task_event(
                    task_id,
                    "task_completed",
                    {
                        "assigned_to": task.get("assigned_to"),
                        "commit_hash": commit_hash,
                        "status": final_status,
                    },
                )
            except Exception:
                pass

        self._auto_notify(
            task,
            self.NOTIF_TASK_COMPLETED,
            source_role=str(task.get("assigned_to") or ""),
        )

        # Optional QA auto-route (`done_worktree -> need_qa`)
        if (
            final_status == "done_worktree"
            and (
                result_class_of(task) == "report"
                or (
                    self._task_requires_qa(task)
                    and task.get("phase_type", "") not in self.QA_BYPASS_PHASES
                )
            )
            and self.ports.on_qa_auto_route is not None
        ):
            try:
                qa_verifier = self.ports.on_qa_auto_route(self, task_id, task)
            except Exception:
                qa_verifier = None
            if qa_verifier:
                self.update_task(
                    task_id,
                    status="need_qa",
                    _history_event="qa_auto_requested",
                    _history_source="complete_task",
                    _history_reason="auto-routed to need_qa for verifier review",
                    _history_agent_name=str(task.get("assigned_to") or ""),
                    _history_agent_type="system",
                    _lifecycle_override=True,
                )
                final_status = "need_qa"
                try:
                    self.notify(
                        qa_verifier,
                        f"QA needed for {task_id}: {task.get('title', '')[:60]}. "
                        f"Coder: {task.get('assigned_to', '?')}. "
                        f"Commit: {commit_hash[:10] if commit_hash else 'none'}.",
                        ntype=self.NOTIF_TASK_NEEDS_QA,
                        source_role=str(task.get("assigned_to") or ""),
                        task_id=task_id,
                    )
                except Exception:
                    pass

        # Budget overrun advisory notification (never blocks)
        try:
            budget = task.get("budget")
            assigned_at = task.get("assigned_at")
            if budget and assigned_at:
                assigned_dt = parse_ts(assigned_at)
                if assigned_dt is not None:
                    elapsed = (now_utc() - assigned_dt).total_seconds()
                    if elapsed > float(budget):
                        over_pct = int(100 * (elapsed - float(budget)) / float(budget))
                        for target in self._report_targets(task):
                            self.notify(
                                target,
                                f"BUDGET OVERRUN {task_id}: {int(elapsed)}s spent vs "
                                f"{int(budget)}s budget (+{over_pct}%). "
                                f"Task completed anyway: {task.get('title', '')[:60]}",
                                ntype="budget_overrun",
                                source_role="task_board",
                                task_id=task_id,
                            )
        except Exception:
            pass

        # Auto-unpin on completion (core)
        try:
            completer = str(task.get("assigned_to") or "")
            if completer:
                self.unpin(role_id=completer, task_id=task_id)
        except Exception:
            pass

        commit_created = (
            bool(commit_hash)
            and commit_hash != "manual_override"
            and not delivery_registration
        )
        result: Dict[str, Any] = {
            "success": True,
            "task_id": task_id,
            "commit_hash": commit_hash,
            "status": final_status,
            "closed": True,
            "commit_created": commit_created,
            "recall_sounded": sounded,
        }
        if verdict_outcome:
            result["recall_verdicts"] = verdict_outcome
        result.update(deb_outcome)
        if boffer:
            result["button_offer"] = boffer
        if not commit_created:
            result["next_step"] = (
                f"Task {task_id} IS closed (status={final_status}) but NO commit was "
                "recorded. Attach a commit later with action=update commit_hash=<hash>."
            )
        if delivery_registration:
            result["delivery_registration"] = True
            result["next_step"] = (
                f"Delivery registered: {str(commit_hash)[:12]} is already an ancestor "
                f"of main — nothing to commit for task {task_id} (status={final_status})."
            )

        if self.ports.on_role_zone_complete is not None:
            try:
                rz_extra = self.ports.on_role_zone_complete(
                    self, task_id, commit_hash, worktree_path
                )
                if isinstance(rz_extra, dict):
                    result.update(rz_extra)
            except Exception:
                pass

        if main_workplace_violation:
            result["main_workplace_violation"] = True
            result["warning"] = (
                "main is never a workplace — this task was completed on branch=main. "
                "Recorded as main_workplace_violation in status_history."
            )
        if wt_gone:
            result["worktree_warning"] = (
                f"worktree_path {wt_path} ({wt_src}) not found on disk; "
                "branch_name left empty."
            )

        # Phase-completion advisory debrief flag
        try:
            phase_prefix = self._extract_phase_prefix(task.get("title", ""))
            if phase_prefix and self._count_pending_for_phase(phase_prefix) == 0:
                result["is_last_phase_task"] = True
                result["debrief_prompt"] = (
                    f"Phase {phase_prefix} has no remaining open tasks — "
                    "consider recording a phase summary debrief."
                )
        except Exception:
            pass

        # G173 CUT: Session exhaustion check via explicit `session_id` (zero MCP imports)
        completer_role = str(task.get("assigned_to") or "")
        if completer_role and self.ports.on_exhaustion_check is not None:
            try:
                ex_warn = self.ports.on_exhaustion_check(completer_role, session_id)
                if ex_warn:
                    result["exhaustion_warning"] = ex_warn
            except Exception as exc:
                logger.debug("[TaskBoard] on_exhaustion_check failed: %s", exc)

        # Persistent debrief cadence counters
        if deb_role:
            deb_completions += 1
            if deb_has_answers:
                deb_missed = 0
            elif deb_due:
                deb_missed += 1
            self._set_debrief_counters(deb_role, deb_completions, deb_missed)
            if deb_due and not deb_has_answers:
                result["debrief_requested"] = True
                result["debrief_questions"] = dict(self._DEBRIEF_QUESTIONS)
                result["debrief_missed_count"] = deb_missed
            else:
                result["debrief_requested"] = False

            if self.ports.on_context_checkpoint is not None:
                try:
                    cp = self.ports.on_context_checkpoint(
                        deb_role, task_id, task, self.db_path, deb_due
                    )
                    if cp:
                        result["context_checkpoint"] = cp
                except Exception:
                    pass

        # Optional post-close hooks
        if self.ports.on_goal_alarm is not None:
            try:
                ga = self.ports.on_goal_alarm(
                    self, str(task.get("assigned_to") or closed_by or ""), task_id
                )
                if ga is not None:
                    result["goal_alarm"] = ga
            except Exception as exc:
                result["goal_alarm"] = {
                    "checked": False,
                    "error": f"{type(exc).__name__}: {exc}",
                }

        if self.ports.on_pin_checkpoint is not None:
            try:
                pc = self.ports.on_pin_checkpoint(self, task, result)
                if isinstance(pc, dict):
                    result.update(pc)
            except Exception as exc:
                result["pin_checkpoint"] = {"error": repr(exc)}

        if self.ports.on_role_table_complete is not None:
            try:
                self.ports.on_role_table_complete(
                    result, self, task_id, commit_hash, worktree_path
                )
            except Exception:
                pass

        if unlanded:
            result["landing_note"] = unlanded["note"]
        return result
