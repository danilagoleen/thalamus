"""THALAMUS core: Knot 5 — `add_task`, `report_to` routing, and `_auto_notify`.

Extracted from vetka_live_03/src/orchestration/task_board.py (commit 790dcb183):
- _resolve_report_to / _report_targets: lines 2913-2974
- add_task: lines 3626-4289
- _auto_notify: lines 9969-10105

Class 1 (core) — G71 leak guard, ID collision guard, priority clamp, lineage parent
inference/inheritance/cycle guard, explicit root (`lineage_root`), mode resolution,
`result_class` validation, protocol field normalization, strict INSERT, and history
recording stay intact. All 3 duplicated REFLEX blocks (lines 4120-4286) collapse into
one single `ports.tool_hints_provider` seam; scout, project registry, module classifier,
and default verifier route cleanly through `EnginePorts`.
"""

from __future__ import annotations

import logging
import os
from typing import Any, Dict, List, Optional

from . import deps_gate as _deps_gate
from . import lineage_root as _lineage_root
from .clock import now_utc_iso
from .contract import (
    DEFAULT_RESULT_CLASS,
    PRIORITY_MEDIUM,
    VALID_PROOF_MODES,
    _normalize_proof_mode,
    _reject_call_argument_leak,
    normalize_result_class,
)

logger = logging.getLogger("THALAMUS_TASK_BOARD")


class AddMixin:
    """Core task creation (`add_task`), routing target resolution, and auto-notify."""

    _ADD_PROVENANCE_FIELDS = (
        "assigned_to",
        "agent_type",
        "project_id",
        "domain",
        "proof_mode",
        "execution_mode",
        "report_to",
        "verification_agent",
        "recon_docs",
        "allowed_paths",
        "architecture_docs",
        "skills",
        "heading_ids",
        "upd_note",
        "result_class",
    )

    _LINEAGE_INHERITABLE_FIELDS = (
        "domain",
        "project_id",
        "report_to",
        "execution_mode",
        "proof_mode",
        "allowed_paths",
        "architecture_docs",
        "recon_docs",
        "skills",
    )

    def _infer_lineage_parent(self, created_by: str) -> Optional[str]:
        """Find the agent's most recently active claimed/running task for auto-parenting."""
        row = self.db.execute(
            "SELECT id FROM tasks WHERE assigned_to = ? AND status IN ('claimed', 'running') "
            "ORDER BY created_at DESC LIMIT 1",
            (created_by,),
        ).fetchone()
        return row[0] if row else None

    def _inherit_from_parent(
        self,
        parent_id: str,
        explicit_kwargs: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Compute inherited field values from `parent_id` for omitted caller fields."""
        parent = self.get_task(parent_id)
        if not parent:
            return {}
        inherited: Dict[str, Any] = {}
        for field in self._LINEAGE_INHERITABLE_FIELDS:
            explicit = explicit_kwargs.get(field)
            if explicit is not None and explicit != "":
                continue
            parent_val = parent.get(field)
            if parent_val is not None and parent_val != "":
                inherited[field] = parent_val
        return inherited

    def get_lineage(self, task_id: str) -> Dict[str, Any]:
        """Return parent, children, siblings, and explicit edges for `task_id`."""
        task = self.get_task(task_id)
        if not task:
            return {
                "parent": None,
                "children": [],
                "siblings": [],
                "explicit_edges": [],
            }
        parent_id = task.get("parent_task_id")
        parent = self.get_task(parent_id) if parent_id else None
        children = []
        siblings = []
        for tid, t in self.tasks.items():
            t_parent = t.get("parent_task_id")
            if t_parent == task_id:
                children.append(t)
            elif parent_id and t_parent == parent_id and tid != task_id:
                siblings.append(t)
        children.sort(key=lambda x: x.get("created_at", ""))
        siblings.sort(key=lambda x: x.get("created_at", ""))
        return {
            "parent": parent,
            "children": children,
            "siblings": siblings,
            "explicit_edges": self.get_task_edges(task_id),
        }

    def _resolve_report_to(
        self,
        report_to: Optional[Any],
        *,
        role: Optional[str] = None,
        domain: Optional[str] = None,
        created_by: Optional[str] = "",
    ) -> List[str]:
        """Resolve notification targets for a task without hardcoding local callsigns.

        Priority:
        1. Explicit `report_to` (list or comma-separated string).
        2. `ports.resolve_report_to_hook(role, domain, created_by)` if configured.
        3. `created_by` if non-empty and not `'unknown'`.
        4. `ports.default_report_to` if configured, else `[]`.
        """
        if report_to:
            raw_list = (
                [r.strip() for r in report_to.split(",")]
                if isinstance(report_to, str)
                else list(report_to)
            )
            targets = [str(r).strip() for r in raw_list if str(r).strip()]
            if targets:
                return list(dict.fromkeys(targets))

        if self.ports.resolve_report_to_hook is not None:
            try:
                hooked = self.ports.resolve_report_to_hook(
                    role, domain, str(created_by or "")
                )
                if hooked:
                    return list(dict.fromkeys(str(r).strip() for r in hooked if str(r).strip()))
            except Exception as exc:
                logger.debug("[TaskBoard] resolve_report_to_hook failed: %s", exc)

        cb = str(created_by or "").strip()
        if cb and cb != "unknown":
            return [cb]

        if self.ports.default_report_to:
            return list(self.ports.default_report_to)
        return []

    def _report_targets(self, task: Dict[str, Any]) -> List[str]:
        """Effective routing targets for an existing task."""
        stored = task.get("report_to")
        if isinstance(stored, str):
            stored = [stored]
        if isinstance(stored, list):
            targets = [str(r).strip() for r in stored if str(r).strip()]
            if targets:
                return targets
        return self._resolve_report_to(
            None,
            role=task.get("role"),
            domain=task.get("domain"),
            created_by=task.get("created_by"),
        )

    def _auto_notify(
        self,
        task: Dict[str, Any],
        ntype: str,
        *,
        extra_msg: str = "",
        source_role: str = "",
    ) -> None:
        """Emit automatic board notifications on lifecycle transitions."""
        task_id = str(task.get("id") or "")
        title = str(task.get("title") or "")[:60]
        owner = str(task.get("assigned_to") or task.get("role") or "").strip()

        if not owner or owner == "unknown":
            history = task.get("status_history") or []
            for evt in reversed(history):
                if isinstance(evt, dict) and evt.get("event") == "claimed":
                    h_agent = str(evt.get("agent_name") or "").strip()
                    if h_agent and h_agent != "unknown":
                        owner = h_agent
                        break
            if not owner or owner == "unknown":
                targets_fb = self._report_targets(task)
                owner = targets_fb[0] if targets_fb else ""

        action_map = {
            self.NOTIF_TASK_VERIFIED: "merge_request",
            self.NOTIF_TASK_NEEDS_FIX: "fix",
            self.NOTIF_READY_TO_MERGE: "merge_request",
            self.NOTIF_TASK_COMPLETED: "verify",
        }
        action_hint = action_map.get(ntype, "check")
        wake_hint = f"TASK-WAKE {task_id}: {action_hint}."

        targets: List[str] = []
        if ntype in (self.NOTIF_TASK_VERIFIED, self.NOTIF_TASK_NEEDS_FIX):
            if owner:
                targets = [owner]
        elif ntype in (self.NOTIF_READY_TO_MERGE, self.NOTIF_TASK_COMPLETED):
            targets = self._report_targets(task)
        else:
            targets = self._report_targets(task)

        body = f"{wake_hint} {title}"
        if extra_msg:
            body = f"{body} — {extra_msg}"

        seen = set()
        for target in targets:
            if not target or target in seen or target == source_role:
                continue
            seen.add(target)
            try:
                self.notify(
                    target,
                    body,
                    ntype=ntype,
                    source_role=source_role or "task_board",
                    task_id=task_id,
                )
            except Exception as exc:
                logger.debug("[TaskBoard] _auto_notify(%s -> %s) skipped: %s", task_id, target, exc)

    def _env_agent_role(self) -> str:
        if self.ports.env_role_provider is not None:
            try:
                return str(self.ports.env_role_provider() or "").strip()
            except Exception:
                return ""
        return (
            os.environ.get("THALAMUS_AGENT_ROLE")
            or os.environ.get("VETKA_AGENT_ROLE")
            or ""
        ).strip()

    # ------------------------------------------------------------------
    # Knot 5: add_task
    # ------------------------------------------------------------------

    def add_task(
        self,
        title: str,
        description: str = "",
        priority: int = PRIORITY_MEDIUM,
        phase_type: str = "build",
        complexity: str = "medium",
        preset: Optional[str] = None,
        tags: Optional[List[str]] = None,
        dependencies: Optional[List[str]] = None,
        dependency_mode: Optional[str] = None,
        source: str = "manual",
        assigned_to: Optional[str] = None,
        agent_type: Optional[str] = None,
        created_by: str = "unknown",
        session_id: Optional[str] = None,
        source_chat_id: Optional[str] = None,
        source_group_id: Optional[str] = None,
        module: Optional[str] = None,
        primary_node_id: Optional[str] = None,
        affected_nodes: Optional[List[str]] = None,
        workflow_id: Optional[str] = None,
        workflow_bank: Optional[str] = None,
        workflow_family: Optional[str] = None,
        workflow_selection_origin: Optional[str] = None,
        team_profile: Optional[str] = None,
        task_origin: Optional[str] = None,
        roadmap_id: Optional[str] = None,
        roadmap_node_id: Optional[str] = None,
        roadmap_lane: Optional[str] = None,
        roadmap_title: Optional[str] = None,
        ownership_scope: Optional[str] = None,
        allowed_paths: Optional[List[str]] = None,
        owner_agent: Optional[str] = None,
        completion_contract: Optional[List[str]] = None,
        verification_agent: Optional[str] = None,
        blocked_paths: Optional[List[str]] = None,
        forbidden_scopes: Optional[List[str]] = None,
        worktree_hint: Optional[str] = None,
        touch_policy: Optional[str] = None,
        overlap_risk: Optional[str] = None,
        depends_on_docs: Optional[List[str]] = None,
        project_id: Optional[str] = None,
        parent_task_id: Optional[str] = None,
        architecture_docs: Optional[List[str]] = None,
        recon_docs: Optional[List[str]] = None,
        skills: Optional[List[str]] = None,
        protocol_version: Optional[str] = None,
        require_closure_proof: bool = False,
        closure_tests: Optional[List[str]] = None,
        closure_files: Optional[List[str]] = None,
        implementation_hints: Optional[str] = None,
        execution_mode: Optional[str] = None,
        proof_mode: Optional[str] = None,
        report_to: Optional[List[str]] = None,
        budget: Optional[int] = None,
        role: Optional[str] = None,
        domain: Optional[str] = None,
        allowed_tools: Optional[List[str]] = None,
        allow_new_project: bool = False,
        tool_hints: Optional[List[str]] = None,
        allow_markup: bool = False,
        heading_ids: Optional[List[str]] = None,
        upd_note: Optional[str] = None,
        result_class: Optional[str] = None,
    ) -> str:
        """Create and persist a new task, returning its unique `task_id`."""
        # G71: refuse leaked XML tool-call tails before creating anything
        if not allow_markup:
            _reject_call_argument_leak(
                {
                    "title": title,
                    "description": description,
                    "implementation_hints": implementation_hints,
                    "upd_note": upd_note,
                },
                "add",
            )

        # Optional TDD contract gate
        if self.ports.on_tdd_contract_refusal is not None:
            tdd_fields = {"tags": tags, "completion_contract": completion_contract}
            refusal = self.ports.on_tdd_contract_refusal({}, tdd_fields)
            if refusal:
                raise ValueError(refusal)

        # ID generation with collision guard (fail-loud after 10 retries)
        from .board_base import _generate_task_id

        task_id = _generate_task_id()
        collision_attempts = 0
        while task_id in self.tasks and collision_attempts < 10:
            logger.warning("[TaskBoard] ID collision detected: %s, regenerating", task_id)
            task_id = _generate_task_id()
            collision_attempts += 1
        if task_id in self.tasks:
            raise RuntimeError(
                f"[TaskBoard] ID collision unresolved after 10 retries: {task_id}."
            )

        priority = max(1, min(5, int(priority)))
        phase_type = self._normalize_phase_type(phase_type)
        original_created_by = created_by
        explicit_project_id = project_id

        # Lineage: explicit root vs explicit parent vs auto-inferred from active claim
        lineage_parent_id = _lineage_root.normalize_parent(parent_task_id)
        lineage_inherited: Dict[str, Any] = {}
        lineage_creator = (
            original_created_by if original_created_by != "unknown" else (role or "")
        )
        if lineage_parent_id is None and lineage_creator:
            lineage_parent_id = self._infer_lineage_parent(lineage_creator)

        if lineage_parent_id and self._would_create_parent_cycle(
            task_id, str(lineage_parent_id)
        ):
            raise ValueError(
                f"MARKER_TRAVERSAL cycle rejected: parent_task_id="
                f"{lineage_parent_id} would make task {task_id} its own ancestor"
            )

        if lineage_parent_id:
            _lineage_root.require_existing_parent(self, lineage_parent_id)
            explicit_kwargs = {
                "domain": domain,
                "project_id": project_id,
                "report_to": report_to,
                "execution_mode": execution_mode,
                "proof_mode": proof_mode,
                "allowed_paths": allowed_paths,
                "architecture_docs": architecture_docs,
                "recon_docs": recon_docs,
                "skills": skills,
            }
            lineage_inherited = self._inherit_from_parent(
                lineage_parent_id, explicit_kwargs
            )

        if "domain" in lineage_inherited and not domain:
            domain = lineage_inherited["domain"]
        if not domain and self.ports.role_default_domain_provider is not None:
            try:
                role_dom = self.ports.role_default_domain_provider(
                    role or lineage_creator
                )
                if role_dom:
                    domain = role_dom
            except Exception:
                pass

        if "project_id" in lineage_inherited and not project_id:
            project_id = lineage_inherited["project_id"]
        if "report_to" in lineage_inherited and not report_to:
            report_to = lineage_inherited["report_to"]
        if (
            "execution_mode" in lineage_inherited
            and not execution_mode
            and str(lineage_inherited["execution_mode"]).strip().lower()
            not in VALID_PROOF_MODES
        ):
            execution_mode = lineage_inherited["execution_mode"]
        if "proof_mode" in lineage_inherited and not proof_mode:
            proof_mode = lineage_inherited["proof_mode"]
        if "allowed_paths" in lineage_inherited and not allowed_paths:
            allowed_paths = lineage_inherited["allowed_paths"]
        if "architecture_docs" in lineage_inherited and not architecture_docs:
            architecture_docs = lineage_inherited["architecture_docs"]
        if "recon_docs" in lineage_inherited and not recon_docs:
            recon_docs = lineage_inherited["recon_docs"]
        if "skills" in lineage_inherited and not skills:
            skills = lineage_inherited["skills"]

        if self.ports.on_normalize_skills is not None:
            skills = self.ports.on_normalize_skills(skills)
        else:
            skills = list(skills or [])

        heading_repos: Dict[str, Any] = {}
        if heading_ids and self.ports.on_heading_repos is not None:
            heading_repos = self.ports.on_heading_repos(project_id, heading_ids) or {}

        # Project ID resolution chain: explicit -> parent/lineage -> role default -> fail-closed for MCP
        project_id_source = ""
        if explicit_project_id:
            if self.ports.canonicalize_project_id is not None:
                project_id, reg_note = self.ports.canonicalize_project_id(
                    explicit_project_id, allow_new_project, source == "mcp"
                )
                project_id_source = f"explicit, {reg_note}" if reg_note else "explicit"
            else:
                project_id = str(explicit_project_id).strip()
                project_id_source = "explicit"
        elif project_id:
            project_id_source = (
                "parent" if _lineage_root.normalize_parent(parent_task_id) else "lineage"
            )
        elif lineage_parent_id and self.get_task(str(lineage_parent_id)):
            project_id_source = "parent_legacy_empty"
        else:
            role_default_pid = None
            if self.ports.role_default_project_provider is not None:
                try:
                    role_default_pid = self.ports.role_default_project_provider(
                        role or lineage_creator
                    )
                except Exception:
                    role_default_pid = None
            if role_default_pid:
                project_id = role_default_pid
                project_id_source = "role_default"
            elif source == "mcp":
                raise ValueError(
                    "project_id required, resolvable via: explicit | parent | role default"
                )
            else:
                project_id_source = "unresolved_legacy"

        # Mode resolution (strict=True refuses proof-axis values in execution_mode)
        proof_inferred = _normalize_proof_mode(proof_mode) is None
        t8_execution_mode, t8_proof_mode = self._resolve_task_modes(
            execution_mode, proof_mode, agent_type, strict=True
        )

        # Result class validation (fail-loud on invalid values)
        g188_result_class = (
            normalize_result_class(result_class) or DEFAULT_RESULT_CLASS
        )

        # Optional default verifier assignment for build/fix tasks requiring QA
        if (
            self._task_requires_qa(
                {"execution_mode": t8_execution_mode, "proof_mode": t8_proof_mode}
            )
            and not verification_agent
            and phase_type in ("build", "fix")
            and self.ports.default_verifier_for_new_task is not None
        ):
            try:
                resolved_verifier = self.ports.default_verifier_for_new_task(domain or "")
                if resolved_verifier:
                    verification_agent = resolved_verifier
            except Exception:
                pass

        protocol_fields = self._normalize_protocol_fields(
            architecture_docs=architecture_docs,
            recon_docs=recon_docs,
            protocol_version=protocol_version,
            require_closure_proof=require_closure_proof,
            closure_tests=closure_tests,
            closure_files=closure_files,
        )

        if created_by == "unknown":
            cb = role or self._env_agent_role()
            created_by = cb if cb else "unknown"

        resolved_module = module or ""
        if not resolved_module and self.ports.auto_assign_module is not None:
            try:
                resolved_module = (
                    self.ports.auto_assign_module(title, description or title, tags or [])
                    or ""
                )
            except Exception:
                resolved_module = ""

        dep_mode_extra = _deps_gate.validate_dependency_mode(dependency_mode) or {}

        task_payload: Dict[str, Any] = {
            "id": task_id,
            "title": title,
            "description": description or title,
            "priority": priority,
            "complexity": complexity,
            "phase_type": phase_type,
            "preset": preset,
            "assigned_tier": None,
            "status": "pending",
            "source": source,
            "tags": list(tags or []),
            "skills": skills,
            "dependencies": list(dependencies or []),
            **dep_mode_extra,
            "created_at": now_utc_iso(),
            "started_at": None,
            "completed_at": None,
            "pipeline_task_id": None,
            "result_summary": None,
            "stats": None,
            "result": None,
            "assigned_to": assigned_to,
            "assigned_at": None,
            "agent_type": agent_type,
            "commit_hash": None,
            "commit_message": None,
            "created_by": created_by,
            "session_id": session_id,
            "source_chat_id": source_chat_id,
            "source_group_id": source_group_id,
            "module": resolved_module,
            "primary_node_id": primary_node_id,
            "affected_nodes": list(affected_nodes or []),
            "workflow_id": workflow_id,
            "workflow_bank": workflow_bank,
            "workflow_family": workflow_family,
            "workflow_selection_origin": workflow_selection_origin,
            "team_profile": team_profile,
            "task_origin": task_origin,
            "roadmap_id": roadmap_id,
            "roadmap_node_id": roadmap_node_id,
            "roadmap_lane": roadmap_lane,
            "roadmap_title": roadmap_title,
            "ownership_scope": ownership_scope,
            "allowed_paths": self._normalize_doc_refs(allowed_paths),
            "owner_agent": owner_agent,
            "completion_contract": self._normalize_doc_refs(completion_contract),
            "verification_agent": verification_agent,
            "blocked_paths": self._normalize_doc_refs(blocked_paths),
            "forbidden_scopes": self._normalize_doc_refs(forbidden_scopes),
            "worktree_hint": worktree_hint,
            "touch_policy": touch_policy,
            "overlap_risk": overlap_risk,
            "depends_on_docs": self._normalize_doc_refs(depends_on_docs),
            "project_id": project_id or "",
            "parent_task_id": lineage_parent_id,
            "architecture_docs": protocol_fields["architecture_docs"],
            "recon_docs": protocol_fields["recon_docs"],
            "protocol_version": protocol_fields["protocol_version"],
            "require_closure_proof": protocol_fields["require_closure_proof"],
            "closure_tests": protocol_fields["closure_tests"],
            "closure_files": protocol_fields["closure_files"],
            "implementation_hints": implementation_hints or "",
            "execution_mode": t8_execution_mode,
            "proof_mode": t8_proof_mode,
            "proof_mode_source": "inferred" if proof_inferred else "explicit",
            "report_to": self._resolve_report_to(
                report_to, role=role, domain=domain, created_by=created_by
            ),
            "budget": int(budget) if budget else None,
            "role": role or "",
            "domain": domain or "",
            "closure_subtask": {
                "status": (
                    "pending"
                    if protocol_fields["require_closure_proof"]
                    else "not_required"
                ),
                "tests": [],
                "finished_at": None,
            },
            "closed_by": None,
            "closed_at": None,
            "closure_proof": None,
            "allowed_tools": list(allowed_tools or []),
            "tool_hints": list(tool_hints or []),
            "heading_ids": list(heading_ids) if heading_ids is not None else [],
            **({"extra": {"heading_repos": heading_repos}} if heading_repos else {}),
            "upd_note": upd_note,
            "result_class": g188_result_class,
            "status_history": [],
        }

        self._append_history(
            task_payload,
            event="created",
            status="pending",
            agent_name=created_by,
            agent_type=agent_type or "unknown",
            source=source,
            reason="task created",
            extra={
                "parent_task_id": lineage_parent_id or "",
                **_lineage_root.extra(parent_task_id, lineage_parent_id),
                "protocol_version": task_payload.get("protocol_version") or "",
                "lineage_inherited": (
                    list(lineage_inherited.keys()) if lineage_inherited else []
                ),
                "project_id_source": project_id_source,
            },
        )
        self.tasks[task_id] = task_payload
        self._insert_task(task_payload)

        if self.ports.on_board_updated is not None:
            try:
                self.ports.on_board_updated("added")
            except Exception:
                pass

        # Optional scout-on-add seam
        if self.ports.on_add_scout is not None:
            try:
                scout_out = self.ports.on_add_scout(self, task_id, task_payload)
                if isinstance(scout_out, dict) and scout_out.get("scout_context"):
                    upd_kwargs: Dict[str, Any] = {
                        "scout_context": scout_out["scout_context"],
                    }
                    if scout_out.get("hints"):
                        upd_kwargs["implementation_hints"] = scout_out["hints"]
                    self.update_task(task_id, **upd_kwargs)
            except Exception as exc:
                logger.warning("[TaskBoard] Scout hook failed (non-fatal): %s", exc)

        # Single collapsed tool-hints seam (replaces 3 duplicated REFLEX blocks)
        parent_hints: List[str] = []
        if lineage_parent_id:
            parent_task = self.get_task(str(lineage_parent_id))
            if parent_task:
                parent_hints = list(parent_task.get("tool_hints") or [])

        if self.ports.tool_hints_provider is not None:
            try:
                computed_hints = self.ports.tool_hints_provider(
                    self, task_payload, parent_hints
                )
                if computed_hints is not None and computed_hints != task_payload.get("tool_hints"):
                    task_payload["tool_hints"] = list(computed_hints)
                    self._save_task(task_payload)
            except Exception as exc:
                logger.debug("[TaskBoard] tool_hints_provider failed (non-fatal): %s", exc)
        elif parent_hints:
            existing_hints = list(task_payload.get("tool_hints") or [])
            merged_hints = list(dict.fromkeys(existing_hints + parent_hints))[:5]
            if merged_hints != existing_hints:
                task_payload["tool_hints"] = merged_hints
                self._save_task(task_payload)

        return task_id
