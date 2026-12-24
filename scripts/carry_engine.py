#!/usr/bin/env python3
"""Carry engine modules into a host checkout, byte for byte, from one commit of main.

A carried file replaces the host's file of the same name in src/thalamus/core/.
Relative imports are the same in both trees, so nothing is installed: any Python
that runs the host finds it, and the host's hot reload already watches the folder.
ENGINE_CARRIED.json beside the files records the commit and every sha256.

    carry_engine.py --into CHECKOUT                    # bring the carried files to engine main
    carry_engine.py --into CHECKOUT --add pin_chain    # carry one more module
    carry_engine.py --into CHECKOUT --check            # edited by hand, or behind engine main?

Exit code: 0 done / nothing to do, 1 --check found something, 2 refused.
"""
from __future__ import annotations

import argparse
import ast
import hashlib
import json
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Optional

ENGINE = Path(__file__).resolve().parents[1]
SOURCE = "engine/thalamus/core"
TARGET = "src/thalamus/core"
MANIFEST = "ENGINE_CARRIED.json"


class Refused(RuntimeError):
    pass


def git(repo: Path, *args: str) -> bytes:
    done = subprocess.run(["git", "-C", str(repo), *args], capture_output=True)
    if done.returncode:
        raise Refused(f"git {' '.join(args[:3])}: {done.stderr.decode().strip()}")
    return done.stdout


def siblings(source: bytes) -> List[str]:
    """Modules of the same folder that a file imports, also inside functions."""
    names: List[str] = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.ImportFrom) and node.level == 1:
            names += [node.module.split(".")[0]] if node.module else [a.name for a in node.names]
        elif isinstance(node, ast.ImportFrom) and node.level > 1:
            raise Refused(f"imports from outside the core folder (line {node.lineno})")
    return sorted(set(names))


def read_manifest(core: Path) -> Dict[str, object]:
    path = core / MANIFEST
    if not path.is_file():
        return {"commit": "", "files": {}}
    return json.loads(path.read_text(encoding="utf-8"))


def digest_of(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else ""


def carry(engine: Path, checkout: Path, commit: str, add: List[str]) -> List[str]:
    core = checkout / TARGET
    if git(checkout, "branch", "--show-current").strip() in (b"main", b"master"):
        raise Refused(f"{checkout} is on main: carry into a task's workplace, land through the gate")
    sha = git(engine, "rev-parse", "--verify", f"{commit}^{{commit}}").decode().strip()
    try:
        git(engine, "merge-base", "--is-ancestor", sha, "main")
    except Refused:
        raise Refused(f"{sha[:9]} is not on the engine's main") from None
    carried: Dict[str, str] = read_manifest(core)["files"]  # type: ignore[assignment]
    edited = [n for n, digest in carried.items() if digest_of(core / n) != digest]
    if edited:
        raise Refused(f"edited in the host, would be lost: {', '.join(edited)}; port it to the engine first")
    names = sorted({Path(f).stem for f in carried} | set(add))
    if not names:
        raise Refused("nothing is carried yet: name modules with --add")
    files = {f"{n}.py": git(engine, "show", f"{sha}:{SOURCE}/{n}.py") for n in names}
    for name, body in files.items():
        for needed in siblings(body):
            if f"{needed}.py" not in files and not (core / f"{needed}.py").is_file():
                raise Refused(f"{name} needs {needed}.py, which the host does not have: --add it too")
    changed = [n for n, body in files.items()
               if not (core / n).is_file() or (core / n).read_bytes() != body]
    for name in changed:
        (core / name).write_bytes(files[name])
    manifest = {"commit": sha,
                "files": {n: hashlib.sha256(b).hexdigest() for n, b in files.items()}}
    (core / MANIFEST).write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return changed


def check(engine: Path, checkout: Path) -> List[str]:
    core = checkout / TARGET
    manifest = read_manifest(core)
    problems = []
    for name, digest in manifest["files"].items():  # type: ignore[union-attr]
        if digest_of(core / name) != digest:
            problems.append(f"{name}: differs from the carried version; change it in the engine")
        elif hashlib.sha256(git(engine, "show", f"main:{SOURCE}/{name}")).hexdigest() != digest:
            problems.append(f"{name}: engine main has a newer version")
    return problems


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--into", type=Path, required=True, metavar="CHECKOUT")
    parser.add_argument("--add", nargs="+", default=[], metavar="MODULE")
    parser.add_argument("--commit", default="main")
    parser.add_argument("--engine", type=Path, default=ENGINE)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    try:
        if args.check:
            problems = check(args.engine, args.into)
            print("\n".join(problems) or "carried files are intact and current")
            return int(bool(problems))
        changed = carry(args.engine, args.into, args.commit, args.add)
    except (Refused, OSError, ValueError) as exc:
        print(f"REFUSED {exc}", file=sys.stderr)
        return 2
    print(f"changed: {', '.join(changed) or 'nothing'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
