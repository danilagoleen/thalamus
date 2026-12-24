"""Every door action is executed on a real board.

The five slice suites never called most of them, so seven raised unnoticed.
A new action without a call here fails `test_every_action_is_called`.
"""

from __future__ import annotations

import json

import pytest

from thalamus.core.board import TaskBoard
from thalamus.core.ports import EnginePorts
from thalamus.mcp import TaskBoardDoor, ThalamusMcpServer
from thalamus.modules import ThalamusModuleBundle


@pytest.fixture
def door(tmp_path):
    bundle = ThalamusModuleBundle.default_portable()
    ports, holder = EnginePorts(), []
    bundle.wire_into(ports, db_getter=lambda: holder[0].db)
    board = TaskBoard(board_file=tmp_path / "board.db", ports=ports)
    holder.append(board)
    yield TaskBoardDoor(board, bundle=bundle)
    board.close()


def _add(door, title, **fields):
    out = door.dispatch({"action": "add", "title": title, "project_id": "DEMO", "role": "A", **fields})
    assert out["success"], out
    return out["task_id"]


def test_every_action_is_called(door):
    called = set()

    def call(action, **args):
        called.add(action)
        out = door.dispatch({"action": action, **args})
        assert out["success"] is True, (action, out)
        return out

    root = call("add", title="Parse calendar dates", project_id="DEMO", role="A")["task_id"]
    kid = _add(door, "Render widgets on canvas", parent_task_id=root)
    assert call("get", task_id=root)["task"]["id"] == root
    assert call("list", project_id="demo", limit=1)["total"] == 2
    assert call("summary")["total"] == 2
    assert [t["id"] for t in call("get_subtasks", task_id=root)["subtasks"]] == [kid]
    assert [t["id"] for t in call("get_ancestors", task_id=kid)["ancestors"]] == [root]
    assert call("get_tree", project_id="DEMO")["tree"]["edges"] == [{"parent": root, "child": kid}]
    assert call("link_tasks", source_id=root, target_id=kid, predicate="related_to")["created"]
    assert len(call("get_edges", task_id=root)["edges"]) == 1
    exported = call("roadmap_export", root_task_id=root)["content"]
    assert kid in exported
    assert call("roadmap_import", md_content=exported, root_task_id=root)["created"] == 0
    assert call("search_fts", query="calendar")["results"][0]["task_id"] == root
    assert call("search_semantic", query="calendar dates")["results"][0]["task_id"] == root
    found = call("precheck_dedup", title="Parse calendar dates")["possible_duplicates"]
    assert found["tasks"][0]["task_id"] == root
    door.board.db.execute("DELETE FROM tasks_fts")
    assert call("backfill_fts")["indexed"] == 2

    letter = call("notify", target_role="B", source_role="A", message="hi")["notification_id"]
    assert call("notifications", role="B")["count"] == 1
    assert call("ack_notifications", role="B")["acked"] == 1
    assert call("reopen_notifications", role="B", notification_ids=[letter])["reopened"] == 1

    call("pin", role="A", task_id=root, context_summary="s")
    assert call("unpin", role="A", task_id=root)["unpinned"] == 1
    assert call("restore_pin", role="A", task_id=root)["restored"] == 1

    call("claim", task_id=root, role="A")
    assert call("active_agents")["count"] == 1
    call("heartbeat")
    call("release", task_id=root)
    call("update", task_id=root, result_class="report")
    call("complete", task_id=root, role="A", q1_bugs="one")
    call("debrief", task_id=root, role="A", q3_idea="two")
    assert "two" in json.dumps(call("debriefs", task_id=root)["debriefs"])
    call("remove", task_id=kid)
    call("manifest")

    memory = call("remember", role="A", content="a lesson")["memory_id"]
    call("recall", role="A", query="lesson")
    call("forget", role="A", memory_id=memory, reason="done")
    call("roles_list")
    call("role_card", role="A")
    call("discover_tools", query="x")
    call("reflex_stats")
    call("workplace_issue", task_id=root, role="A", worktree_path="/w")
    call("workplace_list")
    call("workplace_gate", task_id=root)
    call("workplace_settle", task_id=root)
    call("client_layouts")
    called.add("admit_tool")
    refused = door.dispatch({"action": "admit_tool", "tool_id": "none"})
    assert refused["success"] is False and "catalog" in refused["error"]

    assert called == set(door.all_actions)


def test_add_keeps_every_field_the_board_accepts(door):
    tid = _add(
        door, "Field check", completion_contract=["receipt:x"], domain="engine",
        result_class="report", allowed_paths=["a.py"],
    )
    task = door.board.get_task(tid)
    assert task["completion_contract"] == ["receipt:x"]
    assert (task["domain"], task["result_class"], task["allowed_paths"]) == (
        "engine", "report", ["a.py"])


def test_link_tasks_names_a_wrong_predicate(door):
    a, b = _add(door, "Parse dates"), _add(door, "Render widgets")
    out = door.dispatch({"action": "link_tasks", "source_id": a, "target_id": b, "predicate": "nope"})
    assert out["success"] is False and "nope" in out["error"]


def test_unpin_without_a_target_keeps_every_pin(door):
    pins = [
        door.dispatch({"action": "pin", "role": "A", "task_id": _add(door, title), "context_summary": "s"})
        for title in ("Parse dates", "Render widgets")
    ]
    assert door.dispatch({"action": "unpin", "role": "A"})["success"] is False
    assert door.dispatch({"action": "unpin", "role": "A", "pin_id": "pin_x"})["success"] is False
    assert len(door.board.get_pinned_tasks("A")) == 2
    one = door.dispatch({"action": "unpin", "role": "A", "pin_id": pins[0]["pin_id"]})
    assert one["unpinned"] == 1
    assert door.dispatch({"action": "unpin", "role": "A", "all": True})["unpinned"] == 1


def test_ack_by_kind_leaves_other_letters_unread(door):
    for kind in ("custom", "merge_conflict"):
        door.dispatch({"action": "notify", "target_role": "B", "source_role": "A",
                       "message": kind, "ntype": kind})
    door.dispatch({"action": "notifications", "role": "B"})
    door.dispatch({"action": "ack_notifications", "role": "B", "kind": "custom"})
    left = door.dispatch({"action": "notifications", "role": "B"})["notifications"]
    assert [n["ntype"] for n in left] == ["merge_conflict"]


def test_a_raising_action_answers_and_the_server_lives(door):
    server = ThalamusMcpServer(door.board, bundle=door.bundle)
    server.door._core_handlers["summary"] = lambda _a: 1 / 0
    call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": {"name": "thalamus_task_board", "arguments": {"action": "summary"}}}
    result = server.handle_message(call)["result"]
    assert result["isError"] is True and "ZeroDivisionError" in result["content"][0]["text"]
    assert server.handle_message({"jsonrpc": "2.0", "id": 2, "method": "ping"})["result"] == {}
