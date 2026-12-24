"""THALAMUS core: Knot 1 — notifications, ACK-AFTER-READ inbox, and pins.

Extracted from vetka_live_03/src/orchestration/task_board.py (commit 790dcb183):
- notify: lines 7851-8109
- inbox cursor & read/ack/reopen: lines 8491-8760, 9597-9625
- pins (pin/unpin/get_pinned_tasks/restore_pin/gc_unpinned_pins): lines 9322-9589
Class 1 (core) — all side channels (roster lookup, human recipients, sender model
stamping, file/vibe signals, EventBus, wake, bounce, wake_pulse) live behind
typed `EnginePorts` hooks with safe no-op defaults.
"""

from __future__ import annotations

import hashlib
import json
import logging
import sqlite3
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from . import mailbox_truth as _mailbox_truth
from . import pin_chain as _pin_chain
from . import pin_identity as _pin_id
from . import pin_soft_delete as _pin_soft
from . import role_sessions as _role_sessions
from .clock import now_utc_iso

logger = logging.getLogger("THALAMUS_TASK_BOARD")

SESSION_PIN_PREFIX = "session:"

_ADDRESSING_HINT = (
    " Addressing: target_role = recipient, source_role = sender (never omit "
    "either)."
)


class NotifyMixin:
    """Core notifications, ACK-AFTER-READ inbox, and soft-delete pins."""

    NOTIF_TASK_COMPLETED = "task_completed"
    NOTIF_TASK_VERIFIED = "task_verified"
    NOTIF_TASK_NEEDS_FIX = "task_needs_fix"
    NOTIF_READY_TO_MERGE = "ready_to_merge"
    NOTIF_TASK_NEEDS_QA = "task_needs_qa"
    NOTIF_QA_SPEC_DISPATCHED = "qa_spec_dispatched"

    _MACHINE_SENDERS = frozenset(
        {
            "task_board",
            "git_auto_close",
            "system",
            "_heartbeat",
            "merge_request",
            "unknown",
            "",
        }
    )

    def _ensure_notification_columns(self) -> None:
        """Lazily ensure `target_session` and `sender_model` columns exist."""
        try:
            cols = {
                r[1]
                for r in self.db.execute("PRAGMA table_info(notifications)").fetchall()
            }
        except Exception:
            return
        for col in ("target_session", "sender_model"):
            if col not in cols:
                try:
                    self.db.execute(
                        f"ALTER TABLE notifications ADD COLUMN {col} TEXT DEFAULT ''"
                    )
                    self.db.commit()
                except sqlite3.OperationalError as exc:
                    if "duplicate" not in str(exc).lower():
                        raise

    # ------------------------------------------------------------------
    # Knot 1A: notify
    # ------------------------------------------------------------------

    def notify(
        self,
        target_role: str,
        message: str,
        *,
        ntype: str = "custom",
        source_role: str = "",
        task_id: str = "",
        allow_self: bool = False,
        target_session: str = "",
        dedupe_key: str = "",
    ) -> Dict[str, Any]:
        """Deliver a notification row into `notifications` and fire optional ports.

        `dedupe_key` makes a repeated letter of one sender and type a no-op.
        Without `target_session` the letter goes to the role's live session.
        """
        target_role = str(target_role or "").strip()
        source_role = str(source_role or "").strip()
        if not source_role:
            return {
                "success": False,
                "error": (
                    "MARKER_NOTIFY_GATE: source_role is required (fail-closed). "
                    "Pass source_role=<your callsign>." + _ADDRESSING_HINT
                ),
            }
        if not target_role:
            return {
                "success": False,
                "error": "MARKER_NOTIFY_GATE: target_role is required (fail-closed)."
                + _ADDRESSING_HINT,
            }

        ports = getattr(self, "ports", None)

        # Optional human-recipient delivery seam (before agent wake checks)
        human_hook = getattr(ports, "human_delivery_hook", None) if ports else None
        if human_hook is not None:
            human_res = human_hook(
                self, target_role, source_role, message, ntype, task_id
            )
            if human_res is not None:
                return human_res

        # Optional roster check seam (valid_roles_provider)
        roles_provider = getattr(ports, "valid_roles_provider", None) if ports else None
        if roles_provider is not None:
            try:
                valid_roles = roles_provider()
            except Exception as exc:
                if source_role not in self._MACHINE_SENDERS:
                    return {
                        "success": False,
                        "error": f"MARKER_NOTIFY_GATE: role registry unavailable ({exc}).",
                    }
                valid_roles = None
            if valid_roles:
                canonical = next(
                    (r for r in valid_roles if r.lower() == target_role.lower()), None
                )
                if canonical is None:
                    return {
                        "success": False,
                        "error": (
                            f"MARKER_NOTIFY_GATE: unknown target_role '{target_role}'. "
                            f"Valid roles: {', '.join(valid_roles)}."
                        ),
                    }
                target_role = canonical

        if source_role.lower() == target_role.lower() and not allow_self:
            return {
                "success": False,
                "error": (
                    f"MARKER_NOTIFY_GATE: self-notify rejected "
                    f"({source_role} -> {target_role}). Notifications must wake "
                    "ANOTHER agent. Pass allow_self=true for a deliberate "
                    "self-reminder." + _ADDRESSING_HINT
                ),
            }

        notif_id = f"notif_{int(time.time())}_{uuid.uuid4().hex[:6]}"
        if dedupe_key:
            identity = json.dumps([source_role.lower(), ntype, dedupe_key])
            notif_id = f"notif_{hashlib.sha256(identity.encode()).hexdigest()}"
        now = now_utc_iso()
        if not target_session and ntype != _role_sessions.STOP_LETTER_NTYPE:
            target_session = _role_sessions.active_session_id(self.db, target_role)
        try:
            self._ensure_notification_columns()
            stamp_hook = getattr(ports, "stamp_letter_hook", None) if ports else None
            sender_model = ""
            if stamp_hook is not None:
                try:
                    sender_model = str(stamp_hook(self.db, source_role) or "")
                except Exception:
                    sender_model = ""

            with self.db:
                inserted = self.db.execute(
                    "INSERT INTO notifications "
                    "(id, target_role, source_role, task_id, message, ntype, created_at, target_session, sender_model) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
                    (
                        notif_id,
                        target_role,
                        source_role,
                        task_id,
                        message,
                        ntype,
                        now,
                        target_session or "",
                        sender_model,
                    ),
                ).rowcount
            if not inserted:
                return {"success": True, "notification_id": notif_id, "deduplicated": True}

            # Side-channel signal hook (vibe signal / file signal / EventBus)
            signal_hook = getattr(ports, "on_notify_signal", None) if ports else None
            if signal_hook is not None:
                try:
                    signal_hook(
                        {
                            "notification_id": notif_id,
                            "target_role": target_role,
                            "source_role": source_role,
                            "task_id": task_id,
                            "message": message,
                            "ntype": ntype,
                            "created_at": now,
                            "target_session": target_session,
                            "board_db": getattr(self, "db_path", None),
                        }
                    )
                except Exception as sig_err:
                    logger.debug("[TaskBoard] on_notify_signal failed: %s", sig_err)

            # Realtime wake hook (replaces direct tmux _synapse_wake)
            wake_hook = getattr(ports, "on_wake", None) if ports else None
            if wake_hook is not None:
                try:
                    wake_hook(target_role, message)
                except Exception as wake_err:
                    logger.debug("[TaskBoard] on_wake failed for %s: %s", target_role, wake_err)

            # Optional bounce verdict hook
            bounce_hook = getattr(ports, "on_check_bounce", None) if ports else None
            if bounce_hook is not None and source_role:
                try:
                    bounce = bounce_hook(target_role, source_role, message)
                    if isinstance(bounce, dict) and bounce:
                        return {
                            "success": True,
                            "notification_id": notif_id,
                            "target_role": target_role,
                            "bounce": True,
                            **bounce,
                        }
                except Exception as b_err:
                    logger.debug("[TaskBoard] on_check_bounce failed: %s", b_err)

            formatter = getattr(ports, "on_notify_result", None) if ports else None
            if formatter is not None:
                try:
                    return formatter(target_role, notif_id)
                except Exception:
                    pass

            return {
                "success": True,
                "notification_id": notif_id,
                "target_role": target_role,
            }
        except Exception as exc:
            logger.warning("[TaskBoard] notify failed: %s", exc)
            return {"success": False, "error": str(exc)}

    # ------------------------------------------------------------------
    # Knot 1B: inbox read, ACK-AFTER-READ cursor, reopen, mailbox truth
    # ------------------------------------------------------------------

    def _record_shown_notifications(self, role: str, notif_ids: List[str]) -> None:
        """Persist the one-shot ACK-AFTER-READ cursor for `role`."""
        try:
            self.db.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                (
                    f"{self._ACK_CURSOR_PREFIX}{role}",
                    json.dumps(
                        {"ids": list(notif_ids), "at": now_utc_iso()},
                        ensure_ascii=False,
                    ),
                ),
            )
            self.db.commit()
        except Exception as exc:
            logger.warning("[TaskBoard] ack cursor write failed for %s: %s", role, exc)

    def _take_ack_cursor(self, role: str) -> Optional[List[str]]:
        """Consume and delete the one-shot shown cursor (None if never shown)."""
        key = f"{self._ACK_CURSOR_PREFIX}{role}"
        try:
            row = self.db.execute(
                "SELECT value FROM settings WHERE key = ?", (key,)
            ).fetchone()
            if row is None:
                return None
            self.db.execute("DELETE FROM settings WHERE key = ?", (key,))
            self.db.commit()
            payload = json.loads(row[0]) if row[0] else {}
            ids = payload.get("ids")
            return list(ids) if isinstance(ids, list) else []
        except Exception as exc:
            logger.warning("[TaskBoard] ack cursor read failed for %s: %s", role, exc)
            return None

    def _count_unread(self, target_role: str) -> Optional[int]:
        """Return unread count for `target_role`, or None on read failure (G182)."""
        try:
            row = self.db.execute(
                "SELECT COUNT(*) FROM notifications "
                "WHERE target_role = ? AND (read_at IS NULL OR read_at = '')",
                (target_role,),
            ).fetchone()
            return int(row[0]) if row else 0
        except Exception:
            return None

    def get_notifications(
        self,
        role: str,
        *,
        unread_only: bool = True,
        limit: int = 20,
        record_shown: bool = False,
        kind: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """Return notifications for `role` (newest first)."""
        try:
            kind_filter = ""
            params: List[Any] = [role]
            if kind:
                kind_filter = "AND ntype = ? "
                params.append(str(kind))
            if unread_only:
                rows = self.db.execute(
                    "SELECT id, target_role, source_role, task_id, message, ntype, created_at, read_at "
                    "FROM notifications WHERE target_role = ? AND (read_at IS NULL OR read_at = '') "
                    + kind_filter
                    + "ORDER BY created_at DESC LIMIT ?",
                    (*params, limit),
                ).fetchall()
            else:
                rows = self.db.execute(
                    "SELECT id, target_role, source_role, task_id, message, ntype, created_at, read_at "
                    "FROM notifications WHERE target_role = ? "
                    + kind_filter
                    + "ORDER BY created_at DESC LIMIT ?",
                    (*params, limit),
                ).fetchall()
            out = [
                {
                    "id": r[0],
                    "target_role": r[1],
                    "source_role": r[2],
                    "task_id": r[3],
                    "message": r[4],
                    "ntype": r[5],
                    "created_at": r[6],
                    "read_at": r[7],
                }
                for r in rows
            ]
            if record_shown and unread_only:
                self._record_shown_notifications(role, [n["id"] for n in out])
            return out
        except Exception as exc:
            logger.warning("[TaskBoard] get_notifications failed: %s", exc)
            return []

    def read_inbox_verified(
        self,
        role: str,
        *,
        unread_only: bool = True,
        limit: int = 20,
        record_shown: bool = True,
        kind: Optional[str] = None,
        session_role: Optional[str] = None,
    ) -> Dict[str, Any]:
        """G211 fail-loud inbox read combining `get_notifications` + `mailbox_truth.verify`."""
        notifs = self.get_notifications(
            role,
            unread_only=unread_only,
            limit=limit,
            record_shown=record_shown,
            kind=kind,
        )
        result: Dict[str, Any] = {
            "success": True,
            "role": role,
            "notifications": notifs,
            "count": len(notifs),
        }
        patch = _mailbox_truth.verify(
            self,
            role,
            notifs,
            unread_only=unread_only,
            kind=kind,
            limit=limit,
            session_role=session_role,
        )
        if patch:
            result.update(patch)
        return result

    def ack_notifications(
        self,
        role: str,
        notification_ids: Optional[List[str]] = None,
        kind: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Acknowledge explicitly named IDs or the last shown cursor (ACK-AFTER-READ)."""
        scope = "explicit"
        if not notification_ids:
            notification_ids = self._take_ack_cursor(role)
            scope = "last_shown"
            if notification_ids is None:
                return {
                    "success": False,
                    "acked": 0,
                    "error": (
                        f"ACK-AFTER-READ: no shown cursor recorded for role {role}. "
                        "An empty list never means 'ack all'. Read notifications first "
                        "with record_shown=True, or pass explicit notification_ids."
                    ),
                    "remaining_unread": self._count_unread(role),
                }
            if not notification_ids:
                return {
                    "success": True,
                    "acked": 0,
                    "scope": scope,
                    "remaining_unread": self._count_unread(role),
                }
            if kind:
                try:
                    placeholders = ",".join("?" for _ in notification_ids)
                    rows = self.db.execute(
                        "SELECT id FROM notifications WHERE target_role = ? "
                        f"AND id IN ({placeholders}) AND ntype = ?",
                        [role] + list(notification_ids) + [str(kind)],
                    ).fetchall()
                    notification_ids = [r[0] for r in rows]
                    scope = f"last_shown_kind:{kind}"
                except Exception:
                    pass
                if not notification_ids:
                    return {
                        "success": True,
                        "acked": 0,
                        "scope": scope,
                        "remaining_unread": self._count_unread(role),
                    }

        now = now_utc_iso()
        try:
            with self.db:
                placeholders = ",".join("?" for _ in notification_ids)
                cur = self.db.execute(
                    f"UPDATE notifications SET read_at = ? "
                    f"WHERE target_role = ? AND id IN ({placeholders}) "
                    f"AND (read_at IS NULL OR read_at = '')",
                    [now, role] + list(notification_ids),
                )
            return {
                "success": True,
                "acked": cur.rowcount,
                "scope": scope,
                "remaining_unread": self._count_unread(role),
            }
        except Exception as exc:
            logger.warning("[TaskBoard] ack_notifications failed: %s", exc)
            return {"success": False, "error": str(exc), "acked": 0}

    def reopen_notifications(
        self, role: str, notification_ids: List[str]
    ) -> Dict[str, Any]:
        """Reverse ack: mark explicitly named notifications for `role` as unread again."""
        ids = [str(i) for i in (notification_ids or [])]
        if not ids:
            return {"success": True, "reopened": 0}
        try:
            with self.db:
                placeholders = ",".join("?" for _ in ids)
                cur = self.db.execute(
                    "UPDATE notifications SET read_at = NULL "
                    f"WHERE target_role = ? AND id IN ({placeholders}) "
                    "AND read_at IS NOT NULL AND read_at != ''",
                    [role] + ids,
                )
            return {
                "success": True,
                "reopened": cur.rowcount,
                "remaining_unread": self._count_unread(role),
            }
        except Exception as exc:
            logger.warning("[TaskBoard] reopen_notifications failed: %s", exc)
            return {"success": False, "error": str(exc), "reopened": 0}

    # ------------------------------------------------------------------
    # Knot 1C: pins (G97 identity + soft-delete + queue chain protection)
    # ------------------------------------------------------------------

    def pin(
        self,
        role_id: str,
        task_id: str,
        context_summary: str = "",
        files_modified: Optional[List[str]] = None,
        next_steps: str = "",
    ) -> Dict[str, Any]:
        """Pin an existing task (or `session:<role>`) for restart/compact handoff."""
        task_id = str(task_id or "").strip()
        kind = "session" if task_id.startswith(SESSION_PIN_PREFIX) else "task"
        if kind == "session":
            if task_id != f"{SESSION_PIN_PREFIX}{role_id}":
                return {
                    "success": False,
                    "error": (
                        f"MARKER_G185_6: session pin for role {role_id} must be "
                        f"'{SESSION_PIN_PREFIX}{role_id}', got '{task_id}'."
                    ),
                }
        else:
            try:
                known = self.db.execute(
                    "SELECT 1 FROM tasks WHERE id = ?", (task_id,)
                ).fetchone()
            except Exception as exc:
                return {"success": False, "error": f"pin(): board unreadable: {exc}"}
            if not known:
                return {
                    "success": False,
                    "error": (
                        f"MARKER_G185_6: task '{task_id}' does not exist on the board. "
                        f"Use an existing task id or '{SESSION_PIN_PREFIX}{role_id}'."
                    ),
                }

        _pin_soft.ensure_unpinned_at(self.db)
        try:
            pin_id, replaced, prev_at = _pin_id.resolve(self.db, role_id, task_id)
            evicted = _pin_id.to_evict(self.db, role_id, task_id)
        except Exception as exc:
            return {"success": False, "error": f"pin(): board unreadable: {exc}"}

        files_json = json.dumps(files_modified or [])
        now = now_utc_iso()
        try:
            with self.db:
                self.db.execute(
                    "INSERT OR REPLACE INTO task_pins "
                    "(pin_id, role_id, task_id, context_summary, files_modified, next_steps, pinned_at, unpinned_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, NULL)",
                    (
                        pin_id,
                        role_id,
                        task_id,
                        context_summary,
                        files_json,
                        next_steps,
                        now,
                    ),
                )
            try:
                for victim in _pin_chain.victims(
                    self.db, role_id, "", _pin_id.MAX_PINS_PER_ROLE
                ):
                    self.db.execute(
                        "UPDATE task_pins SET unpinned_at = ? WHERE pin_id = ?",
                        (now, victim["pin_id"]),
                    )
                    _pin_chain.record(
                        self.db,
                        role_id,
                        victim["task_id"],
                        "evict",
                        "past the pin cap",
                        pin_id=victim["pin_id"],
                        at=now,
                    )
                self.db.commit()
            except Exception as evict_err:
                logger.debug("[TaskBoard] pin eviction failed: %s", evict_err)

            try:
                _pin_chain.record(
                    self.db, role_id, task_id, "pin", "", pin_id=pin_id, at=now
                )
            except Exception as step_err:
                logger.warning("[TaskBoard] pin step not written: %s", step_err)

            ports = getattr(self, "ports", None)
            pin_hook = getattr(ports, "on_pin_event", None) if ports else None
            if pin_hook is not None:
                try:
                    pin_hook(
                        "pin",
                        role_id,
                        task_id,
                        {"action": "pin", "task_id": task_id, "pin_id": pin_id},
                    )
                except Exception:
                    pass

            out: Dict[str, Any] = {
                "success": True,
                "pin_id": pin_id,
                "task_id": task_id,
                "kind": kind,
                "pinned_at": now,
            }
            _pin_id.annotate(out, self.db, role_id, task_id, replaced, prev_at, evicted)
            if kind == "session":
                out["message"] = f"Session pin recorded for {role_id}."
            return out
        except Exception as exc:
            logger.warning("[TaskBoard] pin() failed: %s", exc)
            return {"success": False, "error": str(exc)}

    def unpin(self, role_id: str, task_id: str = "") -> Dict[str, Any]:
        """Soft-delete one active pin (or all active pins for `role_id`)."""
        try:
            with self.db:
                count, removed = _pin_soft.soft_unpin(
                    self.db, role_id, task_id, now_utc_iso()
                )
            try:
                for rec in removed:
                    _pin_chain.record(
                        self.db,
                        role_id,
                        rec["task_id"],
                        "unpin",
                        pin_id=rec["pin_id"],
                        at=rec["unpinned_at"],
                    )
            except Exception as step_err:
                logger.warning("[TaskBoard] unpin step not written: %s", step_err)

            ports = getattr(self, "ports", None)
            pin_hook = getattr(ports, "on_pin_event", None) if ports else None
            if pin_hook is not None and count > 0:
                try:
                    pin_hook(
                        "unpin",
                        role_id,
                        task_id,
                        {"action": "unpin", "task_id": task_id, "unpinned": count},
                    )
                except Exception:
                    pass

            out: Dict[str, Any] = {
                "success": True,
                "unpinned": count,
                "unpinned_pins": removed,
            }
            if count == 0 and task_id:
                out["note"] = (
                    f"no active pin of role {role_id} on {task_id} — nothing unpinned"
                )
            return out
        except Exception as exc:
            logger.warning("[TaskBoard] unpin() failed: %s", exc)
            return {"success": False, "error": str(exc)}

    def get_pinned_tasks(
        self, role_id: str, limit: int = 5
    ) -> List[Dict[str, Any]]:
        """Return active pins for `role_id` joined with task title/status."""
        try:
            _pin_soft.ensure_unpinned_at(self.db)
            rows = self.db.execute(
                "SELECT p.pin_id, p.role_id, p.task_id, p.context_summary, "
                "p.files_modified, p.next_steps, p.pinned_at, t.title, t.status "
                "FROM task_pins p "
                "LEFT JOIN tasks t ON p.task_id = t.id "
                "WHERE p.role_id = ? AND p.unpinned_at IS NULL "
                "ORDER BY p.pinned_at DESC LIMIT ?",
                (role_id, limit),
            ).fetchall()
            pins = []
            for row in rows:
                is_session = str(row[2] or "").startswith(SESSION_PIN_PREFIX)
                pins.append(
                    {
                        "pin_id": row[0],
                        "role_id": row[1],
                        "task_id": row[2],
                        "context_summary": row[3],
                        "files_modified": json.loads(row[4]) if row[4] else [],
                        "next_steps": row[5],
                        "pinned_at": row[6],
                        "task_title": (
                            f"Session pin for {row[1]}"
                            if is_session
                            else (row[7] or "")
                        ),
                        "task_status": "session" if is_session else (row[8] or "unknown"),
                        **_pin_chain.pin_fields(self.db, row[2]),
                        "kind": "session" if is_session else "task",
                    }
                )
            return pins
        except Exception as exc:
            logger.warning("[TaskBoard] get_pinned_tasks() failed: %s", exc)
            return []

    def restore_pin(self, role_id: str, task_id: str) -> Dict[str, Any]:
        """Restore a soft-unpinned pin, preserving its original `pinned_at`."""
        try:
            with self.db:
                count = _pin_soft.restore(self.db, role_id, task_id)
            out: Dict[str, Any] = {
                "success": True,
                "restored": count,
                "task_id": task_id,
            }
            if count == 0:
                out["note"] = (
                    f"no unpinned pin of role {role_id} on {task_id} — nothing restored"
                )
            return out
        except Exception as exc:
            logger.warning("[TaskBoard] restore_pin() failed: %s", exc)
            return {"success": False, "error": str(exc)}

    def gc_unpinned_pins(self, older_than_days: int = 30) -> Dict[str, Any]:
        """Hard-delete soft-unpinned pins older than `older_than_days`."""
        try:
            cutoff = (
                datetime.now(timezone.utc) - timedelta(days=older_than_days)
            ).isoformat()
            with self.db:
                count = _pin_soft.gc(self.db, cutoff)
            return {"success": True, "deleted": count, "cutoff": cutoff}
        except Exception as exc:
            logger.warning("[TaskBoard] gc_unpinned_pins() failed: %s", exc)
            return {"success": False, "error": str(exc)}
