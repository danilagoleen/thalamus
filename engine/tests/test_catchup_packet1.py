"""Catch-up packet 1: behaviour ported from the host since the extraction.

Adapted from its suites on replaced sessions, query intent, dedup prefetch,
foreign landings, the false-empty mailbox, self-wake and tool hints.
"""

from __future__ import annotations

import json
import os
import subprocess

import pytest

from thalamus.core import role_sessions
from thalamus.core.board import TaskBoard
from thalamus.core.ports import EnginePorts
from thalamus.core.project_base import ProjectBase
from thalamus.mcp import SessionDoor, TaskBoardDoor
from thalamus.modules import MemoryStore, ReflexEngine, ToolDescriptor, WakeDispatcher
from thalamus.modules import wake


@pytest.fixture
def make(tmp_path):
    boards = []

    def build(**ports):
        board = TaskBoard(board_file=tmp_path / "board.db", ports=EnginePorts(**ports))
        boards.append(board)
        return board

    yield build
    for board in boards:
        board.close()


def _task(board, title="Parse calendar dates", **fields):
    return board.add_task(title=title, description="d", project_id="DEMO",
                          created_by=fields.pop("created_by", "A"), **fields)


# --- replaced sessions ---


def test_second_session_replaces_the_first_and_writes_it_one_letter(make):
    board = make()
    door = SessionDoor(board)
    assert door.bind_session(role="Xi", session_id="old", client_type="one")["replaced_sessions"] == []
    again = door.bind_session(role="Xi", session_id="old", client_type="one")
    assert again["replaced_sessions"] == []
    moved = door.bind_session(role="xi", session_id="new", client_type="two")
    assert [r["session_id"] for r in moved["replaced_sessions"]] == ["old"]
    letters = board.db.execute(
        "SELECT target_session, message FROM notifications WHERE ntype = 'session_replaced'"
    ).fetchall()
    assert [r[0] for r in letters] == ["old"] and "stop work" in letters[0][1]
    assert role_sessions.active_session_id(board.db, "Xi") == "new"
    sent = board.notify("Xi", "work", source_role="Devin")["notification_id"]
    row = board.db.execute("SELECT target_session FROM notifications WHERE id = ?", (sent,))
    assert row.fetchone()[0] == "new"


def test_replaced_session_may_not_claim_or_complete(make):
    board = make()
    door, tid = TaskBoardDoor(board), _task(board, result_class="report")
    for sid in ("old", "new"):
        role_sessions.bind_role_session(board, role="Xi", session_id=sid)

    def call(action, sid):
        return door.dispatch({"action": action, "task_id": tid, "role": "Xi", "session_id": sid})

    assert call("claim", "old")["session_replaced"] is True
    assert board.get_task(tid)["status"] == "pending"
    assert call("claim", "new")["success"] is True
    assert call("complete", "old")["session_replaced"] is True
    assert board.get_task(tid)["status"] == "claimed"
    assert call("complete", "new")["success"] is True


def test_the_host_may_name_the_calling_session(make):
    board = make(caller_session_resolver=lambda role: "old")
    tid = _task(board)
    for sid in ("old", "new"):
        role_sessions.bind_role_session(board, role="Xi", session_id=sid)
    assert board.claim_task(tid, agent_name="Xi")["session_replaced"] is True


def test_two_roles_in_one_conversation_do_not_replace_each_other(make):
    board = make()
    first = role_sessions.bind_role_session(board, role="Xi", session_id="s")
    second = role_sessions.bind_role_session(board, role="Eta", session_id="s")
    assert first["session_id"] == "s" and second["session_id"] != "s"
    assert role_sessions.replaced_refusal(board, role="Xi", session_id="s") is None


# --- letters ---


def test_dedupe_key_makes_a_repeat_a_no_op(make):
    door = TaskBoardDoor(make())
    letter = {"action": "notify", "target_role": "B", "source_role": "A", "message": "m",
              "dedupe_key": "k"}
    first, second = door.dispatch(letter), door.dispatch(letter)
    assert second["deduplicated"] is True
    assert first["notification_id"] == second["notification_id"]
    assert door.dispatch({"action": "notifications", "role": "B"})["count"] == 1


def test_a_swallowed_read_is_not_an_empty_mailbox(make, monkeypatch):
    board = make()
    for _ in range(2):
        board.notify("B", "m", source_role="A")
    real, calls = board.get_notifications, []

    def flaky(*a, **k):
        calls.append(1)
        return [] if len(calls) == 1 else real(*a, **k)

    monkeypatch.setattr(board, "get_notifications", flaky)
    out = board.read_inbox_verified("B")
    assert (out["count"], out["shown_unacked"], out["remaining"]) == (2, 2, 0)
    monkeypatch.setattr(board, "get_notifications", lambda *a, **k: [])
    out = board.read_inbox_verified("B")
    assert out["success"] is False and "FALSE-EMPTY" in out["error"]


# --- self-wake ---


def _armed(data_dir, role, pid):
    path = wake.armed_stamp_path(role, data_dir)
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(
        {"role": role, "pid": pid, "conversation_id": "c", "started_at": 1.0}))


def _dead_pid():
    done = subprocess.Popen(["true"])
    done.wait()
    return done.pid


def test_notify_touches_the_signal_and_reports_the_watcher(tmp_path, make):
    ports = {}
    dispatcher = WakeDispatcher(pulse_dir=tmp_path / "pulse")
    board = make(**ports)
    dispatcher.wire_ports(board.ports)
    out = board.notify("Xi", "m", source_role="A")
    assert out["bounced"] is True
    signal = json.loads(wake.inbox_signal_path("Xi", tmp_path).read_text())
    assert signal["role"] == "Xi"

    _armed(tmp_path, "Xi", os.getpid())
    out = board.notify("Xi", "m2", source_role="A")
    assert out["success"] is True and out["self_wake"]["status"] == "armed"
    assert "bounced" not in out

    _armed(tmp_path, "Xi", _dead_pid())
    out = board.notify("Xi", "m3", source_role="A")
    assert out["bounced"] is True and out["self_wake"]["status"] == "dead"


@pytest.mark.parametrize("body", ["{", "[]", '{"role": "Xi"}',
    '{"role": "Eta", "pid": 1, "conversation_id": "c", "started_at": 1}',
    '{"role": "Xi", "pid": 0, "conversation_id": "c", "started_at": 1}'])
def test_a_corrupt_stamp_is_broken_not_missing(tmp_path, body):
    path = wake.armed_stamp_path("Xi", tmp_path)
    assert wake.read_armed_stamp("Xi", tmp_path).status == "missing"
    path.parent.mkdir()
    path.write_text(body)
    stamp = wake.read_armed_stamp("Xi", tmp_path)
    assert stamp.status == "broken" and stamp.error


def test_a_role_name_cannot_leave_the_signal_folder(tmp_path):
    assert wake.touch_inbox_signal("../x", "n", tmp_path) is None
    assert list(tmp_path.iterdir()) == []


# --- search reads a name as a role and as a word ---


@pytest.fixture
def search(make):
    board = make(
        valid_roles_provider=lambda: ["Eta", "Devin", "Alpha"],
        role_alias_provider=lambda token, domain: {"media": "Devin"} if token == "chief" else {},
    )
    ids = {
        "held": _task(board, "Timeline handoff", assigned_to="eTa"),
        "report": _task(board, "Render review", report_to=["ETA"]),
        "code": _task(board, "Render countdown in eta.py", assigned_to="Alpha"),
        "word": _task(board, "Render eta walkthrough on py", assigned_to="Alpha"),
        "media": _task(board, "Episode pacing", assigned_to="Devin", domain="media"),
        "gate": _task(board, "Gate pacing", assigned_to="Devin", domain="harness"),
    }
    names = {v: k for k, v in ids.items()}
    door = TaskBoardDoor(board)

    def run(action, query, **extra):
        key = "title" if action == "precheck_dedup" else "query"
        out = door.dispatch({"action": action, key: query, **extra})
        if not out["success"]:
            return out, None, None
        held = [names[h["task_id"]] for c in out["clusters"]["role_tasks"] for h in c["results"]]
        return out, set(held), {names[h["task_id"]] for h in out["clusters"]["text_matches"]}

    return run


def test_a_bare_name_gets_both_readings(search):
    out, held, text = search("search_fts", "Eta")
    assert held == {"held", "report"} and text == {"code", "word"}
    assert len(out["results"]) == 2


def test_forced_readings_and_identifiers(search):
    assert search("search_fts", "role:eta render")[1:] == ({"report"}, set())
    assert search("search_fts", "word:eta")[1:] == (set(), {"code", "word"})
    assert search("search_fts", "eta.py")[1:] == (set(), {"code"})
    assert "unknown role" in search("search_fts", "role:Nobody")[0]["error"]
    assert search("search_fts", "")[0]["success"] is False


def test_alias_is_limited_to_its_domain(search):
    assert search("search_fts", "role:chief")[1] == {"media"}


def test_role_reading_in_semantic_and_precheck(search):
    out, held, _ = search("search_semantic", "role:Eta")
    assert out["semantic"]["status"] == "role_only" and held == {"held", "report"}
    out, held, _ = search("precheck_dedup", "role:Eta")
    assert out["possible_duplicates"] is None and held == {"held", "report"}


# --- dedup ---


def test_a_child_is_not_a_duplicate_of_its_ancestors_but_of_a_sibling(make):
    board = make()
    door = TaskBoardDoor(board)
    title = "Restore durable branch snapshots safely"
    top = _task(board, "Restore durable branch snapshots simultaneously")
    parent = _task(board, "Restore durable branch snapshots atomically", parent_task_id=top)
    assert board.hard_dedup_check(title)
    assert board.hard_dedup_check(title, parent_task_id="root")
    assert board.hard_dedup_check(title, parent_task_id=parent) == []
    twin = _task(board, "Restore durable branch snapshots periodically", parent_task_id=parent)
    out = door.dispatch({"action": "add", "title": title, "parent_task_id": parent, "role": "A"})
    assert [h["task_id"] for h in out["hard_dedup_hits"]] == [twin]


# --- a commit of another project is landed only on that project's base ---


def _git(repo, *args):
    return subprocess.run(
        ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", *args],
        check=True, capture_output=True, text=True).stdout.strip()


@pytest.mark.parametrize("mode", ["local", "pr"])
@pytest.mark.parametrize("remote", [True, False])
def test_unlanded_commit_ends_done_worktree(tmp_path, make, remote, mode):
    repo, work = tmp_path / "proj", tmp_path / "work"
    _git(tmp_path, "init", "-q", "-b", "main", str(repo))
    _git(repo, "commit", "-q", "--allow-empty", "-m", "c1")
    if remote:
        _git(repo, "remote", "add", "origin", "nowhere")
        _git(repo, "update-ref", "refs/remotes/origin/main", "HEAD")
    _git(repo, "worktree", "add", "-q", "-b", "agent/x", str(work))
    _git(work, "commit", "-q", "--allow-empty", "-m", "c2")
    commit = _git(work, "rev-parse", "HEAD")
    board = make(project_base_resolver=lambda pid: ProjectBase(pid, repo, "main", mode))

    def close():
        tid = _task(board)
        board.claim_task(tid, agent_name="A")
        out = board.complete_task(
            tid, commit, "m", branch="main", worktree_path=str(work), closed_by="A")
        assert out["success"], out
        return out, board.get_task(tid)

    out, task = close()
    assert task["status"] == "done_worktree" and task["branch_name"] == "agent/x"
    assert ("PR flow" if mode == "pr" else "merge_request") in out["landing_note"]

    _git(repo, "merge", "-q", "--ff-only", "agent/x")
    if remote:
        assert close()[1]["status"] == "done_worktree"  # the local base is not origin
        _git(repo, "update-ref", "refs/remotes/origin/main", commit)
    out, task = close()
    assert task["status"] == "done_main" and "landing_note" not in out


# --- tool hints ---


def _catalog():
    return ReflexEngine([ToolDescriptor(
        tool_id="heading_tool", name="heading tool", description="stable heading anchor ids",
        intent_tags=("heading", "anchor", "ids"))])


def test_hints_fill_empty_cards_at_add_and_claim_and_keep_the_authors(make):
    board = make()
    late = _task(board, "stable heading anchor ids")
    _catalog().wire_ports(board.ports)
    assert board.get_task(_task(board, "mint heading anchor ids"))["tool_hints"] == ["heading_tool"]
    own = _task(board, "other heading anchor ids", tool_hints=["mine"])
    assert board.get_task(own)["tool_hints"] == ["mine"]
    for tid in (late, own):
        assert board.claim_task(tid, agent_name="A", bypass_deps=True)["success"]
        board.update_task(tid, status="pending", assigned_to=None)
    assert board.get_task(late)["tool_hints"] == ["heading_tool"]
    assert board.get_task(own)["tool_hints"] == ["mine"]


def test_a_failing_hint_provider_is_named_on_the_card(make):
    def boom(*_):
        raise RuntimeError("catalog")

    board = make(tool_hints_provider=boom, claim_tool_hints_provider=boom)
    tid = _task(board)
    assert "failed at add" in board.get_task(tid)["tool_hints_error"]
    assert board.claim_task(tid, agent_name="A")["success"]
    assert "failed at claim" in board.get_task(tid)["tool_hints_error"]


# --- one-off reports ---


def test_report_body_is_stored_through_the_door(make):
    board = make()
    door, tid = TaskBoardDoor(board), _task(board, result_class="report")
    door.dispatch({"action": "claim", "task_id": tid, "role": "A"})
    out = door.dispatch({"action": "complete", "task_id": tid, "role": "A", "report_body": "text"})
    assert out["success"] is True, out
    assert door.dispatch({"action": "get", "task_id": tid})["report"]["body"] == "text"
    keep = {"action": "update", "task_id": tid, "role": "A", "report_keep": True}
    assert door.dispatch(keep)["success"] is True
    assert door.dispatch({"action": "get", "task_id": tid})["report"]["keep"] is True
    assert door.dispatch({**keep, "report_keep": "yes"})["success"] is False
    assert door.dispatch({**keep, "action": "complete", "report_body": " "})["success"] is False


# --- memory on a board with many roles ---


def test_recall_reaches_a_role_behind_many_other_roles(make):
    db, store = make().db, MemoryStore()
    store.remember(db, role_id="Zeta", content="the gate lesson")
    for n in range(120):
        store.remember(db, role_id="Xi", content=f"gate gate note {n}")
    for n in range(70):
        store.remember(db, role_id="Zeta", content=f"other note {n}")
    found = store.recall(db, "gate", role_id="zeta", limit=1)
    assert [m["content"] for m in found] == ["the gate lesson"]
