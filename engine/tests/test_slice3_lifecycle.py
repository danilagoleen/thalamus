"""Slice 3 unit tests for Knots 4-6: `add_task`, `claim_task`, `complete_task`, and `TaskBoard`."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import pytest

from thalamus.core.board import TaskBoard
from thalamus.core.ports import EnginePorts


@pytest.fixture
def board(tmp_path):
    b = TaskBoard(board_file=tmp_path / "slice3.db")
    try:
        yield b
    finally:
        b.close()


# ---------------------------------------------------------------------------
# Knot 5: add_task
# ---------------------------------------------------------------------------


def test_add_task_lineage_inheritance_explicit_root_and_tool_hints_seam(tmp_path):
    provider_calls = []

    def tool_hints_provider(brd, payload, parent_hints):
        provider_calls.append((payload["title"], list(parent_hints)))
        return list(dict.fromkeys(list(payload.get("tool_hints") or []) + parent_hints + ["reflex_tool"]))

    b = TaskBoard(
        board_file=tmp_path / "hints.db",
        ports=EnginePorts(tool_hints_provider=tool_hints_provider),
    )
    try:
        root_id = b.add_task(
            title="Root epic",
            project_id="DEMO",
            domain="engine",
            created_by="worker_1",
            parent_task_id="",
            execution_mode="solo",
            proof_mode="manual",
            tool_hints=["base_tool"],
            report_to=["lead_1"],
        )
        root = b.get_task(root_id)
        assert root["parent_task_id"] == ""
        assert root["tool_hints"] == ["base_tool", "reflex_tool"]
        assert root["report_to"] == ["lead_1"]

        # Claim root, then add a child without parent_task_id -> auto-inherits!
        assert b.claim_task(root_id, role="worker_1", agent_type="claude_code")["success"]
        child_id = b.add_task(
            title="Auto-parented child",
            created_by="worker_1",
        )
        child = b.get_task(child_id)
        assert child["parent_task_id"] == root_id
        assert child["project_id"] == "DEMO"
        assert child["domain"] == "engine"
        assert child["report_to"] == ["lead_1"]
        assert "base_tool" in child["tool_hints"]
        assert "reflex_tool" in child["tool_hints"]
        assert len(provider_calls) == 2

        # Explicit root ignores active claim
        unrelated_id = b.add_task(
            title="Explicit root while claimed",
            project_id="OTHER",
            created_by="worker_1",
            parent_task_id="none",
        )
        unrelated = b.get_task(unrelated_id)
        assert unrelated["parent_task_id"] == ""
        assert unrelated["project_id"] == "OTHER"
    finally:
        b.close()


def test_add_task_guards_g71_mode_result_class_and_mcp_project(board):
    with pytest.raises(ValueError, match="tail of your own tool call"):
        board.add_task(title='Bad <parameter name="x">leak', project_id="P")

    with pytest.raises(ValueError, match="PROOF axis"):
        board.add_task(title="Bad mode", project_id="P", execution_mode="manual")

    with pytest.raises(ValueError, match="Invalid result_class"):
        board.add_task(title="Bad class", project_id="P", result_class="invalid_kind")

    with pytest.raises(ValueError, match="project_id required"):
        board.add_task(title="No project via mcp", source="mcp")

    with pytest.raises(ValueError, match="does not name an existing task"):
        board.add_task(title="Ghost parent", project_id="P", parent_task_id="tb_missing_999")


# ---------------------------------------------------------------------------
# Knot 4: claim_task + queue + cancel
# ---------------------------------------------------------------------------


def test_claim_task_idempotent_own_stack_and_dependency_gate(board):
    dep_id = board.add_task(title="Prerequisite", project_id="P", created_by="dev")
    main_id = board.add_task(
        title="Dependent task",
        project_id="P",
        created_by="dev",
        dependencies=[dep_id],
        dependency_mode="all",
        parent_task_id="",
    )

    # Blocked by unfinished dependency
    blocked = board.claim_task(main_id, role="dev", agent_type="claude_code")
    assert blocked["success"] is False
    assert "unfinished dependencies" in blocked["error"]

    # Bypass without reason refused; bypass with reason succeeds
    no_reason = board.claim_task(
        main_id, role="dev", agent_type="claude_code", bypass_deps=True
    )
    assert no_reason["success"] is False
    assert "requires bypass_reason" in no_reason["error"]

    ok = board.claim_task(
        main_id,
        role="dev",
        agent_type="claude_code",
        bypass_deps="urgent unblock",
    )
    assert ok["success"] is True

    # Idempotent re-claim of own held task returns already_yours=True
    again = board.claim_task(main_id, role="dev", agent_type="claude_code")
    assert again["success"] is True
    assert again["already_yours"] is True

    # Unrelated task blocked by single-claim stack guard
    other_id = board.add_task(
        title="Unrelated", project_id="P", created_by="dev", parent_task_id=""
    )
    refused = board.claim_task(other_id, role="dev", agent_type="claude_code")
    assert refused["success"] is False
    assert refused["active_task_id"] == main_id

    # Descendant child CAN be claimed while parent is active
    child_id = board.add_task(
        title="Child fix", project_id="P", created_by="dev", parent_task_id=main_id
    )
    child_ok = board.claim_task(child_id, role="dev", agent_type="claude_code")
    assert child_ok["success"] is True


def test_claim_task_tool_guard_role_guard_auto_unpin_and_qa_dispatch_seam(tmp_path):
    qa_dispatched = []

    def resolve_role(role):
        if role and role not in {"coder", "qa_bot"}:
            raise ValueError(f"Unknown callsign {role!r}")
        return role

    def qa_dispatch(brd, tid, task, agent_name):
        qa_dispatched.append((tid, agent_name))
        return {"qa_prep_task_id": "tb_qa_stub_1"}

    b = TaskBoard(
        board_file=tmp_path / "claim_seams.db",
        ports=EnginePorts(resolve_role_hook=resolve_role, on_qa_dispatch=qa_dispatch),
    )
    try:
        tid = b.add_task(
            title="Fleet build task",
            project_id="P",
            execution_mode="fleet",
            allowed_tools=["claude_code"],
            created_by="coder",
        )
        # Pin before claim -> claim should auto-unpin
        b.pin("coder", tid, context_summary="pinned work")
        assert len(b.get_pinned_tasks("coder")) == 1

        # Invalid callsign fails loud
        bad_role = b.claim_task(tid, role="intruder", agent_type="claude_code")
        assert bad_role["success"] is False
        assert "Callsign guard" in bad_role["error"]

        # Disallowed tool_type fails loud
        bad_tool = b.claim_task(tid, role="coder", agent_type="cursor")
        assert bad_tool["success"] is False
        assert bad_tool["tool_isolation_rejected"] is True

        # Valid claim triggers qa_dispatch seam and auto-unpins
        res = b.claim_task(tid, role="coder", agent_type="claude_code")
        assert res["success"] is True
        assert res["qa_prep_task_id"] == "tb_qa_stub_1"
        assert qa_dispatched == [(tid, "coder")]
        assert b.get_pinned_tasks("coder") == []
    finally:
        b.close()


def test_queue_next_task_project_resolution_and_cancel(board):
    # Goal task is skipped by get_next_task
    board.add_task(title="Goal epic", priority=1, tags=["goal"], project_id="AlphaProj")
    # Future capsule task is skipped by get_next_task
    cap_id = board.add_task(title="Future capsule", priority=1, project_id="AlphaProj")
    future_iso = (datetime.now(timezone.utc) + timedelta(days=5)).isoformat()
    board.update_task(cap_id, capsule={"reveal_at": future_iso})
    # Eligible task
    ready_id = board.add_task(title="Ready work", priority=2, project_id="AlphaProj")

    nxt = board.get_next_task()
    assert nxt is not None
    assert nxt["id"] == ready_id

    assert board.resolve_project_id("alphaproj")["resolved"] == "AlphaProj"
    assert board.resolve_project_id("Alpha")["resolved"] == "AlphaProj"
    assert board.cancel_task(ready_id, reason="no longer needed") is True
    assert board.get_task(ready_id)["status"] == "cancelled"


# ---------------------------------------------------------------------------
# Knot 6: complete_task (G173 explicit session_id + guards + debrief gate)
# ---------------------------------------------------------------------------


def test_complete_task_double_close_retry_debrief_and_worktree_commit_guard(board):
    tid = board.add_task(
        title="Worktree feature",
        project_id="P",
        execution_mode="solo",
        proof_mode="manual",
        created_by="dev",
    )
    assert board.claim_task(tid, role="dev", agent_type="claude_code")["success"]

    # done_worktree without commit_hash is refused
    no_commit = board.complete_task(tid, branch="feat/no-commit", closed_by="dev")
    assert no_commit["success"] is False
    assert no_commit["closed"] is False
    assert "without commit_hash" in no_commit["error"]

    # With commit_hash -> done_worktree
    done = board.complete_task(
        tid,
        commit_hash="11223344",
        commit_message="feat: real work",
        branch="feat/real",
        closed_by="dev",
    )
    assert done["success"] is True
    assert done["status"] == "done_worktree"
    assert done["commit_created"] is True

    # Repeat complete returns commit_created=False and persists retry debrief!
    retry = board.complete_task(
        tid,
        commit_hash="11223344",
        branch="feat/real",
        closed_by="dev",
        q1_bugs="found edge case on retry",
    )
    assert retry["success"] is True
    assert retry["commit_created"] is False
    assert retry["debrief_saved"] is True
    saved = board.get_task(tid)
    assert saved["debrief"]["q1"] == "found edge case on retry"
    assert saved["debrief"]["provided_on_retry"] is True


def test_complete_task_debrief_gate_and_g173_explicit_session_id(tmp_path):
    exhaustion_calls = []

    def exhaustion_hook(role, session_id):
        exhaustion_calls.append((role, session_id))
        return {"tasks_completed": 15, "threshold": 15, "session_id": session_id}

    b = TaskBoard(
        board_file=tmp_path / "debrief_gate.db",
        ports=EnginePorts(on_exhaustion_check=exhaustion_hook),
    )
    try:
        # Complete 6 tasks for role "dev" without debrief answers:
        # #3 (1st due) -> allowed, sets debrief_requested=True, missed=1
        # #6 (2nd consecutive due) -> REFUSED by MARKER_DEBRIEF_GATE before mutation!
        for idx in range(1, 6):
            tid = b.add_task(
                title=f"Task {idx}",
                project_id="P",
                result_class="out_of_tree",
                execution_mode="solo",
                created_by="dev",
                parent_task_id="",
            )
            assert b.claim_task(tid, role="dev", agent_type="claude_code")["success"]
            res = b.complete_task(
                tid,
                branch="main",
                closed_by="dev",
                session_id=f"sess-{idx}",
            )
            assert res["success"] is True
            assert res["exhaustion_warning"]["session_id"] == f"sess-{idx}"
            if idx == 3:
                assert res["debrief_requested"] is True
                assert res["debrief_missed_count"] == 1

        tid6 = b.add_task(
            title="Task 6 overdue",
            project_id="P",
            result_class="out_of_tree",
            execution_mode="solo",
            created_by="dev",
            parent_task_id="",
        )
        assert b.claim_task(tid6, role="dev", agent_type="claude_code")["success"]
        refused = b.complete_task(tid6, branch="main", closed_by="dev", session_id="sess-6")
        assert refused["success"] is False
        assert refused["closed"] is False
        assert refused["debrief_required"] is True
        # Task must remain untouched (`claimed`) on gate refusal
        assert b.get_task(tid6)["status"] == "claimed"

        # Providing q2_worked clears the gate and closes the task
        cleared = b.complete_task(
            tid6,
            branch="main",
            closed_by="dev",
            q2_worked="clean seam",
            session_id="sess-6",
        )
        assert cleared["success"] is True
        assert cleared["debrief_saved"] is True
        assert ("dev", "sess-6") in exhaustion_calls
    finally:
        b.close()


def test_complete_task_qa_auto_route_and_closure_proof_validation(tmp_path):
    b = TaskBoard(
        board_file=tmp_path / "qa_route.db",
        ports=EnginePorts(on_qa_auto_route=lambda brd, tid, task: "qa_verifier"),
    )
    try:
        tid = b.add_task(
            title="Protocol fleet task",
            project_id="P",
            execution_mode="fleet",
            proof_mode="manual",
            require_closure_proof=True,
            closure_tests=["pytest"],
            created_by="coder",
        )
        assert b.claim_task(tid, role="coder", agent_type="claude_code")["success"]

        # Failing test in closure_proof is rejected
        bad = b.complete_task(
            tid,
            commit_hash="deadbeef",
            branch="feat/qa",
            closed_by="coder",
            closure_proof={"commit_hash": "deadbeef", "tests": [{"name": "t1", "passed": False}]},
        )
        assert bad["success"] is False
        assert "must pass" in bad["error"]

        # Passing closure_proof closes and auto-routes to need_qa + notifies qa_verifier
        good = b.complete_task(
            tid,
            commit_hash="deadbeef",
            branch="feat/qa",
            closed_by="coder",
            closure_proof={"commit_hash": "deadbeef", "tests": [{"name": "t1", "passed": True}]},
        )
        assert good["success"] is True
        assert good["status"] == "need_qa"
        inbox = b.read_inbox_verified("qa_verifier")
        assert inbox["count"] == 1
        assert tid in inbox["notifications"][0]["message"]
    finally:
        b.close()
