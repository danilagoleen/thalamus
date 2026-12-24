"""Carrying engine files into a host checkout: exact, reloadable, never over a host edit."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"


def script(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


carry = script("carry_engine")
packet = script("cutover_packet")
interpreters = script("host_interpreters")


class Repo:
    def __init__(self, path, core):
        self.path, self.core = path, path / core
        self.core.mkdir(parents=True)
        self.git("init", "-q", "-b", "main")

    def git(self, *args):
        return subprocess.run(["git", "-C", str(self.path), "-c", "user.name=t", "-c", "user.email=t@t", *args],
                              check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, subject="c", **files):
        for name, body in files.items():
            (self.core / f"{name}.py").write_text(body)
        self.git("add", "-A")
        self.git("commit", "-qm", subject)
        return self.git("rev-parse", "HEAD")


@pytest.fixture
def pair(tmp_path):
    engine = Repo(tmp_path / "engine", carry.SOURCE)
    engine.commit(pin="V = 2\n", store="from . import extra\n", extra="E = 1\n",
                  lazy="def f():\n    from .absent import x\n")
    host = Repo(tmp_path / "host", carry.TARGET)
    host.base = host.commit(pin="V = 1\n", store="S = 1\n", other="O = 1\n")
    host.git("checkout", "-qb", "work")
    return engine, host


def run(engine, host, *args):
    return carry.main(["--engine", str(engine.path), "--into", str(host.path), *args])


def test_carries_bytes_and_commit(pair):
    engine, host = pair
    assert run(engine, host, "--add", "pin") == 0
    assert (host.core / "pin.py").read_text() == "V = 2\n"
    manifest = json.loads((host.core / carry.MANIFEST).read_text())
    assert manifest["commit"] == engine.git("rev-parse", "main")
    assert list(manifest["files"]) == ["pin.py"]
    assert (host.core / "other.py").read_text() == "O = 1\n"
    assert run(engine, host, "--check") == 0


def test_new_version_comes_without_naming_modules(pair):
    engine, host = pair
    run(engine, host, "--add", "pin")
    engine.commit(pin="V = 3\n")
    assert run(engine, host, "--check") == 1
    assert run(engine, host) == 0
    assert (host.core / "pin.py").read_text() == "V = 3\n"


def test_missing_sibling_is_refused_before_any_write(pair, capsys):
    engine, host = pair
    assert run(engine, host, "--add", "pin", "store") == 2
    assert "extra.py" in capsys.readouterr().err
    assert (host.core / "pin.py").read_text() == "V = 1\n"
    assert run(engine, host, "--add", "lazy") == 2
    assert run(engine, host, "--add", "store", "extra") == 0


def test_a_host_edit_is_named_and_not_overwritten(pair, capsys):
    engine, host = pair
    run(engine, host, "--add", "pin")
    (host.core / "pin.py").write_text("V = 'hotfix'\n")
    assert run(engine, host, "--check") == 1
    assert run(engine, host) == 2
    assert "pin.py" in capsys.readouterr().err
    assert (host.core / "pin.py").read_text() == "V = 'hotfix'\n"


def test_refuses_host_main_and_unlanded_engine_commit(pair):
    engine, host = pair
    host.git("checkout", "-q", "main")
    assert run(engine, host, "--add", "pin") == 2
    host.git("checkout", "-q", "work")
    engine.git("checkout", "-qb", "draft")
    draft = engine.commit(pin="V = 9\n")
    assert run(engine, host, "--add", "pin", "--commit", draft) == 2
    assert (host.core / "pin.py").read_text() == "V = 1\n"


def test_packet_skips_a_carry_but_not_a_later_host_edit(pair, tmp_path):
    engine, host = pair
    ledger = (f"### Slice 1\nBaseline extraction commit: `{host.base}`\n"
              f"| `core/pin.py` | `{carry.TARGET}/pin.py` |\n")
    run(engine, host, "--add", "pin", "store", "extra")
    host.commit("carry")
    report = packet.build(packet.Host(host.path, "work"), ledger)
    assert (report["modules"], report["unledgered"]) == ([], [])
    host.commit("host edit", pin="V = 'hotfix'\n")
    report = packet.build(packet.Host(host.path, "work"), ledger)
    assert [c["subject"] for m in report["modules"] for c in m["commits"]] == ["host edit"]


@pytest.mark.parametrize("text", [
    '"command": "python",\n  "args": ["/h/bridge.py"]',
    '"command": ["python", "/h/bridge.py"]',
    "command: python\n    args:\n      - /h/bridge.py",
    'command = "python"\nargs = ["/h/bridge.py"]',
    'python "$DIR/scripts/bridge.py"',
    "<string>python</string>\n    <string>/h/bridge.py</string>",
])
def test_every_config_shape_names_its_interpreter(text):
    match = interpreters.START.search(text)
    assert match and match.group(1) == "python" and match.group(2) == "bridge.py"


def test_a_bare_name_means_every_binary_on_the_path(tmp_path, monkeypatch):
    for folder in ("a", "b"):
        (tmp_path / folder).mkdir()
        (tmp_path / folder / "python9").touch(mode=0o755)
    monkeypatch.setenv("PATH", f"{tmp_path / 'a'}:{tmp_path / 'b'}")
    assert len(interpreters.resolve("python9", tmp_path)) == 2
    assert interpreters.resolve("$ROOT/.venv/bin/python", tmp_path) == [f"{tmp_path}/.venv/bin/python"]


def test_load_reports_a_module_that_does_not_import(pair):
    engine, host = pair
    run(engine, host, "--add", "pin")
    assert interpreters.load(sys.executable, host.path) == ""
    (host.core / "pin.py").write_text("import no_such_module\n")
    assert "no_such_module" in interpreters.load(sys.executable, host.path)


def test_load_looks_only_at_the_checkout(pair, tmp_path, monkeypatch):
    """The board's gate runs with PYTHONPATH set to the host's main checkout."""
    engine, host = pair
    run(engine, host, "--add", "pin")
    other = tmp_path / "other" / "src" / "thalamus" / "core"
    other.mkdir(parents=True)
    for folder in (other, *list(other.parents)[:2]):
        (folder / "__init__.py").touch()
    monkeypatch.setenv("PYTHONPATH", str(tmp_path / "other"))
    assert interpreters.load(sys.executable, host.path) == ""
