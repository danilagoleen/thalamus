#!/usr/bin/env python3
"""Run all THALAMUS test groups (engine pytest, UI vitest, Rust cargo test).

Designed to run with zero manual setup both in the primary checkout and in a
fresh git worktree issued by the task board or merge gate (where node_modules/
and src-tauri/target/ do not exist yet).

Exit codes:
  0  all requested test groups passed
  1  a test group failed or could not start (the failing group is named)
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List, Optional, Tuple

GROUPS = ("engine", "ui", "rust")


def _tool_env(base: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    env = dict(os.environ if base is None else base)
    parts = [p for p in env.get("PATH", "").split(os.pathsep) if p]
    home = Path.home()
    extra_dirs = (
        home / ".cargo" / "bin",
        home / ".bun" / "bin",
        Path("/opt/homebrew/bin"),
        Path("/usr/local/bin"),
    )
    for d in extra_dirs:
        s = str(d)
        if s not in parts and d.is_dir():
            parts.append(s)
    env["PATH"] = os.pathsep.join(parts)
    return env


def _primary_checkout(repo_root: Path) -> Optional[Path]:
    """Return the primary repo checkout when repo_root is a linked git worktree."""
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo_root), "rev-parse", "--git-common-dir"],
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    raw = proc.stdout.strip()
    if not raw:
        return None
    common = Path(raw)
    if not common.is_absolute():
        common = (repo_root / common).resolve()
    else:
        common = common.resolve()
    primary = common.parent if common.name == ".git" else common
    if primary.resolve() == repo_root.resolve():
        return None
    return primary if primary.is_dir() else None


def _same_file_bytes(a: Path, b: Path) -> bool:
    try:
        return a.read_bytes() == b.read_bytes()
    except OSError:
        return False


def _ensure_node_modules(
    repo_root: Path, primary: Optional[Path], env: Dict[str, str]
) -> Tuple[Optional[Path], Optional[Path], str]:
    """Ensure vitest is available for UI tests in a fresh worktree or cold clone.

    Returns (vitest_bin, temp_symlink_to_unlink_or_None, error_message).
    """
    override = env.get("THALAMUS_CHECK_VITEST", "").strip()
    if override:
        p = Path(override)
        if p.is_file() and os.access(p, os.X_OK):
            return p, None, ""
        return None, None, f"THALAMUS_CHECK_VITEST not executable: {override}"

    local_nm = repo_root / "node_modules"
    local_vitest = local_nm / ".bin" / "vitest"
    if local_vitest.is_file():
        return local_vitest, None, ""

    # Fresh git worktree: temporarily link primary checkout's node_modules when
    # package.json and lockfile match (instant, offline-safe). Unlinked after UI
    # tests finish because .gitignore's trailing-slash "node_modules/" ignores
    # directories, not symlinks.
    if not local_nm.exists() and not local_nm.is_symlink() and primary is not None:
        primary_nm = primary / "node_modules"
        primary_vitest = primary_nm / ".bin" / "vitest"
        lock_ok = (
            _same_file_bytes(repo_root / "package.json", primary / "package.json")
            and (
                not (repo_root / "bun.lock").is_file()
                or _same_file_bytes(repo_root / "bun.lock", primary / "bun.lock")
            )
        )
        if primary_vitest.is_file() and lock_ok:
            try:
                local_nm.symlink_to(primary_nm)
            except OSError as exc:
                return None, None, f"failed to link node_modules from {primary_nm}: {exc}"
            if local_vitest.is_file():
                return local_vitest, local_nm, ""
            try:
                local_nm.unlink()
            except OSError:
                pass

    # Cold standalone checkout (or changed dependencies): install with bun or npm.
    bun = shutil.which("bun", path=env.get("PATH", ""))
    npm = shutil.which("npm", path=env.get("PATH", ""))
    if bun:
        cmd = [bun, "install", "--frozen-lockfile"]
    elif npm:
        cmd = [npm, "ci"]
    else:
        return None, None, "node_modules missing and neither bun nor npm was found on PATH"

    print(f"[check:ui] installing node_modules via {' '.join(cmd)}", flush=True)
    try:
        proc = subprocess.run(cmd, cwd=str(repo_root), env=env)
    except OSError as exc:
        return None, None, f"installer failed to start ({cmd[0]}): {exc}"
    if proc.returncode != 0:
        return None, None, f"dependency install failed (exit {proc.returncode})"
    if not local_vitest.is_file():
        return None, None, f"vitest binary still missing after install: {local_vitest}"
    return local_vitest, None, ""


def _run_subprocess(group: str, cmd: List[str], cwd: Path, env: Dict[str, str]) -> Tuple[bool, float, str]:
    t0 = time.monotonic()
    print(f"[check:{group}] START: {' '.join(cmd)} (cwd={cwd})", flush=True)
    try:
        proc = subprocess.run(cmd, cwd=str(cwd), env=env)
    except OSError as exc:
        dt = time.monotonic() - t0
        msg = f"could not start ({cmd[0]}): {exc}"
        print(f"[check:{group}] FAIL ({msg}, {dt:.2f}s)", flush=True)
        return False, dt, msg
    dt = time.monotonic() - t0
    if proc.returncode != 0:
        msg = f"exit {proc.returncode}"
        print(f"[check:{group}] FAIL ({msg}, {dt:.2f}s)", flush=True)
        return False, dt, msg
    print(f"[check:{group}] PASS ({dt:.2f}s)", flush=True)
    return True, dt, ""


def run_engine(repo_root: Path, _primary: Optional[Path], env: Dict[str, str]) -> Tuple[bool, float, str]:
    python_bin = env.get("THALAMUS_CHECK_PYTHON", "").strip() or sys.executable
    if not Path(python_bin).is_file():
        resolved = shutil.which(python_bin, path=env.get("PATH", ""))
        if not resolved:
            msg = f"could not start: python interpreter not found ({python_bin})"
            print(f"[check:engine] FAIL ({msg}, 0.00s)", flush=True)
            return False, 0.0, msg
        python_bin = resolved
    return _run_subprocess("engine", [python_bin, "-m", "pytest", "engine/tests", "-v"], repo_root, env)


def run_ui(repo_root: Path, primary: Optional[Path], env: Dict[str, str]) -> Tuple[bool, float, str]:
    t0 = time.monotonic()
    vitest, temp_link, err = _ensure_node_modules(repo_root, primary, env)
    try:
        if err or vitest is None:
            dt = time.monotonic() - t0
            msg = f"could not start: {err}"
            print(f"[check:ui] FAIL ({msg}, {dt:.2f}s)", flush=True)
            return False, dt, msg

        node_override = env.get("THALAMUS_CHECK_NODE", "").strip()
        if node_override:
            if not (Path(node_override).is_file() and os.access(node_override, os.X_OK)):
                dt = time.monotonic() - t0
                msg = f"could not start: THALAMUS_CHECK_NODE not executable ({node_override})"
                print(f"[check:ui] FAIL ({msg}, {dt:.2f}s)", flush=True)
                return False, dt, msg
            cmd = [node_override, str(vitest), "run"]
        else:
            node = shutil.which("node", path=env.get("PATH", ""))
            if not node:
                dt = time.monotonic() - t0
                msg = "could not start: node not found on PATH"
                print(f"[check:ui] FAIL ({msg}, {dt:.2f}s)", flush=True)
                return False, dt, msg
            cmd = [node, str(vitest), "run"]
        return _run_subprocess("ui", cmd, repo_root, env)
    finally:
        if temp_link is not None and temp_link.is_symlink():
            try:
                temp_link.unlink()
            except OSError:
                pass


def run_rust(repo_root: Path, primary: Optional[Path], env: Dict[str, str]) -> Tuple[bool, float, str]:
    cargo_override = env.get("THALAMUS_CHECK_CARGO", "").strip()
    if cargo_override:
        cargo = cargo_override if (Path(cargo_override).is_file() and os.access(cargo_override, os.X_OK)) else None
    else:
        cargo = shutil.which("cargo", path=env.get("PATH", ""))
    if not cargo:
        msg = f"could not start: cargo not found ({cargo_override or 'PATH'})"
        print(f"[check:rust] FAIL ({msg}, 0.00s)", flush=True)
        return False, 0.0, msg

    rust_env = dict(env)
    tauri_dir = repo_root / "src-tauri"
    if (
        not rust_env.get("CARGO_TARGET_DIR")
        and not (tauri_dir / "target").exists()
        and primary is not None
        and (primary / "src-tauri" / "target").is_dir()
    ):
        rust_env["CARGO_TARGET_DIR"] = str(primary / "src-tauri" / "target")
    return _run_subprocess("rust", [cargo, "test"], tauri_dir, rust_env)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Run THALAMUS engine, UI, and Rust test suites.")
    parser.add_argument(
        "--only",
        choices=GROUPS,
        action="append",
        help="Run only the named group(s). Defaults to all three: engine, ui, rust.",
    )
    parser.add_argument(
        "--repo-root",
        default=str(Path(__file__).resolve().parent.parent),
        help="Checkout root (defaults to repository root of this script).",
    )
    args = parser.parse_args(argv)

    repo_root = Path(args.repo_root).resolve()
    primary = _primary_checkout(repo_root)
    env = _tool_env()
    selected = tuple(args.only) if args.only else GROUPS

    runners = {
        "engine": run_engine,
        "ui": run_ui,
        "rust": run_rust,
    }
    timings: Dict[str, float] = {}
    t_all = time.monotonic()
    for group in selected:
        ok, dt, reason = runners[group](repo_root, primary, env)
        timings[group] = dt
        if not ok:
            total = time.monotonic() - t_all
            print(f"[check:all] FAIL (group={group}, reason={reason}, total={total:.2f}s)", flush=True)
            return 1

    total = time.monotonic() - t_all
    parts = ", ".join(f"{g}={timings[g]:.2f}s" for g in selected)
    print(f"[check:all] PASS ({parts}, total={total:.2f}s)", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
