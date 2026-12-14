"""THALAMUS core: Knot 3 — `get_active_agents` and `heartbeat`.

Extracted from vetka_live_03/src/orchestration/task_board.py (commit 790dcb183):
- get_active_agents: lines 11269-11312
- heartbeat: lines 11318-11547
Class 1 (core) — all host/process concerns (`liveness_provider` / tmux,
`captain_resolver` / registry, `goal_only_agents_provider`, `on_wake`,
`on_enrich_active_agents`) route through `EnginePorts` with safe no-op defaults.

Cleanup recorded in ledger:
- Heartbeat now passes `task_id=task_id` to `self.notify(...)` and queries
  `(task_id = ? OR message LIKE ?)` instead of relying solely on the fragile
  `message LIKE '%<task_id>%'` scan.
"""

from __future__ import annotations

import logging
import time
from typing import Any, Dict, List

from .clock import now_utc, parse_ts

logger = logging.getLogger("THALAMUS_TASK_BOARD")


class HeartbeatMixin:
    """Active-agent monitoring, idle nudging, and captain escalation."""

    def get_active_agents(self) -> List[Dict[str, Any]]:
        """Return agents holding active (`claimed` or `running`) tasks."""
        active: List[Dict[str, Any]] = []
        now = now_utc()
        cursor = self.db.execute(
            "SELECT * FROM tasks WHERE status IN ('claimed', 'running')"
        )
        for row in cursor:
            task = self._row_to_task(row)
            agent = task.get("assigned_to")
            if not agent:
                continue
            assigned_at = task.get("assigned_at") or task.get("started_at")
            elapsed = 0
            if assigned_at:
                try:
                    start = parse_ts(assigned_at)
                    if start is not None:
                        elapsed = max(0, int((now - start).total_seconds()))
                except (ValueError, TypeError):
                    pass
            active.append(
                {
                    "agent_name": agent,
                    "agent_type": task.get("agent_type") or "unknown",
                    "task_id": task["id"],
                    "task_title": task["title"],
                    "status": task["status"],
                    "elapsed_seconds": elapsed,
                }
            )

        ports = getattr(self, "ports", None)
        enrich_hook = getattr(ports, "on_enrich_active_agents", None) if ports else None
        if enrich_hook is not None:
            try:
                return enrich_hook(active)
            except Exception as exc:
                logger.debug("[TaskBoard] on_enrich_active_agents failed: %s", exc)
        return active

    def heartbeat(
        self,
        idle_threshold_min: int = 30,
        nudge_cooldown_min: int = 10,
        max_escalation_nudges: int = 2,
    ) -> Dict[str, Any]:
        """Scan active agents, nudge idle ones, and escalate repeated stalls."""
        now = now_utc()
        now_ts = time.time()
        idle_threshold_sec = idle_threshold_min * 60
        cooldown_sec = nudge_cooldown_min * 60
        ports = getattr(self, "ports", None)

        active_agents = self.get_active_agents()

        # Seam 1: optional goal-only sweep provider
        goal_provider = (
            getattr(ports, "goal_only_agents_provider", None) if ports else None
        )
        if goal_provider is not None:
            try:
                active_agents = active_agents + list(
                    goal_provider(self, active_agents, now_ts) or []
                )
            except Exception as exc:
                logger.warning("[heartbeat] goal sweep failed: %s", exc)

        # Seam 2: optional liveness snapshot (replaces direct tmux subprocess)
        liveness_provider = (
            getattr(ports, "liveness_provider", None) if ports else None
        )
        sessions: Dict[str, float] = {}
        if liveness_provider is not None:
            try:
                sessions = dict(liveness_provider() or {})
            except Exception as exc:
                logger.debug("[heartbeat] liveness_provider failed: %s", exc)

        session_prefix = getattr(ports, "session_prefix", "thalamus-") if ports else "thalamus-"
        captain_resolver = getattr(ports, "captain_resolver", None) if ports else None
        wake_hook = getattr(ports, "on_wake", None) if ports else None

        nudged: List[Dict[str, Any]] = []
        escalated: List[Dict[str, Any]] = []
        skipped: List[Dict[str, Any]] = []

        for agent_info in active_agents:
            agent_name = agent_info["agent_name"]
            task_id = agent_info["task_id"]
            task_title = agent_info.get("task_title", "")
            elapsed = agent_info.get("elapsed_seconds", 0)

            session_name = f"{session_prefix}{agent_name}"
            has_session = session_name in sessions

            # Seam 3: captain lookup (replaces direct agent_registry import)
            report_to: List[str] = []
            if captain_resolver is not None:
                try:
                    report_to = list(captain_resolver(agent_name) or [])
                except Exception:
                    report_to = []

            # Count previous heartbeat nudges for this agent + task (exact task_id OR legacy LIKE)
            recent_nudge_count = 0
            last_nudge_ts = None
            try:
                row = self.db.execute(
                    "SELECT COUNT(*), MAX(created_at) FROM notifications "
                    "WHERE source_role = '_heartbeat' AND target_role = ? "
                    "AND (task_id = ? OR message LIKE ?)",
                    (agent_name, task_id, f"%{task_id}%"),
                ).fetchone()
                if row:
                    recent_nudge_count = int(row[0] or 0)
                    if row[1]:
                        last_nudge_dt = parse_ts(row[1], naive_tz="local")
                        last_nudge_ts = (
                            last_nudge_dt.timestamp() if last_nudge_dt else 0
                        )
            except Exception:
                pass

            if last_nudge_ts and (now_ts - last_nudge_ts) < cooldown_sec:
                skipped.append(
                    {
                        "agent": agent_name,
                        "task_id": task_id,
                        "reason": "cooldown",
                        "last_nudge_age_min": round((now_ts - last_nudge_ts) / 60, 1),
                    }
                )
                continue

            is_idle = False
            idle_reason = ""
            if not has_session:
                if elapsed >= idle_threshold_sec:
                    is_idle = True
                    idle_reason = f"no_session_{int(elapsed / 60)}min"
                else:
                    skipped.append(
                        {
                            "agent": agent_name,
                            "task_id": task_id,
                            "reason": "active",
                            "elapsed_min": round(elapsed / 60, 1),
                        }
                    )
                    continue
            elif elapsed >= idle_threshold_sec:
                last_active = float(sessions.get(session_name, 0) or 0)
                if last_active > 0:
                    session_idle = now_ts - last_active
                    if session_idle >= idle_threshold_sec:
                        is_idle = True
                        idle_reason = f"session_idle_{int(session_idle / 60)}min"
                    else:
                        idle_reason = (
                            f"task_claimed_{int(elapsed / 60)}min_but_session_active"
                        )
                else:
                    is_idle = elapsed >= idle_threshold_sec
                    idle_reason = f"task_claimed_{int(elapsed / 60)}min"
            else:
                skipped.append(
                    {
                        "agent": agent_name,
                        "task_id": task_id,
                        "reason": "active",
                        "elapsed_min": round(elapsed / 60, 1),
                    }
                )
                continue

            if not is_idle:
                skipped.append(
                    {
                        "agent": agent_name,
                        "task_id": task_id,
                        "reason": idle_reason,
                        "elapsed_min": round(elapsed / 60, 1),
                    }
                )
                continue

            # Escalation threshold reached -> notify captains
            if recent_nudge_count >= max_escalation_nudges:
                escalation_msg = (
                    f"HEARTBEAT ESCALATION: {agent_name} idle on {task_id} "
                    f"({idle_reason}) after {recent_nudge_count} nudges. "
                    f"Task: {task_title[:80]}"
                )
                for captain in report_to:
                    self.notify(
                        target_role=captain,
                        source_role="_heartbeat",
                        task_id=task_id,
                        message=escalation_msg,
                    )
                escalated.append(
                    {
                        "agent": agent_name,
                        "task_id": task_id,
                        "nudge_count": recent_nudge_count,
                        "reason": idle_reason,
                        "escalated_to": report_to,
                    }
                )
                continue

            # Nudge idle agent
            if agent_info.get("status") == "goal":
                nudge_msg = (
                    f"HEARTBEAT: active goal {task_id} has no claimed task "
                    f"({idle_reason}). Claim the next task or report completion."
                )
            else:
                nudge_msg = (
                    f"HEARTBEAT: You've been idle on {task_id}. "
                    "Check notifications and continue."
                )

            # Single funnel: notify writes the tracking inbox row AND fires on_wake once.
            try:
                self.notify(
                    target_role=agent_name,
                    source_role="_heartbeat",
                    task_id=task_id,
                    message=nudge_msg,
                    ntype="heartbeat_nudge",
                )
            except Exception:
                if wake_hook is not None:
                    try:
                        wake_hook(agent_name, nudge_msg)
                    except Exception:
                        pass

            nudged.append(
                {
                    "agent": agent_name,
                    "task_id": task_id,
                    "reason": idle_reason,
                    "nudge_count": recent_nudge_count + 1,
                    "elapsed_min": round(elapsed / 60, 1),
                    "delivered_via": "inbox+session" if has_session else "inbox",
                }
            )

        return {
            "success": True,
            "scanned": len(active_agents),
            "nudged": nudged,
            "escalated": escalated,
            "skipped": skipped,
            "timestamp": now.isoformat(),
        }
