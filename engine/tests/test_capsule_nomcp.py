"""G173 standalone boundary tests: zero `mcp`, zero `vetka_live_03`, zero local-settings leaks."""

from __future__ import annotations

import ast
import json
import subprocess
import sys
from pathlib import Path

ENGINE_ROOT = Path(__file__).resolve().parents[1]
PACKAGE_DIR = ENGINE_ROOT / "thalamus"
CHILD = Path(__file__).resolve().parent / "_capsule_slice1_child.py"

FORBIDDEN_LOCAL_ROSTER_TOKENS = (
    "vetka_live_03",
    "cut-engine",
    "cut-media",
    "cut-ux",
    "cut-qa",
    "dragon_silver",
)


def test_g173_full_lifecycle_subprocess_blocks_mcp_and_src_imports(tmp_path):
    """Running full `add -> claim -> complete` must make ZERO `mcp` or `src.*` import attempts."""
    proc = subprocess.run(
        [sys.executable, str(CHILD), str(tmp_path)],
        capture_output=True,
        text=True,
        timeout=60,
        cwd=str(ENGINE_ROOT),
    )
    assert proc.returncode == 0, (proc.stdout + proc.stderr)[-2000:]
    report = json.loads(proc.stdout.strip().splitlines()[-1])
    assert report["cycle_ok"] is True
    assert report["blocked_attempts"] == []


def test_static_ast_forbids_mcp_and_host_src_imports():
    """Every module under engine/thalamus must have zero imports of `mcp` or `src`."""
    violations = []
    for py_file in sorted(PACKAGE_DIR.rglob("*.py")):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    root = alias.name.split(".")[0]
                    if root in ("mcp", "src"):
                        violations.append(f"{py_file.relative_to(ENGINE_ROOT)}: import {alias.name}")
            elif isinstance(node, ast.ImportFrom):
                if node.level == 0 and node.module:
                    root = node.module.split(".")[0]
                    if root in ("mcp", "src"):
                        violations.append(f"{py_file.relative_to(ENGINE_ROOT)}: from {node.module}")
    assert violations == []


def test_no_local_settings_leaked_into_engine():
    """Class 3 local settings (our role roster, projects, presets) must never appear in engine/thalamus."""
    hits = []
    for py_file in sorted(PACKAGE_DIR.rglob("*.py")):
        text = py_file.read_text(encoding="utf-8")
        # Ignore docstring provenance notes citing source paths
        tree = ast.parse(text, filename=str(py_file))
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                # Skip module/class/function docstrings
                val = node.value
                if val.startswith("THALAMUS ") or "Extracted from vetka_live_03" in val:
                    continue
                for token in FORBIDDEN_LOCAL_ROSTER_TOKENS:
                    if token in val:
                        hits.append(f"{py_file.relative_to(ENGINE_ROOT)}:{node.lineno} contains {token!r}")
    assert hits == []
