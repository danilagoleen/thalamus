"""scripts/cutover_packet.py on a throwaway host repo and ledger."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "cutover_packet.py"
spec = importlib.util.spec_from_file_location("cutover_packet", SCRIPT)
packet = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = packet
spec.loader.exec_module(packet)

CORE = "src/thalamus/core"
MONO = "src/board.py"


class HostRepo:
    def __init__(self, tmp_path):
        self.repo = tmp_path / "host"
        self.ledger = tmp_path / "ledger.md"
        self.git("init", "-q", "-b", "main", str(self.repo), cwd=tmp_path)
        self.mono = [f"line {n}" for n in range(1, 31)]
        self.base = self.commit("base", {f"{CORE}/a.py": "a\n", f"{CORE}/b.py": "b\n",
                                         MONO: self.mono_text()})
        self.ledger.write_text(
            "# Ledger\n\n### Slice 1\n\n"
            f"Baseline extraction commit: `{self.base}`\n\n"
            "| Target | Source |\n|---|---|\n"
            f"| `core/a.py` | `{CORE}/a.py` |\n"
            "| `core/mono.py` | `board.py:10-20` |\n"
            "| `core/new.py` | *(new)* |\n")

    def mono_text(self):
        return "\n".join(self.mono) + "\n"

    def git(self, *args, cwd=None):
        return subprocess.run(
            ["git", "-C", str(cwd or self.repo), "-c", "user.name=t", "-c", "user.email=t@t", *args],
            check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, subject, files):
        for rel, body in files.items():
            path = self.repo / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(body)
        self.git("add", "-A")
        self.git("commit", "-qm", subject)
        return self.git("rev-parse", "HEAD")

    def edit_mono(self, subject, index, *lines, drop=0):
        self.mono[index:index + drop] = lines
        return self.commit(subject, {MONO: self.mono_text()})

    def run(self, *args):
        return packet.main(["--host", str(self.repo), "--ledger", str(self.ledger), *args])


@pytest.fixture
def host(tmp_path):
    return HostRepo(tmp_path)


def _report(host, capsys):
    capsys.readouterr()
    code = host.run("--json")
    report = json.loads(capsys.readouterr().out)
    found = {
        key: {m["target"] if m["target"] != "-" else m["source"]:
              [c["subject"] for c in m["commits"]] for m in report[key]}
        for key in ("modules", "unledgered")
    }
    return code, found["modules"], found["unledgered"]


def test_no_commits_since_the_baseline_is_in_sync(host, capsys):
    assert host.run() == 0
    assert "IN SYNC" in capsys.readouterr().out


def test_changes_go_to_their_row_or_to_unledgered(host, capsys):
    host.commit("fix a", {f"{CORE}/a.py": "a2\n"})
    host.commit("new module", {f"{CORE}/fresh.py": "x\n"})
    host.commit("elsewhere", {"docs/x.md": "x\n"})
    assert _report(host, capsys) == (
        1, {"core/a.py": ["fix a"]}, {f"{CORE}/fresh.py": ["new module"]})


def test_monolith_lines_are_followed_as_they_move(host, capsys):
    host.edit_mono("above", 0, "new", "new", "new")      # taken lines are now 13-23
    host.edit_mono("inside", 21, "changed", drop=1)      # line 22: only inside after the shift
    host.edit_mono("below", 28, "changed", drop=1)
    code, modules, unledgered = _report(host, capsys)
    assert code == 1
    assert modules == {"core/mono.py": ["inside"]}
    assert unledgered == {MONO: ["above", "below"]}


def test_stamp_moves_the_baseline_and_the_lines(host, capsys):
    host.edit_mono("above", 0, "new", "new", "new")
    host.commit("fix a", {f"{CORE}/a.py": "a2\n"})
    assert host.run("--stamp", "core/a.py", "core/mono.py", MONO, "--note", "ported") == 0
    assert "| 13-23 | ported |" in host.ledger.read_text()
    assert _report(host, capsys)[0] == 0
    host.edit_mono("inside", 21, "changed", drop=1)
    assert _report(host, capsys)[1] == {"core/mono.py": ["inside"]}
    before = host.ledger.read_text().count("synced:begin")
    assert host.run("--stamp", "core/mono.py", "--note", "again") == 0
    assert before == host.ledger.read_text().count("synced:begin") == 1


def test_stamp_at_a_commit_leaves_later_ones_in_the_packet(host, capsys):
    first = host.commit("one", {f"{CORE}/a.py": "1\n"})
    host.commit("two", {f"{CORE}/a.py": "2\n"})
    assert host.run("--stamp", "core/a.py", "--at", first, "--note", "one ported") == 0
    assert _report(host, capsys)[1] == {"core/a.py": ["two"]}


@pytest.mark.parametrize("args", [
    ["--stamp", "core/a.py"], ["--stamp", "core/none.py", "--note", "x"],
    ["--stamp", "core/a.py", "--note", "a|b"], ["--ref", "no-such-branch"]])
def test_what_cannot_be_computed_is_an_error_never_in_sync(host, args):
    before = host.ledger.read_text()
    assert host.run(*args) == 2
    assert host.ledger.read_text() == before


def test_an_unreadable_ledger_is_an_error(host):
    host.ledger.write_text("# Ledger without rows\n")
    assert host.run() == 2


def test_coverage_names_files_without_a_row(host, capsys):
    assert host.run("--coverage") == 0
    report = json.loads(capsys.readouterr().out)
    assert report["without_row"] == {f"{CORE}/b.py": 1}
