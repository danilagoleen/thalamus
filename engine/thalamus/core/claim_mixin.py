"""THALAMUS core: Knot 4 — `claim_task`, mode resolution, queue queries, and `cancel_task`.

Extracted from vetka_live_03/src/orchestration/task_board.py (commit 790dcb183):
- _task_requires_qa: lines 1057-1095
- _infer_proof_mode / _resolve_task_modes / _proof_mode / _result_class: lines 2736-2911
- claim_task: lines 6109-6589
- _dep_status / get_next_task / get_queue / list_tasks / resolve_project_id: lines 11789-11920
- cancel_task: lines 12366-12415

Class 1 (core) — status gate, dependency gate, single-claim/descendant stack guard,
tool isolation guard, proof_mode inference, auto-unpin, and atomic write-through stay
intact. Pluggable QA-prep dispatch (severing the claim->add knot), role registry,
wrapping detection, domain check, recall, freshness, captain channel, and workplace GC
route cleanly through `EnginePorts`.
"""

from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional, Tuple

from . import claim_own as _claim_own
from . import claim_stack as _claim_stack
from . import deps_gate as _deps_gate
from . import role_sessions as _role_sessions
from .clock import now_utc_iso
from .contract import (
    DEFAULT_EXECUTION_MODE,
    LEGACY_EXECUTION_MODE_ALIASES,
    MODES_REQUIRING_VERIFIER,
    VALID_EXECUTION_MODES,
    VALID_PROOF_MODES,
    _lawful_exit_hint,
    _normalize_proof_mode,
    _proof_value_in_mode_field_message,
    result_class_of,
)

logger = logging.getLogger("THALAMUS_TASK_BOARD")


class ClaimMixin:
    """Core task claim, mode resolution, queue listing, and cancellation."""

    _SUBAGENT_SEPARATOR: str = ":"
    _MANUAL_AGENT_TYPES = frozenset(
        {"claude_code", "cursor", "codex", "opencode", "hermes", "antigravity", "human"}
    )
    _MANUAL_AGENT_NAMES = frozenset({"claude", "cursor", "codex", "opencode", "human"})
    _LIVE_CLI_AGENT_TYPES = frozenset(
        {"claude_code", "cursor", "codex", "opencode", "hermes", "antigravity"}
    )
    _CLAIMABLE_STATUSES = frozenset(
        {"pending", "queued", "needs_fix", "recon_done", "scout_recon", "failed"}
    )

    _RU_TO_EN: Dict[str, str] = dict(
        zip(
            "йцукенгшщзхъфывапролджэячсмитьбюЙЦУКЕНГШЩЗХЪФЫВАПРОЛДЖЭЯЧСМИТЬБЮ",
            "qwertyuiop[]asdfghjkl;'zxcvbnm,.QWERTYUIOP[]ASDFGHJKL;'ZXCVBNM,.",
        )
    )

    # ------------------------------------------------------------------
    # Mode & proof-axis helpers
    # ------------------------------------------------------------------

    @classmethod
    def _infer_proof_mode(
        cls,
        agent_type: Optional[str],
        agent_name: Optional[str] = None,
    ) -> str:
        """Infer `proof_mode` ('manual' for interactive CLI agents, 'pipeline' otherwise)."""
        if agent_type and agent_type in cls._MANUAL_AGENT_TYPES:
            return "manual"
        if agent_name and agent_name.lower() in cls._MANUAL_AGENT_NAMES:
            return "manual"
        return "pipeline"

    _infer_execution_mode = _infer_proof_mode

    @classmethod
    def _resolve_task_modes(
        cls,
        execution_mode: Optional[str],
        proof_mode: Optional[str],
        agent_type: Optional[str] = None,
        *,
        strict: bool = False,
    ) -> Tuple[str, str]:
        """Split team `execution_mode` from closure `proof_mode` with legacy compatibility."""
        exec_val = str(execution_mode or "").strip().lower() or None
        proof_val = _normalize_proof_mode(proof_mode)

        if strict and exec_val in VALID_PROOF_MODES:
            raise ValueError(_proof_value_in_mode_field_message(exec_val))

        if exec_val in VALID_PROOF_MODES:
            if proof_val is None:
                proof_val = exec_val
            exec_val = None

        if exec_val in LEGACY_EXECUTION_MODE_ALIASES:
            exec_val = LEGACY_EXECUTION_MODE_ALIASES[exec_val]

        if exec_val is not None and exec_val not in VALID_EXECUTION_MODES:
            raise ValueError(
                f"Invalid execution_mode '{execution_mode}'. "
                f"Expected one of: {sorted(VALID_EXECUTION_MODES)} "
                f"(legacy proof values {sorted(VALID_PROOF_MODES)} map to proof_mode)"
            )
        return (
            exec_val or DEFAULT_EXECUTION_MODE,
            proof_val or cls._infer_proof_mode(agent_type),
        )

    @staticmethod
    def _result_class(task: Dict[str, Any]) -> str:
        return result_class_of(task)

    @staticmethod
    def _proof_mode(task: Dict[str, Any]) -> str:
        """Resolve effective proof mode for a task (falling back to legacy execution_mode)."""
        proof = str(task.get("proof_mode") or "").strip().lower()
        if proof in VALID_PROOF_MODES:
            return proof
        legacy = str(task.get("execution_mode") or "").strip().lower()
        if legacy in VALID_PROOF_MODES:
            return legacy
        return "pipeline"

    @classmethod
    def _task_requires_qa(cls, task: Optional[Dict[str, Any]]) -> bool:
        """Return True if the task's team mode requires a separate verifier (`duo`/`fleet`)."""
        raw = (task or {}).get("execution_mode")
        try:
            mode, _ = cls._resolve_task_modes(raw, (task or {}).get("proof_mode"))
        except ValueError:
            logger.warning(
                "[QA_ROUTE] task %s carries invalid execution_mode %r — routing to verifier",
                (task or {}).get("id", "?"),
                raw,
            )
            return True
        return mode in MODES_REQUIRING_VERIFIER

    def _resolve_role_for_claim(self, role: Optional[str]) -> Optional[str]:
        """Validate role via `ports.resolve_role_hook` if provided; else pass through."""
        if self.ports.resolve_role_hook is not None:
            return self.ports.resolve_role_hook(role)
        if role is None:
            return None
        cleaned = str(role).strip()
        return cleaned or None

    def _claim_name_is_lawful(self, name: str) -> bool:
        """Check whether a claim identity (or `<callsign>:<suffix>`) is lawful."""
        cleaned = str(name or "").strip()
        if not cleaned or cleaned == "unknown":
            return False
        if self.ports.is_lawful_claim_name is not None:
            return bool(self.ports.is_lawful_claim_name(cleaned))
        return True

    def _resolve_agent_wrapping(
        self,
        agent_name: str,
        claimed_type: str,
    ) -> Tuple[str, Optional[Dict[str, Any]], str]:
        """Resolve `(agent_type, mismatch, provenance_source)` via port or claimed type."""
        if self.ports.resolve_wrapping_hook is not None:
            return self.ports.resolve_wrapping_hook(agent_name, claimed_type)
        claimed = str(claimed_type or "").strip() or "unknown"
        if claimed != "unknown":
            return claimed, None, "claim"
        return claimed, None, "none"

    # ------------------------------------------------------------------
    # Knot 4: claim_task
    # ------------------------------------------------------------------

    def claim_task(
        self,
        task_id: str,
        agent_name: str = "",
        agent_type: str = "unknown",
        *,
        role: Optional[str] = None,
        worktree_path: Optional[str] = None,
        bypass_deps: Any = False,
        bypass_reason: Optional[str] = None,
        session_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Claim a task for an agent with identity, status, dependency, stack, and tool guards."""
        task = self.get_task(task_id)
        if not task:
            return {"success": False, "error": f"Task {task_id} not found"}

        if self.ports.on_tdd_contract_refusal is not None:
            refusal = self.ports.on_tdd_contract_refusal(task, {})
            if refusal:
                return {"success": False, "error": refusal}

        # Callsign / role validation (fail-loud when a role registry port is configured)
        try:
            if (
                role
                and self._SUBAGENT_SEPARATOR in role
                and self._claim_name_is_lawful(role)
            ):
                validated_role: Optional[str] = role.strip()
            else:
                validated_role = self._resolve_role_for_claim(role)
        except ValueError as exc:
            return {
                "success": False,
                "error": (
                    f"Callsign guard: {exc}. "
                    f"Cannot claim task {task_id} without a valid callsign."
                ),
            }

        if validated_role and not role:
            if not agent_name or agent_name == "unknown":
                agent_name = validated_role
                role = validated_role
        if role:
            agent_name = role.strip()

        replaced = _role_sessions.replaced_refusal(
            self, role=agent_name, session_id=session_id
        )
        if replaced:
            return {"success": False, "error": replaced, "session_replaced": True}

        agent_type, wrapping_mismatch, wrapping_source = self._resolve_agent_wrapping(
            agent_name, agent_type
        )

        # MARKER_G4_E1.CLAIM_DOES_NOT_GUESS: live CLI agent naming nobody is refused.
        live_cli = agent_type in self._LIVE_CLI_AGENT_TYPES
        unnamed = not agent_name or agent_name == "unknown"
        if live_cli and unnamed:
            withheld = task.get("role") or (task.get("extra") or {}).get("role") or ""
            return {
                "success": False,
                "error": (
                    f"Cannot claim task {task_id}: identity not recognized "
                    f"(agent_type={agent_type}, wrapping source={wrapping_source}). "
                    "Pass role=<callsign> or set THALAMUS_AGENT_ROLE. "
                    + (
                        f"The task's recorded role '{withheld}' was NOT substituted: "
                        "it names whoever created the task, not who is claiming."
                        if withheld
                        else ""
                    )
                ),
                "identity_unrecognized": True,
            }

        if live_cli and not role and not self._claim_name_is_lawful(agent_name):
            return {
                "success": False,
                "error": (
                    f"Callsign guard: Callsign '{agent_name}' is not registered. "
                    f"Cannot claim task {task_id} under an unregistered name. "
                    "Pass role=<callsign> (subagents: <callsign>:<suffix>)."
                ),
                "identity_unrecognized": True,
            }

        if not agent_name or agent_name == "unknown":
            resolved = task.get("role") or (
                task.get("extra", {}).get("role")
                if isinstance(task.get("extra"), dict)
                else ""
            ) or ""
            if resolved:
                agent_name = resolved
            else:
                return {
                    "success": False,
                    "error": (
                        f"Cannot claim task {task_id}: agent identity unknown. "
                        "Pass role=<callsign> or agent_name=<name>."
                    ),
                }

        # Status gate + idempotent re-claim of own held task
        if task["status"] not in self._CLAIMABLE_STATUSES:
            own = _claim_own.answer(task, agent_name)
            if own is not None:
                return own
            return {
                "success": False,
                "error": (
                    f"Task {task_id} is {task['status']}, can't claim."
                    + _lawful_exit_hint(task["status"])
                ),
            }

        # Dependency gate (all/any mode + explicit bypass with reason)
        dep_chk = _deps_gate.check_dependencies(task, self._dep_status)
        dep_refusal, dep_bypass_note = _deps_gate.claim_gate(
            task_id, dep_chk, bypass_deps, bypass_reason
        )
        if dep_refusal:
            return {"success": False, "error": dep_refusal}

        # Single-claim / descendant claim-stack guard
        stack_refusal = _claim_stack.refusal(self, agent_name, task_id, task)
        if stack_refusal:
            return stack_refusal

        # Tool isolation guard
        task_allowed = task.get("allowed_tools") or []
        if task_allowed and agent_type not in task_allowed:
            logger.warning(
                "[TaskBoard] TOOL_GUARD rejected claim: %s (%s) not in allowed_tools %s for %s",
                agent_name,
                agent_type,
                task_allowed,
                task_id,
            )
            return {
                "success": False,
                "error": (
                    f"Tool isolation: agent_type '{agent_type}' not in "
                    f"allowed_tools {task_allowed}"
                ),
                "tool_isolation_rejected": True,
            }

        inferred_mode = self._infer_proof_mode(agent_type, agent_name)
        update_fields: Dict[str, Any] = {
            "status": "claimed",
            "assigned_to": agent_name,
            "agent_type": agent_type,
            "assigned_at": now_utc_iso(),
            "owner_agent": agent_name,
        }
        if not task.get("proof_mode") or (
            task.get("proof_mode") == "pipeline" and not task.get("agent_type")
        ):
            update_fields["proof_mode"] = inferred_mode
        elif (
            task.get("proof_mode_source") == "inferred"
            and task.get("proof_mode") != inferred_mode
        ):
            update_fields["proof_mode"] = inferred_mode
        if (
            "proof_mode" in update_fields
            and task.get("proof_mode_source") == "inferred"
        ):
            update_fields["proof_mode_source"] = "inferred"

        if not task.get("tool_hints") and self.ports.claim_tool_hints_provider is not None:
            # A task born before the catalog knew it gets its hints with the claim.
            try:
                hints = self.ports.claim_tool_hints_provider(self, task)
                if hints:
                    update_fields["tool_hints"] = list(hints)
                    if task.get("tool_hints_error"):
                        update_fields["tool_hints_error"] = None
            except Exception as exc:
                logger.warning("[TaskBoard] claim hints failed for %s: %s", task_id, exc)
                update_fields["tool_hints_error"] = "tool hints failed at claim; see logs"

        claim_written = self.update_task(
            task_id,
            **update_fields,
            _history_event="claimed",
            _history_source="task_board",
            _history_reason="task claimed by agent" + dep_bypass_note,
            _history_agent_name=agent_name,
            _history_agent_type=agent_type,
        )
        if not claim_written:
            actual_status = (self.get_task(task_id) or {}).get("status", "?")
            return {
                "success": False,
                "error": (
                    f"Claim refused by the board: {task_id} is still "
                    f"'{actual_status}' — update_task did not accept the "
                    f"transition to claimed. Nothing was changed."
                    + _lawful_exit_hint(actual_status)
                ),
                "status": actual_status,
            }

        if self.ports.on_board_updated is not None:
            try:
                self.ports.on_board_updated("task_claimed")
            except Exception:
                pass

        if self.ports.on_task_event is not None:
            try:
                self.ports.on_task_event(
                    task_id,
                    "task_claimed",
                    {"assigned_to": agent_name, "agent_type": agent_type},
                )
            except Exception:
                pass

        # Warn-mode domain check (pluggable seam)
        domain_warning: Optional[str] = None
        if self.ports.on_domain_check is not None:
            try:
                domain_warning, auto_role = self.ports.on_domain_check(
                    task, agent_name, worktree_path
                )
                if auto_role and not task.get("role"):
                    self.update_task(task_id, role=auto_role)
            except Exception as exc:
                logger.debug("[TaskBoard] domain check skipped (non-fatal): %s", exc)

        # Auto-unpin on claim (core)
        try:
            self.unpin(role_id=agent_name, task_id=task_id)
        except Exception:
            pass

        result: Dict[str, Any] = {
            "success": True,
            "task_id": task_id,
            "assigned_to": agent_name,
            "agent_type": agent_type,
            "agent_type_source": wrapping_source,
        }
        if wrapping_mismatch:
            result["agent_type_claim_mismatch"] = wrapping_mismatch
        if domain_warning:
            result["domain_warning"] = domain_warning

        # Pluggable QA-PREP dispatch (severs claim -> add coupling)
        if self._task_requires_qa(task) and self.ports.on_qa_dispatch is not None:
            try:
                qa_extra = self.ports.on_qa_dispatch(self, task_id, task, agent_name)
                if isinstance(qa_extra, dict):
                    result.update(qa_extra)
            except Exception as exc:
                logger.debug("[TaskBoard] QA dispatch skipped (non-fatal): %s", exc)

        # Pluggable claim memory recall
        if self.ports.on_claim_recall is not None:
            try:
                tags = (
                    task.get("extra", {}).get("tags", [])
                    if isinstance(task.get("extra"), dict)
                    else task.get("tags", [])
                )
                recall_res = self.ports.on_claim_recall(
                    agent_name, task_id, task.get("title", ""), list(tags or []), 3
                )
                if isinstance(recall_res, dict) and recall_res.get("memories"):
                    result["role_memories"] = recall_res["memories"]
                    if "digest" in recall_res:
                        result["memory_digest"] = recall_res["digest"]
            except Exception as exc:
                logger.debug("[TaskBoard] claim recall skipped (non-fatal): %s", exc)

        # Pluggable worktree freshness warning
        if self.ports.on_worktree_freshness is not None:
            try:
                freshness = self.ports.on_worktree_freshness(worktree_path)
                if freshness:
                    result["freshness_warning"] = freshness
            except Exception:
                pass

        # Pluggable captain channel hint
        if self.ports.on_task_captain is not None:
            try:
                cap = self.ports.on_task_captain(task, self)
                if cap:
                    result["captain_channel"] = {
                        "captain": cap,
                        "hint": (
                            f"Blocked or stuck -> notify target_role={cap} "
                            f'message="[PING] {task_id}: <question>"'
                        ),
                    }
            except Exception as exc:
                logger.warning(
                    "[TaskBoard] captain channel lookup failed for %s: %s",
                    task.get("project_id"),
                    exc,
                )

        # Pluggable workplace GC on claim
        if self.ports.on_claim_gc is not None:
            try:
                gc_out = self.ports.on_claim_gc(self, task, agent_name)
                if isinstance(gc_out, dict):
                    result.update(gc_out)
            except Exception as exc:
                result["workplace_gc"] = {"error": repr(exc)}

        return result

    # ------------------------------------------------------------------
    # Queue & cancellation helpers
    # ------------------------------------------------------------------

    def _dep_status(self, dep_id: str) -> str:
        """Read fresh status of dependency `dep_id` from SQLite."""
        return str((self.get_task(dep_id) or {}).get("status", "MISSING"))

    def get_next_task(self) -> Optional[Dict[str, Any]]:
        """Return the highest-priority pending task whose dependencies are satisfied."""
        cursor = self.db.execute(
            "SELECT * FROM tasks WHERE status = 'pending' ORDER BY priority, created_at"
        )
        pending = [self._row_to_task(row) for row in cursor]
        if not pending:
            return None
        ready = [t for t in pending if _deps_gate.next_eligible(t, self._dep_status)]
        if not ready:
            return None
        ready.sort(key=lambda t: (t["priority"], t["created_at"]))
        return ready[0]

    def get_queue(self, status: Optional[str] = None) -> List[Dict[str, Any]]:
        """Return tasks filtered by optional `status`, sorted by `(priority, created_at)`."""
        tasks = list(self.tasks.values())
        if status:
            tasks = [t for t in tasks if t.get("status") == status]
        tasks.sort(key=lambda t: (t.get("priority", 3), t.get("created_at", "")))
        return tasks

    def list_tasks(self, status: Optional[str] = None) -> List[Dict[str, Any]]:
        """Alias for `get_queue(status=status)`."""
        return self.get_queue(status=status)

    def _transliterate_ru_to_en(self, text: str) -> str:
        return "".join(self._RU_TO_EN.get(ch, ch) for ch in text)

    def resolve_project_id(self, query: str) -> Dict[str, Any]:
        """Resolve `project_id` via exact, case-insensitive, RU->EN layout, or prefix match."""
        q = str(query or "").strip()
        if not q:
            return {"resolved": None, "exact": False, "candidates": [], "method": "none"}

        known: Dict[str, str] = {}
        cursor = self.db.execute(
            "SELECT DISTINCT project_id FROM tasks WHERE project_id != ''"
        )
        for row in cursor:
            pid = str(row["project_id"]).strip()
            if pid and pid.lower() not in known:
                known[pid.lower()] = pid

        if q in known.values():
            return {"resolved": q, "exact": True, "candidates": [q], "method": "exact"}

        q_lower = q.lower()
        if q_lower in known:
            resolved = known[q_lower]
            return {
                "resolved": resolved,
                "exact": True,
                "candidates": [resolved],
                "method": "case_insensitive",
            }

        translit = self._transliterate_ru_to_en(q).lower()
        if translit in known:
            resolved = known[translit]
            return {
                "resolved": resolved,
                "exact": True,
                "candidates": [resolved],
                "method": "layout_fix",
            }

        matches = [orig for low, orig in known.items() if low.startswith(q_lower)]
        if len(matches) == 1:
            return {
                "resolved": matches[0],
                "exact": False,
                "candidates": matches,
                "method": "prefix",
            }
        return {
            "resolved": None,
            "exact": False,
            "candidates": matches,
            "method": "none",
        }

    def cancel_task(self, task_id: str, reason: str = "Cancelled by user") -> bool:
        """Cancel a non-terminal task and optionally settle open QA children."""
        task = self.get_task(task_id)
        if not task:
            logger.warning("[TaskBoard] Task %s not found for cancel", task_id)
            return False

        old_status = task["status"]
        if old_status in ("done", "done_main", "cancelled", "failed"):
            logger.info("[TaskBoard] Task %s already %s, skip cancel", task_id, old_status)
            return False

        task["status"] = "cancelled"
        self._append_history(
            task,
            event="cancelled",
            status="cancelled",
            agent_name=str(task.get("assigned_to") or ""),
            agent_type=str(task.get("agent_type") or ""),
            source="task_board",
            reason=reason,
        )
        self._save_task(task)
        if self.ports.on_settle_qa_children is not None:
            try:
                self.ports.on_settle_qa_children(
                    task_id, f"auto-closed: parent {task_id} cancelled"
                )
            except Exception as exc:
                logger.debug("[TaskBoard] settle_qa_children failed: %s", exc)
        return True
