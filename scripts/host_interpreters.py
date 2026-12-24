#!/usr/bin/env python3
"""Which Pythons really start the host's code, and does each one load the carried files?

The list is derived, not typed: every config in the home and in the host repo that
starts one of the host's scripts through a python command, plus what runs now. A bare
`python3` means a different binary per client (an app from the Dock has a short PATH),
so every binary of that name counts.
Only the interpreter and the config's path are printed, never a config's content.

    host_interpreters.py --host HOST_REPO                     # the list
    host_interpreters.py --host HOST_REPO --load CHECKOUT     # import the carried files in each

Exit code: 0 ok, 1 an interpreter failed, 2 none was found.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, Iterator, List, Set

HOME = Path.home()
# "command": "python", "args": ["/x/y.py"]  |  python3 "$DIR/y.py"  |  <string>python</string>
START = re.compile(r"([\w./~${}-]*\bpython[\d.]*)(?=[\"'\s<])[^\n;|&]{0,20}(?:\n[^\n]{0,60}){0,3}?(?<![\w.-])([\w.-]+\.py)\b")
SKIP_DIRS = {"worktrees", "sessions", "node_modules"}  # copies and old transcripts, not configs
SKIP_FILES = {"settings.local.json"}  # a list of allowed commands, starts nothing
SUFFIXES = {".json", ".toml", ".yaml", ".yml", ".plist", ".sh", ".ts"}


def config_files(host: Path) -> Iterator[Path]:
    home = [HOME.glob(".*"), HOME.glob(".*/*"), HOME.glob(".*/*/*"), HOME.glob(".*/*/*/*"),
            HOME.glob("Library/LaunchAgents/*"), HOME.glob("Library/Application Support/*/*.json")]
    repo = [host.glob("*"), host.glob(".*/*"), host.glob(".*/*/*"), host.glob("scripts/*.sh"),
            host.glob("scripts/release/*.sh")]
    for own, groups in ((False, home), (True, repo)):
        for path in (p for g in groups for p in g):
            if SKIP_DIRS & set(path.parts) or path.name in SKIP_FILES or path.suffix not in SUFFIXES or not path.is_file():
                continue
            if path.stat().st_size > 2_000_000:
                continue
            try:
                text = path.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                continue
            if own or str(host) in text:
                yield path


def resolve(command: str, host: Path) -> List[str]:
    # Shell wrappers name the repo by a variable: "$ROOT/.venv/bin/python".
    command = re.sub(r"^\$\{?\w+\}?/", f"{host}/", command)
    if "/" in command:
        path = Path(command).expanduser()
        return [str(path if path.is_absolute() else host / path)]
    folders = dict.fromkeys(os.environ.get("PATH", "").split(os.pathsep) + ["/usr/bin"])
    return [str(Path(d) / command) for d in folders if d and os.access(Path(d) / command, os.X_OK)]


def found(host: Path) -> Dict[str, Set[str]]:
    result: Dict[str, Set[str]] = {}
    tracked = subprocess.run(["git", "-C", str(host), "ls-files", "*.py"],
                             capture_output=True, text=True, check=True).stdout.split()
    scripts = {Path(p).name for p in tracked}
    for path in config_files(host):
        for match in START.finditer(path.read_text(encoding="utf-8")):
            if match.group(2) in scripts:
                for binary in resolve(match.group(1), host):
                    result.setdefault(binary, set()).add(str(path).replace(str(HOME), "~"))
    listing = subprocess.run(["ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout
    for line in listing.splitlines():
        pid, _, command = line.strip().partition(" ")
        if f"{host}/" not in command or ".py" not in command or "ython" not in command.split()[0]:
            continue
        # The first mapped text file is the binary itself, also for a bare "python".
        mapped = subprocess.run(["lsof", "-a", "-p", pid, "-d", "txt", "-Fn"],
                                capture_output=True, text=True).stdout
        binary = next((row[1:] for row in mapped.splitlines() if row.startswith("n")), "")
        if binary:
            result.setdefault(binary, set()).add("running now")
    return result


def load(interpreter: str, checkout: Path) -> str:
    """'' when every carried module imports, else the last line of the error.

    -E: a PYTHONPATH naming another checkout would answer for that one."""
    core = checkout / "src/thalamus/core"
    names = [Path(f).stem for f in json.loads((core / "ENGINE_CARRIED.json").read_text())["files"]]
    code = ("import importlib, sys; sys.path.insert(0, sys.argv[1]); "
            "[importlib.import_module('src.thalamus.core.' + n) for n in sys.argv[2:]]")
    try:
        done = subprocess.run([interpreter, "-E", "-B", "-c", code, str(checkout), *names],
                              capture_output=True, text=True, timeout=60)
    except OSError as exc:
        return str(exc)
    return "" if done.returncode == 0 else (done.stderr.strip().splitlines() or ["failed"])[-1]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--load", type=Path, metavar="CHECKOUT")
    args = parser.parse_args()
    interpreters = found(args.host.resolve())
    verdicts: Dict[str, str] = {}
    if args.load:
        with ThreadPoolExecutor(4) as pool:
            errors = pool.map(lambda i: load(i, args.load.resolve()), interpreters)
            verdicts = {i: f"FAIL {e}" if e else "ok" for i, e in zip(interpreters, errors)}
    for interpreter, places in sorted(interpreters.items()):
        print(f"{interpreter}  {verdicts.get(interpreter, '')}")
        for place in sorted(places):
            print(f"    {place}")
    if not interpreters:
        print("no interpreter found", file=sys.stderr)
        return 2
    return int(any(v != "ok" for v in verdicts.values()))


if __name__ == "__main__":
    sys.exit(main())
