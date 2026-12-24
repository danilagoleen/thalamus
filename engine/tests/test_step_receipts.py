"""Step receipt gate: adapted from the host's four receipt suites.

Receipts and the common kinds list lie beside the board's DB, a project's own
kinds in its repo as landed on the base branch.
"""

from __future__ import annotations

import hashlib
import json
import subprocess

import pytest

from thalamus.core import step_receipts as sr
from thalamus.core.board import TaskBoard
from thalamus.core.ports import EnginePorts
from thalamus.core.project_base import ProjectBase
from thalamus.mcp import TaskBoardDoor

SHA = {"field": "artifact_sha256", "sha_of_artifact": True}


def _kind(name):
    return {"tool": f"{name}_tool", "how": f"Run {name}.",
            "receipt": "data/step_receipts/{task_id}/{kind}.json",
            "checks": [{"field": "verdict", "equals": "pass"}, SHA]}


def _write_kinds(folder, *names):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / sr.REGISTRY_NAME).write_text(json.dumps({"kinds": {n: _kind(n) for n in names}}))


def _git(repo, *args):
    subprocess.run(
        ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", *args],
        check=True, capture_output=True,
    )


class World:
    def __init__(self, tmp_path):
        self.tmp = tmp_path
        self.data = tmp_path / "home" / "data"
        _write_kinds(self.data, "seam", "notes")
        self.project = tmp_path / "proj"
        _write_kinds(self.project / "data", "pose")
        _git(tmp_path, "init", "-q", "-b", "main", str(self.project))
        self.land()

        def resolve(project_id):
            if project_id == "PROJ":
                return ProjectBase("PROJ", self.project)
            if project_id == "BAD":
                raise ValueError("unknown project")
            return None

        self.resolve = resolve
        self.board = TaskBoard(
            board_file=self.data / "board.db", ports=EnginePorts(project_base_resolver=resolve)
        )
        self.door = TaskBoardDoor(self.board)

    def land(self):
        _git(self.project, "add", "-A")
        _git(self.project, "commit", "-qm", "c")

    def file(self, name="show.xml", body=b"<seq/>"):
        path = self.tmp / "out" / name
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(body)
        return path

    def receipt(self, tid, kind, path, *, verdict="pass", sha=None, owner=None):
        target = self.data / "step_receipts" / tid / f"{kind}.json"
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps({
            "kind": kind, "task_id": owner or tid, "verdict": verdict,
            "artifact_sha256": sha or hashlib.sha256(path.read_bytes()).hexdigest(),
        }))

    def step(self, *contract, project="DEMO", **fields):
        n = len(self.board.tasks)
        return self.board.add_task(
            title=f"step {n}", description="d", project_id=project, created_by="A",
            completion_contract=list(contract), result_class="report", **fields)

    def refusal(self, tid):
        return sr.board_refusal(self.board, self.board.get_task(tid))


@pytest.fixture
def world(tmp_path):
    w = World(tmp_path)
    yield w
    w.board.close()


def test_no_receipt_names_kind_tool_and_the_path_beside_the_board(world):
    tid = world.step("receipt:seam", f"artifact:{world.file()}")
    msg = world.refusal(tid)
    assert "seam_tool" in msg
    assert str(world.data / "step_receipts" / tid / "seam.json") in msg


def test_valid_receipt_passes(world):
    path = world.file()
    tid = world.step("receipt:seam", f"artifact:{path}")
    world.receipt(tid, "seam", path)
    assert world.refusal(tid) is None


@pytest.mark.parametrize(("bad", "text"), [
    ({"verdict": "fail"}, "field 'verdict'"),
    ({"sha": "0" * 64}, "does not match the artifact sha256"),
    ({"owner": "tb_other"}, "belongs to tb_other/seam"),
])
def test_bad_receipt_is_refused_by_its_reason(world, bad, text):
    path = world.file()
    tid = world.step("receipt:seam", f"artifact:{path}")
    world.receipt(tid, "seam", path, **bad)
    assert text in world.refusal(tid)


def test_missing_artifact_unregistered_kind_and_no_artifact_line(world):
    path = world.file()
    tid = world.step("receipt:seam", f"artifact:{path}")
    world.receipt(tid, "seam", path)
    path.unlink()
    assert "not on disk" in world.refusal(tid)
    assert "not registered" in world.refusal(world.step("receipt:nope"))
    bare = world.step("receipt:seam")
    world.receipt(bare, "seam", world.file())
    assert "declares no artifact" in world.refusal(bare)


def test_each_kind_is_checked_against_its_own_file(world):
    xml, notes = world.file(), world.file("notes.json", b"{}")
    tid = world.step("receipt:seam", "receipt:notes", f"artifact:{xml}", f"artifact:notes={notes}")
    world.receipt(tid, "seam", xml)
    world.receipt(tid, "notes", notes)
    assert world.refusal(tid) is None
    world.receipt(tid, "notes", xml)
    msg = world.refusal(tid)
    assert "'notes' refused" in msg and str(notes) in msg


def test_repeated_and_unknown_per_kind_lines_are_refused(world):
    path = world.file()
    twice = world.step("receipt:seam", f"artifact:seam={path}", "artifact:seam=/b")
    assert "twice" in world.refusal(twice)
    unknown = world.step("receipt:seam", f"artifact:nope={path}")
    assert "'nope', which is not registered" in world.refusal(unknown)


def test_relative_artifact_is_found_from_the_folder_that_holds_data(world):
    path = world.data.parent / "out" / "a=b" / "s.xml"
    path.parent.mkdir(parents=True)
    path.write_bytes(b"x")
    tid = world.step("receipt:seam", "artifact:out/a=b/s.xml")
    world.receipt(tid, "seam", path)
    assert world.refusal(tid) is None


def test_parent_waits_for_open_and_unproven_steps_only(world):
    parent = world.step()
    path = world.file()
    world.step("plain words", parent_task_id=parent)
    assert world.refusal(parent) is None
    kid = world.step("receipt:seam", f"artifact:{path}", parent_task_id=parent)
    assert f"step {kid} is still open" in world.refusal(parent)
    world.board.claim_task(kid, agent_name="A")
    world.board.update_task(kid, status="done_main")
    assert "needs receipt 'seam'" in world.refusal(parent)
    world.receipt(kid, "seam", path)
    assert world.refusal(parent) is None


def test_project_kind_counts_only_when_landed(world):
    path = world.file()
    tid = world.step("receipt:pose", f"artifact:{path}", project="PROJ")
    world.receipt(tid, "pose", path)
    assert world.refusal(tid) is None
    late = world.step("receipt:late", f"artifact:{path}", project="PROJ")
    world.receipt(late, "late", path)
    _write_kinds(world.project / "data", "pose", "late")
    msg = world.refusal(late)
    assert "not registered" in msg and str(world.project / "data") in msg
    world.land()
    assert world.refusal(late) is None


def test_project_kind_is_invisible_elsewhere_and_may_not_shadow(world):
    assert "not registered" in world.refusal(world.step("receipt:pose"))
    _write_kinds(world.project / "data", "seam")
    world.land()
    assert "in both" in world.refusal(world.step("receipt:notes", project="PROJ"))


def test_broken_lists_and_unknown_project_refuse_only_declaring_tasks(world):
    assert "unknown project" in world.refusal(world.step("receipt:seam", project="BAD"))
    assert world.refusal(world.step("plain", project="BAD")) is None
    (world.data / sr.REGISTRY_NAME).write_text("{")
    assert "registry unreadable" in world.refusal(world.step("receipt:seam"))


ROADS = {
    "complete": lambda w, t: w.door.dispatch({"action": "complete", "task_id": t, "role": "A"}),
    "update": lambda w, t: w.door.dispatch({"action": "update", "task_id": t, "status": "done_main"}),
    "update-done": lambda w, t: w.door.dispatch({"action": "update", "task_id": t, "status": "done"}),
}


@pytest.mark.parametrize("road", ROADS)
def test_every_close_road_asks_for_the_receipt(world, road):
    path = world.file()
    tid = world.step("receipt:seam", f"artifact:{path}")
    world.board.claim_task(tid, agent_name="A")
    out = ROADS[road](world, tid)
    assert out["success"] is False and "needs receipt 'seam'" in out["error"]
    assert world.board.get_task(tid)["status"] == "claimed"
    world.receipt(tid, "seam", path)
    assert ROADS[road](world, tid)["success"] is True
    assert world.board.get_task(tid)["status"] in sr.CLOSED_STATUSES


def test_inline_report_road_asks_for_the_receipt(world):
    from thalamus.core import inline_reports

    tid = world.step("receipt:seam", f"artifact:{world.file()}")
    world.board.claim_task(tid, agent_name="A")
    out = inline_reports.complete(
        world.board, world.board.get_task(tid), {"report_body": "text"},
        {"closed_by": "A"})
    assert out["success"] is False and "needs receipt" in out["error"]


def test_update_that_does_not_close_is_free(world):
    tid = world.step("receipt:seam")
    assert world.door.dispatch({"action": "update", "task_id": tid, "priority": 1})["success"]
