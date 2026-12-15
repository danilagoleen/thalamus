"""Isolated subprocess runner for the G173 no-MCP / no-host-repo capsule check.

Installs a MetaPathFinder that raises ImportError on ANY attempt to import
`mcp`, `mcp.*`, `src`, or `src.*` (catching even imports hidden inside
try/except fallbacks), then exercises the full standalone THALAMUS engine
lifecycle: `TaskBoard(tmp_db) -> add_task -> claim_task -> complete_task`.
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
            or name == "qdrant_client"
            or name.startswith("qdrant_client.")
            or name == "numpy"
            or name.startswith("numpy.")
        ):
            stack = traceback.extract_stack()
            caller = None
            for frame in reversed(stack):
                if (
                    "importlib" not in frame.filename
                    and "_capsule_slice1_child" not in frame.filename
                ):
                    caller = (
                        frame.filename,
                        frame.name,
                        (frame.line or "").strip()[:120],
                    )
                    break
            BLOCKED_ATTEMPTS.append({"module": name, "caller": caller})
            raise ImportError(f"THALAMUS standalone capsule forbids importing {name}")
        return None


def main() -> int:
    db_path = Path(sys.argv[1]) / "capsule_g173.db"
    sys.meta_path.insert(0, BlockForbiddenImports())
    for mod in [
        m
        for m in list(sys.modules)
        if m == "mcp" or m.startswith("mcp.") or m == "src" or m.startswith("src.")
    ]:
        del sys.modules[mod]

    from thalamus.core import contract, migrate
    from thalamus.core.board import TaskBoard

    board = TaskBoard(board_file=db_path)
    try:
        # Full G173 standalone cycle: add -> claim -> complete (root + child)
        root_id = board.add_task(
            title="Standalone G173 capsule root",
            description="Runs full lifecycle with mcp.* and src.* blocked",
            priority=2,
            phase_type="build",
            project_id="CAPSULE",
            domain="core",
            created_by="agent_a",
            parent_task_id="",
            execution_mode="solo",
            proof_mode="manual",
            tool_hints=["tool_alpha"],
        )
        claim_root = board.claim_task(
            root_id, agent_name="agent_a", agent_type="claude_code", role="agent_a"
        )
        # Child added while root is claimed auto-inherits parent + project + tool_hints
        child_id = board.add_task(
            title="Standalone G173 capsule child",
            description="Auto-parented descendant task",
            priority=1,
            phase_type="fix",
            created_by="agent_a",
        )
        claim_child = board.claim_task(
            child_id, agent_name="agent_a", agent_type="claude_code", role="agent_a"
        )
        complete_child = board.complete_task(
            child_id,
            commit_hash="abc12345",
            commit_message="fix: capsule child",
            closed_by="agent_a",
            branch="feature/capsule-child",
            q1_bugs="none",
            q2_worked="zero mcp imports",
            session_id="capsule-sess-1",
        )
        complete_root = board.complete_task(
            root_id,
            commit_hash="def67890",
            commit_message="feat: capsule root",
            closed_by="agent_a",
            branch="main",
            session_id="capsule-sess-1",
        )

        # Verify Slice 1 + Slice 2 + Slice 4 primitives on the same TaskBoard instance
        board.link_tasks(root_id, child_id, "related_to", created_by="agent_a")
        hits = board.search_fts("capsule")
        subtasks = board.get_subtasks(root_id)
        n_res = board.notify(
            "agent_b", "hello from capsule", source_role="agent_a", task_id=child_id
        )
        inbox = board.read_inbox_verified("agent_b")
        ack = board.ack_notifications("agent_b")
        pin_res = board.pin("agent_b", root_id, context_summary="capsule pin")
        hb = board.heartbeat(idle_threshold_min=30)

        # Slice 4: zero-model FTS5 fallback, hard dedup, Sentinel, SQLite vector store, Qdrant manifest
        from thalamus.modules.qdrant_backend import qdrant_manifest_entry

        pre = board.precheck_dedup("Standalone G173 capsule root")
        sem_fb = board.search_semantic("Standalone G173 capsule root")
        hard_hits = board.hard_dedup_check("Standalone G173 capsule root")
        board.vector_backend.upsert(root_id, [1.0, 0.0, 0.0], model="test-v1", text_hash="abc")
        vec_hits = board.vector_backend.search([0.99, 0.14, 0.0], limit=5, min_score=0.5, model="test-v1")
        q_manifest = qdrant_manifest_entry()

        # Slice 5: standalone MCP server (pure stdlib JSON-RPC), SessionDoor read-only, Class 2 bundle
        from thalamus.mcp import ThalamusMcpServer
        from thalamus.modules import ThalamusModuleBundle

        bundle = ThalamusModuleBundle.default_portable()
        mcp_server = ThalamusMcpServer(board, bundle=bundle)
        init_reply = mcp_server.handle_message(
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"clientInfo": {"name": "capsule-client"}}}
        )
        list_reply = mcp_server.handle_message({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        read_reply = mcp_server.call_tool("thalamus_session_read", {"role": "agent_b"})
        manifest_reply = mcp_server.call_tool("thalamus_task_board", {"action": "manifest"})

        cycle_ok = (
            board._get_schema_version() == 14
            and claim_root["success"] is True
            and claim_child["success"] is True
            and complete_child["success"] is True
            and complete_child["status"] == "done_worktree"
            and complete_child["debrief_saved"] is True
            and complete_root["success"] is True
            and complete_root["status"] == "done_main"
            and len(hits) >= 2
            and [s["id"] for s in subtasks] == [child_id]
            and contract.is_done_status("done_main")
            and migrate.get_task_count(board.db) == 2
            and n_res["success"] is True
            and inbox["count"] == 1
            and ack["acked"] == 1
            and pin_res["success"] is True
            and hb["success"] is True
            and pre["success"] is True
            and pre["mode"] == "fts5_fallback"
            and pre["possible_duplicates"] is not None
            and sem_fb["status"] == "no_provider"
            and sem_fb["mode"] == "fts5_fallback"
            and len(sem_fb["rows"]) >= 1
            and len(hard_hits) >= 1
            and len(vec_hits) == 1
            and vec_hits[0]["task_id"] == root_id
            and q_manifest["optional"] is True
            and q_manifest["default_backend"] == "sqlite_cosine"
            and init_reply is not None
            and init_reply["result"]["serverInfo"]["name"] == "thalamus-standalone"
            and len(list_reply["result"]["tools"]) == 4
            and read_reply["success"] is True
            and read_reply["mode"] == "read_only"
            and read_reply["writes_performed"] == 0
            and manifest_reply["success"] is True
            and "memory" in manifest_reply["manifest"]["enabled_modules"]
        )
    finally:
        board.close()

    report = {
        "slice1_ok": cycle_ok,
        "cycle_ok": cycle_ok,
        "blocked_attempts": BLOCKED_ATTEMPTS,
    }
    print(json.dumps(report, ensure_ascii=False))
    return 0 if (cycle_ok and not BLOCKED_ATTEMPTS) else 1


if __name__ == "__main__":
    sys.exit(main())
