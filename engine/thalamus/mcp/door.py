"""THALAMUS MCP TaskBoard Door: Clean Core vs Pluggable Module Action Split.

De-knots the monolithic `_handle_task_board_impl` dispatcher into two explicit,
auditable action surfaces:
1. `CORE_ACTIONS` (Class 1) — always active on any standalone `TaskBoard`:
   task CRUD & lifecycle (`add` with hard-dedup/Sentinel/passive_pairs,
   `claim`, `complete`, `update`, `remove`, `release`, `get`, `list`, `summary`),
   lineage (`get_subtasks`, `get_ancestors`, `get_tree`, `link_tasks`,
   `get_edges`, `roadmap_export`, `roadmap_import`), search & dedup
   (`search_fts`, `search_semantic`, `precheck_dedup`, `backfill_fts`),
   and comms/pins/liveness (`notify`, `notifications`, `ack_notifications`,
   `reopen_notifications`, `pin`, `unpin`, `restore_pin`, `heartbeat`,
   `active_agents`, `debrief`, `debriefs`).
2. `module_actions` (Class 2) — dynamically registered ONLY when the matching
   module is enabled in `ThalamusModuleBundle`:
   `remember`/`recall`/`forget` (`memory`), `roles_list`/`role_card`
   (`role_registry`), `discover_tools`/`admit_tool`/`reflex_stats` (`reflex`),
   `workplace_issue`/`workplace_list`/`workplace_settle`/`workplace_gate`
   (`workplaces_gate`), `client_layouts` (`client_layouts`).

Zero `mcp` SDK imports, zero host-repo imports, zero Class 3 local settings.
"""

from __future__ import annotations

import inspect
from typing import Any, Callable, Dict, List, Optional

from ..core import dedup, inline_reports, search_query, step_receipts
from ..core.board import TaskBoard
from ..core.contract import _normalize_status
from ..modules.bundle import ThalamusModuleBundle

ActionHandler = Callable[[Dict[str, Any]], Dict[str, Any]]

_ADD_FIELDS = frozenset(inspect.signature(TaskBoard.add_task).parameters) - {"self"}

MODULE_ACTION_OWNERS: Dict[str, str] = {
    "remember": "memory",
    "recall": "memory",
    "forget": "memory",
    "roles_list": "role_registry",
    "role_card": "role_registry",
    "discover_tools": "reflex",
    "admit_tool": "reflex",
    "reflex_stats": "reflex",
    "workplace_issue": "workplaces_gate",
    "workplace_list": "workplaces_gate",
    "workplace_settle": "workplaces_gate",
    "workplace_gate": "workplaces_gate",
    "client_layouts": "client_layouts",
}


class TaskBoardDoor:
    """Pure dict-in / dict-out action dispatcher separating Core vs Class 2 Modules."""

    def __init__(
        self,
        board: TaskBoard,
        *,
        bundle: Optional[ThalamusModuleBundle] = None,
    ) -> None:
        self.board = board
        self.bundle = bundle if bundle is not None else ThalamusModuleBundle.core_only()
        self._core_handlers: Dict[str, ActionHandler] = self._build_core_handlers()
        self._module_handlers: Dict[str, ActionHandler] = self._build_module_handlers()

    @property
    def core_actions(self) -> List[str]:
        return sorted(self._core_handlers.keys())

    @property
    def module_actions(self) -> List[str]:
        return sorted(self._module_handlers.keys())

    @property
    def all_actions(self) -> List[str]:
        return sorted(set(self._core_handlers) | set(self._module_handlers))

    def register_module_action(self, action: str, handler: ActionHandler) -> None:
        """Attach an external/custom Class 2 module action handler."""
        name = str(action or "").strip()
        if not name:
            raise ValueError("action name must be non-empty")
        if name in self._core_handlers:
            raise ValueError(f"Cannot override Class 1 core action '{name}'")
        self._module_handlers[name] = handler

    def dispatch(self, arguments: Dict[str, Any]) -> Dict[str, Any]:
        """Dispatch a task-board action to Class 1 core or enabled Class 2 module."""
        args = dict(arguments or {})
        action = str(args.get("action") or "").strip()
        if not action:
            return {
                "success": False,
                "error": "action is required",
                "core_actions": self.core_actions,
                "module_actions": self.module_actions,
            }

        if action in self._core_handlers:
            result = self._core_handlers[action](args)
            self.board.observe_passive_pair(
                args, result, role=str(args.get("role") or args.get("agent_name") or "") or None
            )
            return result

        if action in self._module_handlers:
            return self._module_handlers[action](args)

        if action in MODULE_ACTION_OWNERS:
            owner = MODULE_ACTION_OWNERS[action]
            return {
                "success": False,
                "error": (
                    f"Action '{action}' requires Class 2 THALAMUS module '{owner}', "
                    f"which is not enabled in this bundle."
                ),
                "required_module": owner,
                "enabled_modules": self.bundle.build_manifest()["enabled_modules"],
            }

        return {
            "success": False,
            "error": f"Unknown action '{action}'",
            "core_actions": self.core_actions,
            "module_actions": self.module_actions,
        }

    # --- Class 1 Core Handlers ---

    def _build_core_handlers(self) -> Dict[str, ActionHandler]:
        return {
            "add": self._handle_add,
            "claim": self._handle_claim,
            "complete": self._handle_complete,
            "update": self._handle_update,
            "remove": self._handle_remove,
            "release": self._handle_release,
            "get": self._handle_get,
            "list": self._handle_list,
            "summary": self._handle_summary,
            "get_subtasks": self._handle_get_subtasks,
            "get_ancestors": self._handle_get_ancestors,
            "get_tree": self._handle_get_tree,
            "link_tasks": self._handle_link_tasks,
            "get_edges": self._handle_get_edges,
            "roadmap_export": self._handle_roadmap_export,
            "roadmap_import": self._handle_roadmap_import,
            "search_fts": self._handle_search_fts,
            "search_semantic": self._handle_search_semantic,
            "precheck_dedup": self._handle_precheck_dedup,
            "backfill_fts": self._handle_backfill_fts,
            "notify": self._handle_notify,
            "notifications": self._handle_notifications,
            "ack_notifications": self._handle_ack_notifications,
            "reopen_notifications": self._handle_reopen_notifications,
            "pin": self._handle_pin,
            "unpin": self._handle_unpin,
            "restore_pin": self._handle_restore_pin,
            "heartbeat": self._handle_heartbeat,
            "active_agents": self._handle_active_agents,
            "debrief": self._handle_debrief,
            "debriefs": self._handle_debriefs,
            "manifest": self._handle_manifest,
        }

    def _handle_add(self, args: Dict[str, Any]) -> Dict[str, Any]:
        title = str(args.get("title") or "").strip()
        if not title:
            return {"success": False, "error": "title is required for add"}

        description = str(args.get("description") or "")
        project_id = str(args.get("project_id") or "")
        parent_task_id = args.get("parent_task_id")
        force_create = bool(args.get("force_create", False))

        # Layer 1 & 2: Hard dedup + Sentinel hold gate (unless force_create)
        if not force_create:
            hard_hits = self.board.hard_dedup_check(
                title, description, parent_task_id=parent_task_id
            )
            if hard_hits:
                return {
                    "success": False,
                    "error": (
                        f"HARD_DEDUP_BLOCK: active task '{hard_hits[0]['task_id']}' "
                        f"matches title at coverage={hard_hits[0]['coverage']} >= {dedup.HARD_DEDUP_COVERAGE}"
                    ),
                    "hard_dedup_hits": hard_hits,
                }

            sentinel_res = self.board.sentinel_check(
                title,
                description,
                parent_task_id=parent_task_id,
                author=str(args.get("role") or args.get("created_by") or "") or None,
            )
            if sentinel_res is not None:
                required_ids = list(sentinel_res.get("required_ids") or [])
                verdict, err_msg = self.board.sentinel_verdict_error(args, required_ids)
                if err_msg:
                    return {
                        "success": False,
                        "error": err_msg,
                        "sentinel": sentinel_res,
                    }

        try:
            fields = {k: v for k, v in args.items() if k in _ADD_FIELDS and v is not None}
            fields.update(
                title=title,
                description=description,
                priority=int(args.get("priority", 2)),
                phase_type=str(args.get("phase_type") or "build"),
                created_by=str(args.get("created_by") or args.get("role") or "unknown"),
            )
            task_id = self.board.add_task(**fields)
        except Exception as exc:
            return {"success": False, "error": str(exc)}

        out: Dict[str, Any] = {"success": True, "task_id": task_id}
        soft_hits = dedup.soft_dedup_lookup(self.board, title, exclude_task_id=task_id)
        if soft_hits:
            out["similar_tasks"] = soft_hits
        return out

    def _handle_claim(self, args: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return {"success": False, "error": "task_id is required for claim"}
        agent_name = str(args.get("agent_name") or args.get("role") or "").strip()
        if not agent_name:
            return {"success": False, "error": "agent_name or role is required for claim"}
        return self.board.claim_task(
            task_id,
            agent_name=agent_name,
            agent_type=str(args.get("agent_type") or "unknown"),
            role=str(args.get("role") or agent_name),
            worktree_path=args.get("worktree_path"),
            bypass_deps=args.get("bypass_deps", False),
            bypass_reason=args.get("bypass_reason"),
            session_id=args.get("session_id"),
        )

    def _handle_complete(self, args: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return {"success": False, "error": "task_id is required for complete"}
        if "report_body" in args:
            return self._complete_report(task_id, args)
        return self.board.complete_task(
            task_id,
            commit_hash=args.get("commit_hash"),
            commit_message=args.get("commit_message"),
            closure_proof=args.get("closure_proof"),
            closed_by=args.get("closed_by") or args.get("role"),
            branch=args.get("branch"),
            worktree_path=args.get("worktree_path"),
            recall_verdicts=args.get("recall_verdicts"),
            q1_bugs=args.get("q1_bugs"),
            q2_worked=args.get("q2_worked"),
            q3_idea=args.get("q3_idea"),
            q4_handoff=args.get("q4_handoff"),
            q5_hot_files=args.get("q5_hot_files"),
            session_id=str(args.get("session_id") or "default"),
        )

    def _complete_report(self, task_id: str, args: Dict[str, Any]) -> Dict[str, Any]:
        problem = inline_reports.argument_problem(args)
        if problem:
            return {"success": False, "error": problem}
        task = self.board.get_task(task_id)
        if not task:
            return {"success": False, "error": f"Task {task_id} not found"}
        debrief = {
            q: args.get(q)
            for q in ("q1_bugs", "q2_worked", "q3_idea", "q4_handoff", "q5_hot_files")
        }
        return inline_reports.complete(
            self.board, task, args,
            {**debrief, "closed_by": args.get("closed_by") or args.get("role"),
             "debrief_session_id": args.get("session_id")},
        )

    def _handle_update(self, args: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return {"success": False, "error": "task_id is required for update"}
        if "report_keep" in args or "report_body" in args:
            problem = inline_reports.argument_problem(args)
            if problem:
                return {"success": False, "error": problem}
            wanted = {k: args[k] for k in args if k not in ("action", "role", "agent_name")}
            return inline_reports.set_keep(self.board, wanted)
        updates = {
            k: v
            for k, v in args.items()
            if k not in ("action", "task_id", "role", "agent_name")
        }
        if not updates:
            return {"success": False, "error": "No fields provided for update"}
        # update must not move a task into a closed status past the receipt gate.
        closed = step_receipts.CLOSED_STATUSES
        if _normalize_status(str(updates.get("status") or "")) in closed:
            task = self.board.get_task(task_id)
            if task and task.get("status") not in closed:
                stop = step_receipts.board_refusal(self.board, task)
                if stop:
                    return {"success": False, "task_id": task_id, "error": stop}
        ok = self.board.update_task(task_id, **updates)
        return {"success": bool(ok), "task_id": task_id, "updated_fields": sorted(updates.keys())}

    def _handle_remove(self, args: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return {"success": False, "error": "task_id is required for remove"}
        ok = self.board.remove_task(task_id)
        return {"success": bool(ok), "task_id": task_id}

    def _handle_release(self, args: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return {"success": False, "error": "task_id is required for release"}
        ok = self.board.update_task(task_id, status="pending", assigned_to=None)
        return {"success": bool(ok), "task_id": task_id, "status": "pending" if ok else None}

    def _handle_get(self, args: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return {"success": False, "error": "task_id is required for get"}
        task = self.board.get_task(task_id)
        if not task:
            return {"success": False, "error": f"Task '{task_id}' not found"}
        report = inline_reports.read(self.board.db, task_id)
        return {"success": True, "task": task, **({"report": report} if report else {})}

    def _handle_list(self, args: Dict[str, Any]) -> Dict[str, Any]:
        tasks = self.board.list_tasks(status=args.get("status") or args.get("filter_status"))
        for field in ("project_id", "assigned_to", "domain"):
            wanted = str(args.get(field) or "").casefold()
            if wanted:
                tasks = [t for t in tasks if str(t.get(field) or "").casefold() == wanted]
        shown = tasks[: int(args.get("limit", 50))]
        return {"success": True, "count": len(shown), "total": len(tasks), "tasks": shown}

    def _handle_summary(self, _args: Dict[str, Any]) -> Dict[str, Any]:
        rows = self.board.db.execute(
            "SELECT status, COUNT(*) FROM tasks GROUP BY status"
        ).fetchall()
        counts = {str(r[0]): int(r[1]) for r in rows}
        return {"success": True, "total": sum(counts.values()), "counts_by_status": counts}

    def _handle_get_subtasks(self, args: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return {"success": False, "error": "task_id is required"}
        subs = self.board.get_subtasks(task_id)
        return {"success": True, "task_id": task_id, "subtasks": subs}

    def _handle_get_ancestors(self, args: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return {"success": False, "error": "task_id is required"}
        anc = self.board.get_ancestors(task_id)
        return {"success": True, "task_id": task_id, "ancestors": anc}

    def _handle_get_tree(self, args: Dict[str, Any]) -> Dict[str, Any]:
        project_id = str(args.get("project_id") or "").strip()
        if not project_id:
            return {"success": False, "error": "project_id is required for get_tree"}
        return {"success": True, "tree": self.board.get_tree(project_id)}

    def _handle_link_tasks(self, args: Dict[str, Any]) -> Dict[str, Any]:
        def first(*names: str) -> str:
            return next((str(args[n]).strip() for n in names if args.get(n)), "")

        src = first("source_id", "source_task_id", "from_task_id")
        dst = first("target_id", "target_task_id", "to_task_id")
        edge = first("predicate", "edge_type") or "related_to"
        if not src or not dst:
            return {"success": False, "error": "source_id and target_id are required"}
        try:
            link = self.board.link_tasks(
                src,
                dst,
                edge,
                created_by=first("created_by", "role") or "unknown",
                note=str(args.get("note") or ""),
            )
        except ValueError as exc:
            return {"success": False, "error": str(exc)}
        return {"success": True, "source_task_id": src, "target_task_id": dst,
                "edge_type": edge, **link}

    def _handle_get_edges(self, args: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return {"success": False, "error": "task_id is required"}
        edges = self.board.get_task_edges(task_id)
        return {"success": True, "task_id": task_id, "edges": edges}

    def _handle_roadmap_export(self, args: Dict[str, Any]) -> Dict[str, Any]:
        root = str(args.get("root_task_id") or args.get("task_id") or "").strip()
        if not root:
            return {"success": False, "error": "root_task_id is required for roadmap_export"}
        return self.board.roadmap_export(root, write_path=args.get("write_path"))

    def _handle_roadmap_import(self, args: Dict[str, Any]) -> Dict[str, Any]:
        content = str(args.get("md_content") or args.get("content") or "")
        if not content.strip():
            return {"success": False, "error": "md_content is required for roadmap_import"}
        return self.board.roadmap_import(content, root_task_id=args.get("root_task_id"))

    def _handle_search_fts(self, args: Dict[str, Any]) -> Dict[str, Any]:
        return search_query.fts_door(self.board, args)

    def _handle_search_semantic(self, args: Dict[str, Any]) -> Dict[str, Any]:
        return search_query.semantic_door(self.board, args)

    def _handle_precheck_dedup(self, args: Dict[str, Any]) -> Dict[str, Any]:
        return search_query.precheck_door(self.board, args)

    def _handle_backfill_fts(self, _args: Dict[str, Any]) -> Dict[str, Any]:
        count = self.board._backfill_fts()
        return {"success": True, "indexed": count}

    def _handle_notify(self, args: Dict[str, Any]) -> Dict[str, Any]:
        target = str(args.get("target_role") or args.get("role") or "").strip()
        message = str(args.get("message") or "").strip()
        if not target or not message:
            return {"success": False, "error": "target_role and message are required for notify"}
        return self.board.notify(
            target,
            message,
            source_role=str(args.get("source_role") or "unknown"),
            task_id=args.get("task_id"),
            ntype=str(args.get("ntype") or "custom"),
            target_session=str(args.get("target_session") or ""),
            dedupe_key=str(args.get("dedupe_key") or ""),
        )

    def _handle_notifications(self, args: Dict[str, Any]) -> Dict[str, Any]:
        role = str(args.get("role") or "").strip()
        if not role:
            return {"success": False, "error": "role is required for notifications"}
        return self.board.read_inbox_verified(
            role,
            unread_only=bool(args.get("unread_only", True)),
            limit=int(args.get("limit", 20)),
            kind=args.get("kind"),
        )

    def _handle_ack_notifications(self, args: Dict[str, Any]) -> Dict[str, Any]:
        role = str(args.get("role") or "").strip()
        if not role:
            return {"success": False, "error": "role is required for ack_notifications"}
        return self.board.ack_notifications(
            role,
            notification_ids=args.get("notification_ids"),
            kind=args.get("kind"),
        )

    def _handle_reopen_notifications(self, args: Dict[str, Any]) -> Dict[str, Any]:
        role = str(args.get("role") or "").strip()
        ids = args.get("notification_ids")
        if not role or not ids:
            return {"success": False, "error": "role and notification_ids are required"}
        return self.board.reopen_notifications(role, notification_ids=ids)

    def _handle_pin(self, args: Dict[str, Any]) -> Dict[str, Any]:
        role = str(args.get("role") or args.get("role_id") or "").strip()
        task_id = str(args.get("task_id") or "").strip()
        if not role or not task_id:
            return {"success": False, "error": "role and task_id are required for pin"}
        raw_files = args.get("files_modified")
        if isinstance(raw_files, str):
            files_list = [x.strip() for x in raw_files.split(",") if x.strip()]
        elif isinstance(raw_files, list):
            files_list = [str(x).strip() for x in raw_files if str(x).strip()]
        else:
            files_list = None
        return self.board.pin(
            role,
            task_id,
            context_summary=str(args.get("context_summary") or ""),
            files_modified=files_list,
            next_steps=str(args.get("next_steps") or args.get("next_step") or ""),
        )

    def _handle_unpin(self, args: Dict[str, Any]) -> Dict[str, Any]:
        role = str(args.get("role") or args.get("role_id") or "").strip()
        task_id = str(args.get("task_id") or "").strip()
        pin_id = str(args.get("pin_id") or "").strip()
        if not role:
            return {"success": False, "error": "role is required for unpin"}
        if pin_id:
            match = next(
                (p for p in self.board.get_pinned_tasks(role, limit=100)
                 if p.get("pin_id") == pin_id),
                None,
            )
            if match is None:
                return {"success": False, "error": f"pin {pin_id} of {role} not found"}
            if task_id and task_id != match["task_id"]:
                return {
                    "success": False,
                    "error": f"pin {pin_id} is on {match['task_id']}, not {task_id}: pass one",
                }
            task_id = match["task_id"]
        # An empty task_id means every pin of the role: only on an explicit all=true.
        if not task_id and args.get("all") is not True:
            return {
                "success": False,
                "error": "unpin needs task_id or pin_id (all=true removes every pin of the role)",
            }
        return self.board.unpin(role, task_id=task_id)

    def _handle_restore_pin(self, args: Dict[str, Any]) -> Dict[str, Any]:
        role = str(args.get("role") or args.get("role_id") or "").strip()
        task_id = str(args.get("task_id") or "").strip()
        if not role or not task_id:
            return {"success": False, "error": "role and task_id are required for restore_pin"}
        return self.board.restore_pin(role, task_id)

    def _handle_heartbeat(self, args: Dict[str, Any]) -> Dict[str, Any]:
        return self.board.heartbeat(
            idle_threshold_min=int(args.get("idle_threshold_min", 30))
        )

    def _handle_active_agents(self, _args: Dict[str, Any]) -> Dict[str, Any]:
        agents = self.board.get_active_agents()
        return {"success": True, "count": len(agents), "agents": agents}

    def _handle_debrief(self, args: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return {"success": False, "error": "task_id is required for debrief"}
        task = self.board.get_task(task_id)
        if not task:
            return {"success": False, "error": f"Task '{task_id}' not found"}
        answers = tuple(
            str(args.get(q) or "")
            for q in ("q1_bugs", "q2_worked", "q3_idea", "q4_handoff", "q5_hot_files")
        )
        if not any(answers):
            return {"success": False, "error": "debrief needs at least one q1..q5 answer"}
        out: Dict[str, Any] = {"task_id": task_id}
        saved = self.board._persist_debrief_or_shout(
            task_id=task_id,
            answers=answers,
            role=str(args.get("role") or task.get("assigned_to") or "unknown"),
            domain=str(task.get("domain") or "general"),
            session_id=str(args.get("session_id") or task_id),
            result=out,
            context="debrief",
        )
        return {"success": bool(saved), **out}

    def _handle_debriefs(self, args: Dict[str, Any]) -> Dict[str, Any]:
        limit = int(args.get("limit", 20))
        task_id = str(args.get("task_id") or "")
        # The task filter runs after the read, so it must see every row.
        items = self.board.query_debriefs(
            agent_id=str(args.get("role") or ""), limit=1_000_000 if task_id else limit
        )
        if task_id:
            items = [d for d in items if d.get("task_id") == task_id][:limit]
        return {"success": True, "count": len(items), "debriefs": items}

    def _handle_manifest(self, _args: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "success": True,
            "core_actions": self.core_actions,
            "module_actions": self.module_actions,
            "manifest": self.bundle.build_manifest(),
        }

    # --- Class 2 Pluggable Module Handlers ---

    def _build_module_handlers(self) -> Dict[str, ActionHandler]:
        handlers: Dict[str, ActionHandler] = {}

        if self.bundle.memory is not None:
            mem = self.bundle.memory
            handlers["remember"] = lambda a: mem.remember(
                self.board.db,
                role_id=str(a.get("role") or a.get("role_id") or ""),
                content=str(a.get("content") or ""),
                memory_type=str(a.get("memory_type") or "learning"),
                project_id=str(a.get("project_id") or ""),
                task_id=str(a.get("task_id") or ""),
                tags=a.get("tags"),
                trigger_keys=a.get("trigger_keys"),
                expires_at=a.get("expires_at"),
            )
            handlers["recall"] = lambda a: {
                "success": True,
                "memories": mem.recall(
                    self.board.db,
                    str(a.get("query") or ""),
                    role_id=a.get("role") or a.get("role_id"),
                    project_id=a.get("project_id"),
                    limit=int(a.get("limit", 5)),
                ),
            }
            handlers["forget"] = lambda a: mem.forget(
                self.board.db,
                str(a.get("memory_id") or ""),
                reason=str(a.get("reason") or ""),
                by_role=str(a.get("role") or a.get("by_role") or "unknown"),
            )

        if self.bundle.registry is not None:
            reg = self.bundle.registry
            handlers["roles_list"] = lambda _a: {
                "success": True,
                "count": len(reg),
                "roles": [e.to_dict() for e in reg.list_entries()],
            }
            handlers["role_card"] = lambda a: {
                "success": True,
                "card": reg.role_card(
                    self.board.db, str(a.get("role") or a.get("callsign") or "")
                ),
            }

        if self.bundle.reflex is not None:
            rx = self.bundle.reflex
            handlers["discover_tools"] = lambda a: {
                "success": True,
                "tools": rx.discover_tools(
                    str(a.get("query") or ""),
                    role=a.get("role"),
                    domain=a.get("domain"),
                    limit=int(a.get("limit", 8)),
                    db=self.board.db,
                    session_id=str(a.get("session_id") or ""),
                ),
            }
            handlers["admit_tool"] = lambda a: rx.admit_tool(
                self.board.db,
                session_id=str(a.get("session_id") or "default"),
                tool_id=str(a.get("tool_id") or ""),
                role=str(a.get("role") or ""),
                reason=str(a.get("reason") or ""),
            )
            handlers["reflex_stats"] = lambda _a: {
                "success": True,
                "stats": rx.usage_stats(self.board.db),
            }

        if self.bundle.workplaces is not None:
            wp = self.bundle.workplaces
            handlers["workplace_issue"] = lambda a: wp.issue(
                self.board.db,
                task_id=str(a.get("task_id") or ""),
                role=str(a.get("role") or ""),
                worktree_path=str(a.get("worktree_path") or ""),
                branch=str(a.get("branch") or ""),
                repo_root=str(a.get("repo_root") or ""),
            )
            handlers["workplace_list"] = lambda a: {
                "success": True,
                "workplaces": wp.list_open(self.board.db, role=a.get("role")),
            }
            handlers["workplace_settle"] = lambda a: wp.settle(
                self.board.db,
                str(a.get("task_id") or ""),
                reason=str(a.get("reason") or "completed"),
            )
            handlers["workplace_gate"] = lambda a: self._handle_workplace_gate(wp, a)

        if self.bundle.client_layouts is not None:
            cl = self.bundle.client_layouts
            handlers["client_layouts"] = lambda a: (
                {
                    "success": True,
                    "config": cl.render_mcp_config(
                        str(a["render_for"]),
                        server_name=str(a.get("server_name") or "thalamus"),
                    ),
                }
                if a.get("render_for")
                else {
                    "success": True,
                    "layouts": [l.to_dict() for l in cl.list_layouts()],
                }
            )

        return handlers

    def _handle_workplace_gate(self, wp: Any, args: Dict[str, Any]) -> Dict[str, Any]:
        task_id = str(args.get("task_id") or "").strip()
        if not task_id:
            return {"success": False, "error": "task_id is required for workplace_gate"}
        task = self.board.get_task(task_id)
        if not task:
            return {"success": False, "error": f"Task '{task_id}' not found"}
        verdict = wp.run_gate(task)
        return {"success": verdict.passed, "task_id": task_id, "verdict": verdict.to_dict()}


__all__ = ["MODULE_ACTION_OWNERS", "TaskBoardDoor"]
