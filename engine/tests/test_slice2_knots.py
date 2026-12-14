"""Slice 2 unit tests for Knots 1-3: notify/inbox/pins, update_task, and heartbeat."""

from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone

import pytest

from thalamus.core import clock, pin_chain
from thalamus.core.board_base import TaskBoardBase
from thalamus.core.ports import EnginePorts


def _seed_task(
    board: TaskBoardBase,
    tid: str,
    title: str = "Task",
    *,
    status: str = "pending",
    assigned_to: str | None = None,
    assigned_at: str | None = None,
    parent_task_id: str | None = None,
    extra_fields: dict | None = None,
) -> dict:
    task = {
        "id": tid,
        "title": title,
        "description": "Seeded test task",
        "priority": 2,
        "status": status,
        "phase_type": "build",
        "complexity": "medium",
        "project_id": "DEMO",
        "domain": "architect",
        "assigned_to": assigned_to,
        "assigned_at": assigned_at,
        "created_at": clock.now_utc_iso(),
        "tags": [],
        "dependencies": [],
    }
    if parent_task_id is not None:
        task["parent_task_id"] = parent_task_id
    if extra_fields:
        task.update(extra_fields)
    board._save_task(task)
    return task


class TestKnot1NotifyInboxAndPins:
    def test_notify_fail_closed_and_ports(self, tmp_path):
        signals = []
        wakes = []
        ports = EnginePorts(
            valid_roles_provider=lambda: ["Alpha", "Beta"],
            stamp_letter_hook=lambda db, src: "test-model-1",
            on_notify_signal=lambda payload: signals.append(payload),
            on_wake=lambda target, msg: wakes.append((target, msg)),
        )
        board = TaskBoardBase(board_file=tmp_path / "notify.db", ports=ports)
        try:
            # Missing source/target fails closed
            assert board.notify("Alpha", "hi")["success"] is False
            assert board.notify("", "hi", source_role="Alpha")["success"] is False
            # Unknown target fails closed
            assert board.notify("Ghost", "hi", source_role="Alpha")["success"] is False
            # Self-notify rejected unless allow_self=True
            assert board.notify("alpha", "note", source_role="Alpha")["success"] is False
            self_ok = board.notify("alpha", "self note", source_role="Alpha", allow_self=True)
            assert self_ok["success"] is True and self_ok["target_role"] == "Alpha"

            # Canonicalization + hooks fired
            res = board.notify("beta", "please check", source_role="Alpha", task_id="tb_1")
            assert res["success"] is True
            assert res["target_role"] == "Beta"
            assert len(signals) == 2
            assert wakes[-1] == ("Beta", "please check")

            row = board.db.execute(
                "SELECT sender_model, task_id FROM notifications WHERE id = ?",
                (res["notification_id"],),
            ).fetchone()
            assert row[0] == "test-model-1" and row[1] == "tb_1"
        finally:
            board.close()

    def test_ack_after_read_cursor_and_reopen(self, tmp_path):
        board = TaskBoardBase(board_file=tmp_path / "inbox.db")
        try:
            n1 = board.notify("Beta", "msg 1", source_role="Alpha", ntype="custom")
            n2 = board.notify("Beta", "msg 2", source_role="Alpha", ntype="alert")
            assert n1["success"] and n2["success"]

            # Empty ack before showing refuses loudly
            refused = board.ack_notifications("Beta")
            assert refused["success"] is False and refused["acked"] == 0
            assert refused["remaining_unread"] == 2

            # Show only 1 -> cursor captures only that 1
            shown = board.get_notifications("Beta", limit=1, record_shown=True)
            assert len(shown) == 1
            acked = board.ack_notifications("Beta")
            assert acked["success"] is True and acked["acked"] == 1
            assert acked["scope"] == "last_shown" and acked["remaining_unread"] == 1

            # Second empty ack refuses because cursor was one-shot
            assert board.ack_notifications("Beta")["success"] is False

            # Reopen restores unread count
            reopened = board.reopen_notifications("Beta", [shown[0]["id"]])
            assert reopened["success"] is True and reopened["reopened"] == 1
            assert reopened["remaining_unread"] == 2
        finally:
            board.close()

    def test_g211_mailbox_truth_guards_false_empty(self, tmp_path, monkeypatch):
        board = TaskBoardBase(board_file=tmp_path / "truth.db")
        try:
            # Proven empty inbox
            empty = board.read_inbox_verified("Beta")
            assert empty["success"] is True and empty["unread_total"] == 0

            # Role/session mismatch is explicitly named
            mismatch = board.read_inbox_verified("Beta", session_role="Alpha")
            assert mismatch["session_role"] == "Alpha"
            assert any("different mailboxes" in w for w in mismatch["inbox_warnings"])

            # Persistent false-empty refuses loudly instead of claiming count=0
            board.notify("Beta", "real letter", source_role="Alpha")
            monkeypatch.setattr(board, "get_notifications", lambda *a, **kw: [])
            bad = board.read_inbox_verified("Beta")
            assert bad["success"] is False
            assert "FALSE-EMPTY" in bad["error"]
            assert bad["unread_total"] == 1
        finally:
            board.close()

    def test_pins_identity_soft_delete_restore_gc_and_queue_shield(self, tmp_path):
        pin_events = []
        board = TaskBoardBase(
            board_file=tmp_path / "pins.db",
            ports=EnginePorts(on_pin_event=lambda *a: pin_events.append(a)),
        )
        try:
            for i in range(1, 8):
                _seed_task(board, f"tb_p{i}", f"Pin task {i}")

            # Non-existent task and foreign session pin refused
            assert board.pin("Zeta", "tb_missing")["success"] is False
            assert board.pin("Zeta", "session:Other")["success"] is False
            sess = board.pin("Zeta", "session:Zeta", context_summary="pause")
            assert sess["success"] is True and sess["kind"] == "session"

            # G97: re-pinning active task keeps pin_id and sets replaced=True
            p1 = board.pin("Zeta", "tb_p1", context_summary="v1")
            p1_again = board.pin("Zeta", "tb_p1", context_summary="v2")
            assert p1_again["pin_id"] == p1["pin_id"]
            assert p1_again["replaced"] is True
            assert p1_again["previous_pinned_at"] == p1["pinned_at"]

            # Soft-delete unpin + restore + gc
            unp = board.unpin("Zeta", "tb_p1")
            assert unp["unpinned"] == 1
            assert all(x["task_id"] != "tb_p1" for x in board.get_pinned_tasks("Zeta"))
            rest = board.restore_pin("Zeta", "tb_p1")
            assert rest["restored"] == 1
            assert any(x["task_id"] == "tb_p1" for x in board.get_pinned_tasks("Zeta"))

            # Queue chain shield: link tb_p1 -> tb_p2 so tb_p1 survives cap eviction
            board.link_tasks("tb_p1", "tb_p2", "next_after", created_by="Zeta")
            for tid in ("tb_p2", "tb_p3", "tb_p4", "tb_p5", "tb_p6", "tb_p7"):
                board.pin("Zeta", tid, context_summary=tid)
            active_ids = {p["task_id"] for p in board.get_pinned_tasks("Zeta", limit=10)}
            assert "tb_p1" in active_ids  # shielded by next_after chain
            assert "tb_p2" in active_ids
            assert len(pin_chain.steps(board.db, "Zeta")) >= 8
            assert len(pin_events) >= 7

            # GC removes old unpinned rows
            board.unpin("Zeta", "tb_p7")
            old_ts = (datetime.now(timezone.utc) - timedelta(days=40)).isoformat()
            board.db.execute(
                "UPDATE task_pins SET unpinned_at = ? WHERE task_id = 'tb_p7'", (old_ts,)
            )
            board.db.commit()
            gc_res = board.gc_unpinned_pins(older_than_days=30)
            assert gc_res["success"] is True and gc_res["deleted"] >= 1
        finally:
            board.close()


class TestKnot2UpdateTask:
    def test_update_lifecycle_guards_g68_g71_ownership_and_cycles(self, tmp_path):
        done_hooks = []
        settled = []
        updated_events = []
        ports = EnginePorts(
            on_done_main_hooks=lambda tid: done_hooks.append(tid),
            on_settle_qa_children=lambda tid, reason: settled.append((tid, reason)),
            on_board_updated=lambda ev: updated_events.append(ev),
        )
        board = TaskBoardBase(board_file=tmp_path / "update.db", ports=ports)
        try:
            _seed_task(board, "tb_a", "Task A", status="pending")
            _seed_task(board, "tb_b", "Task B", status="pending", parent_task_id="tb_a")

            # Illegal transition pending -> done_main blocked
            assert board.update_task("tb_a", status="done_main") is False

            # Valid transition pending -> claimed + G68 drops bogus field cleanly
            assert board.update_task(
                "tb_a",
                status="claimed",
                assigned_to="Zeta",
                execution_mode="ralph",
                proof_mode="auto",
                unknown_field="dropped",
            ) is True
            t = board.get_task("tb_a")
            assert t["status"] == "claimed"
            assert t["execution_mode"] == "solo"
            assert t["proof_mode"] == "pipeline"
            assert "unknown_field" not in t
            assert len(board.get_task_history("tb_a")) == 1

            # Proof value in execution_mode raises ValueError
            with pytest.raises(ValueError, match="PROOF axis"):
                board.update_task("tb_a", execution_mode="manual")

            # G71 XML call leak raises ValueError unless allow_markup=True
            with pytest.raises(ValueError, match="tail of your own tool call"):
                board.update_task("tb_a", description='foo\n<parameter name="priority">1')
            assert board.update_task(
                "tb_a", description='foo\n<parameter name="priority">1', allow_markup=True
            ) is True

            # Ownership guard blocks non-owner reassignment while claimed
            assert board.update_task(
                "tb_a", assigned_to="Other", _history_agent_name="Other"
            ) is False

            # Parent cycle guard rejects self-parent and indirect cycle A -> B -> A
            assert board.update_task("tb_a", parent_task_id="tb_a") is False
            assert board.update_task("tb_a", parent_task_id="tb_b") is False

            # done_worktree blocked without commit_hash, allowed with commit_hash
            assert board.update_task("tb_a", status="done_worktree") is False
            assert board.update_task("tb_a", status="done_worktree", commit_hash="abc1234") is True

            # done_main triggers on_done_main_hooks
            assert board.update_task("tb_a", status="done_main") is True
            assert done_hooks == ["tb_a"]

            # cancelled triggers on_settle_qa_children
            assert board.update_task("tb_b", status="cancelled") is True
            assert len(settled) == 1 and settled[0][0] == "tb_b"

            # remove_task cleans up row + cache
            assert board.remove_task("tb_b") is True
            assert board.get_task("tb_b") is None
            assert "removed" in updated_events
        finally:
            board.close()


class TestKnot3Heartbeat:
    def test_heartbeat_active_nudge_cooldown_session_and_escalation(self, tmp_path):
        wakes = []
        session_map: dict[str, float] = {}
        ports = EnginePorts(
            liveness_provider=lambda: dict(session_map),
            captain_resolver=lambda role: ["Captain"] if role == "Worker" else [],
            on_wake=lambda target, msg: wakes.append((target, msg)),
            session_prefix="thalamus-",
        )
        board = TaskBoardBase(board_file=tmp_path / "hb.db", ports=ports)
        try:
            # 1. Fresh claimed task -> skipped as active
            _seed_task(
                board,
                "tb_fresh",
                "Fresh work",
                status="claimed",
                assigned_to="Fast",
                assigned_at=clock.now_utc_iso(),
            )
            # 2. Stale claimed task (45 min ago, no session) -> nudged
            old_iso = (datetime.now(timezone.utc) - timedelta(minutes=45)).isoformat()
            _seed_task(
                board,
                "tb_idle",
                "Stalled work",
                status="claimed",
                assigned_to="Worker",
                assigned_at=old_iso,
            )

            hb1 = board.heartbeat(idle_threshold_min=30, nudge_cooldown_min=10, max_escalation_nudges=2)
            assert hb1["success"] is True and hb1["scanned"] == 2
            assert [n["task_id"] for n in hb1["nudged"]] == ["tb_idle"]
            assert [s["task_id"] for s in hb1["skipped"]] == ["tb_fresh"]
            assert len(wakes) == 1 and wakes[0][0] == "Worker"

            # Verify notification stored exact task_id
            row = board.db.execute(
                "SELECT task_id FROM notifications WHERE source_role = '_heartbeat' AND target_role = 'Worker'"
            ).fetchone()
            assert row is not None and row[0] == "tb_idle"

            # 3. Immediate re-run -> skipped by cooldown
            hb2 = board.heartbeat(idle_threshold_min=30, nudge_cooldown_min=10, max_escalation_nudges=2)
            assert any(
                s["task_id"] == "tb_idle" and s["reason"] == "cooldown"
                for s in hb2["skipped"]
            )

            # 4. Active session suppresses nudge even when task elapsed > threshold
            session_map["thalamus-Worker"] = time.time() - 60  # active 1 min ago
            hb3 = board.heartbeat(idle_threshold_min=30, nudge_cooldown_min=0, max_escalation_nudges=2)
            assert any(
                s["task_id"] == "tb_idle" and "session_active" in s["reason"]
                for s in hb3["skipped"]
            )

            # 5. Stale session -> second nudge, then third run escalates to Captain
            session_map["thalamus-Worker"] = time.time() - 3600
            hb4 = board.heartbeat(idle_threshold_min=30, nudge_cooldown_min=0, max_escalation_nudges=2)
            assert len(hb4["nudged"]) == 1 and hb4["nudged"][0]["nudge_count"] == 2

            hb5 = board.heartbeat(idle_threshold_min=30, nudge_cooldown_min=0, max_escalation_nudges=2)
            assert len(hb5["escalated"]) == 1
            assert hb5["escalated"][0]["escalated_to"] == ["Captain"]
            cap_inbox = board.get_notifications("Captain")
            assert len(cap_inbox) == 1 and "HEARTBEAT ESCALATION" in cap_inbox[0]["message"]
        finally:
            board.close()
