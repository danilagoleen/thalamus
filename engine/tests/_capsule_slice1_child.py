"""Isolated subprocess runner for the G173 no-MCP / no-host-repo capsule check.

Installs a MetaPathFinder that raises ImportError on ANY attempt to import
`mcp`, `mcp.*`, `src`, or `src.*` (catching even imports hidden inside
try/except fallbacks), then exercises the Slice 1 standalone THALAMUS engine.
"""

from __future__ import annotations

import importlib.abc
import json
import sys
import traceback
from pathlib import Path

ENGINE_ROOT = Path(__file__).resolve().parents[1]
if str(ENGINE_ROOT) not in sys.path:
    sys.path.insert(0, str(ENGINE_ROOT))

BLOCKED_ATTEMPTS = []


class BlockForbiddenImports(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path=None, target=None):
        if (
            name == "mcp"
            or name.startswith("mcp.")
            or name == "src"
            or name.startswith("src.")
        ):
            stack = traceback.extract_stack()
            caller = None
            for frame in reversed(stack):
                if "importlib" not in frame.filename and "_capsule_slice1_child" not in frame.filename:
                    caller = (frame.filename, frame.name, (frame.line or "").strip()[:120])
                    break
            BLOCKED_ATTEMPTS.append({"module": name, "caller": caller})
            raise ImportError(f"THALAMUS standalone capsule forbids importing {name}")
        return None


def main() -> int:
    db_path = Path(sys.argv[1]) / "capsule_slice1.db"
    sys.meta_path.insert(0, BlockForbiddenImports())
    for mod in [
        m
        for m in list(sys.modules)
        if m == "mcp" or m.startswith("mcp.") or m == "src" or m.startswith("src.")
    ]:
        del sys.modules[mod]

    from thalamus.core import clock, contract, migrate
    from thalamus.core.board_base import TaskBoardBase

    board = TaskBoardBase(board_file=db_path)
    try:
        t1 = {
            "id": "tb_cap_1",
            "title": "Standalone capsule root",
            "description": "Runs with mcp and vetka_live_03 blocked",
            "priority": 2,
            "status": "pending",
            "phase_type": "build",
            "complexity": "low",
            "project_id": "CAPSULE",
            "domain": "core",
            "created_at": clock.now_utc_iso(),
        }
        t2 = dict(t1, id="tb_cap_2", title="Standalone capsule child", parent_task_id="tb_cap_1")
        board._save_task(t1)
        board._save_task(t2)
        board.link_tasks("tb_cap_1", "tb_cap_2", "related_to", created_by="tester")
        hits = board.search_fts("capsule")
        subtasks = board.get_subtasks("tb_cap_1")
        deb = board._route_debrief(
            task_id="tb_cap_2",
            q1="none",
            q2="clean boot",
            q3="",
            role="tester",
        )
        # Slice 2 knots: notify, verified inbox, ack, pin, update_task, heartbeat
        n_res = board.notify("Beta", "hello from capsule", source_role="Alpha", task_id="tb_cap_2")
        inbox = board.read_inbox_verified("Beta")
        ack = board.ack_notifications("Beta")
        pin_res = board.pin("Beta", "tb_cap_2", context_summary="capsule pin")
        upd_ok = board.update_task("tb_cap_2", status="claimed", assigned_to="Beta")
        hb = board.heartbeat(idle_threshold_min=30)
        ok = (
            board._get_schema_version() == 14
            and len(hits) >= 1
            and [s["id"] for s in subtasks] == ["tb_cap_2"]
            and deb["debriefs"] == 1
            and contract.is_done_status("done_main")
            and migrate.get_task_count(board.db) == 2
            and n_res["success"] is True
            and inbox["count"] == 1
            and ack["acked"] == 1
            and pin_res["success"] is True
            and upd_ok is True
            and hb["success"] is True
        )
    finally:
        board.close()

    report = {"slice1_ok": ok, "blocked_attempts": BLOCKED_ATTEMPTS}
    print(json.dumps(report, ensure_ascii=False))
    return 0 if (ok and not BLOCKED_ATTEMPTS) else 1


if __name__ == "__main__":
    sys.exit(main())
