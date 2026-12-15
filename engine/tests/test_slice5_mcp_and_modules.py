"""Slice 5 tests: Standalone MCP door split, SessionDoor read-vs-bind zero-write proof,
pluggable Class 2 THALAMUS modules (zero local settings), and pure-stdlib JSON-RPC stdio server.
"""

from __future__ import annotations

import io
import json
import os
import stat
from pathlib import Path

import pytest

from thalamus.core.board import TaskBoard
from thalamus.core.ports import EnginePorts
from thalamus.mcp import (
    PROTOCOL_VERSION,
    SessionDoor,
    TaskBoardDoor,
    ThalamusMcpServer,
    build_standalone_server,
)
from thalamus.modules import (
    ClientLayoutRegistry,
    MemoryStore,
    ReflexEngine,
    RoleEntry,
    RoleRegistry,
    ThalamusModuleBundle,
    ToolDescriptor,
    WakeDispatcher,
    WorkplaceManager,
    read_pulse,
    write_pulse,
)


def _make_board_with_bundle(tmp_path: Path, bundle: ThalamusModuleBundle) -> TaskBoard:
    ports = EnginePorts()
    holder = []
    bundle.wire_into(ports, db_getter=lambda: holder[0].db)
    board = TaskBoard(board_file=tmp_path / "slice5.db", ports=ports)
    holder.append(board)
    return board


# --- 1. SessionDoor strict read vs bind split ---


def test_session_read_performs_zero_db_and_zero_fs_writes(tmp_path: Path):
    """Prove `read_session` and `session_status` perform ZERO writes — even on a 0444 DB."""
    db_path = tmp_path / "readonly_proof.db"
    board = TaskBoard(board_file=db_path)
    try:
        tid = board.add_task(
            title="Prepare standalone release checklist",
            description="Check packaging and smoke tests",
            priority=1,
            project_id="DEMO",
            created_by="worker_a",
        )
        board.pin("worker_a", tid, context_summary="Resume checklist")
        board.notify("worker_a", "Please review build", source_role="lead_a", task_id=tid)
        # Flush WAL to main DB file so we can lock down permissions cleanly
        board.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        board.db.commit()

        before_files = sorted(p.name for p in tmp_path.iterdir())
        before_bytes = db_path.read_bytes()

        # Make the SQLite file strictly read-only at the OS level
        os.chmod(db_path, stat.S_IRUSR | stat.S_IRGRP | stat.S_IROTH)
        try:
            session = SessionDoor(board)
            snap = session.read_session(role="worker_a")
            status = session.session_status(role="worker_a")
        finally:
            os.chmod(db_path, stat.S_IRUSR | stat.S_IWUSR)

        assert snap["success"] is True
        assert snap["mode"] == "read_only"
        assert snap["writes_performed"] == 0
        assert snap["board_summary"]["counts_by_status"]["pending"] == 1
        assert len(snap["pinned_tasks"]) == 1
        assert snap["pinned_tasks"][0]["task_id"] == tid
        # Unread notifications MUST be shown but NEVER silently acked!
        assert snap["unread_notifications"]["unread_total"] == 1
        assert snap["unread_notifications"]["acked"] is False
        assert status["success"] is True
        assert status["writes_performed"] == 0
        assert status["sessions"] == []

        # Prove byte-for-byte identical DB and zero stray files created
        assert db_path.read_bytes() == before_bytes
        assert sorted(p.name for p in tmp_path.iterdir()) == before_files

        # Verify unread notification is STILL unread in the DB
        inbox = board.read_inbox_verified("worker_a", unread_only=True)
        assert inbox["count"] == 1
    finally:
        board.close()


def test_session_bind_writes_explicitly_and_validates_role(tmp_path: Path):
    """`bind_session` validates against loaded RoleRegistry, persists binding, and never auto-acks inbox."""
    registry = RoleRegistry(
        [
            RoleEntry(callsign="Builder", function="code", domain="backend", is_captain=False, captain="Lead"),
            RoleEntry(callsign="Lead", function="captain", domain="backend", is_captain=True),
        ]
    )
    bundle = ThalamusModuleBundle(registry=registry, client_layouts=ClientLayoutRegistry())
    board = _make_board_with_bundle(tmp_path, bundle)
    try:
        board.notify("Builder", "Unread letter must stay unread on bind", source_role="Lead")
        session = SessionDoor(board, bundle=bundle)

        # Unknown role refused when roster is populated
        bad = session.bind_session(role="Ghost")
        assert bad["success"] is False
        assert "Unknown role" in bad["error"]

        # Known role (case-insensitive) canonicalizes and binds
        ok = session.bind_session(
            role="builder",
            session_id="sess_test_1",
            workplace=str(tmp_path),
            model="model-x",
            env={"CLAUDECODE": "1"},
        )
        assert ok["success"] is True
        assert ok["mode"] == "bind"
        assert ok["session"]["role"] == "Builder"
        assert ok["session"]["client_type"] == "claude_code"
        assert ok["snapshot"]["role_info"]["callsign"] == "Builder"
        assert ok["snapshot"]["unread_notifications"]["unread_total"] == 1
        assert ok["snapshot"]["unread_notifications"]["acked"] is False

        # Read-only status reflects the bound session
        st = session.session_status(session_id="sess_test_1")
        assert len(st["sessions"]) == 1
        assert st["sessions"][0]["role"] == "Builder"

        # Role telemetry recorded on bind
        card = registry.role_card(board.db, "Builder")
        assert card["telemetry"]["last_model"] == "model-x"
        assert card["telemetry"]["last_cli"] == "claude_code"
    finally:
        board.close()


# --- 2. TaskBoardDoor: Class 1 core vs Class 2 pluggable module split ---


def test_door_core_only_separates_and_names_disabled_module_actions(tmp_path: Path):
    """Core-only door executes Class 1 actions and loudly names missing Class 2 modules."""
    board = TaskBoard(board_file=tmp_path / "core_only.db")
    try:
        door = TaskBoardDoor(board, bundle=ThalamusModuleBundle.core_only())
        assert door.module_actions == []
        assert "add" in door.core_actions
        assert "claim" in door.core_actions
        assert "complete" in door.core_actions

        # Core lifecycle through door
        r_add = door.dispatch(
            {
                "action": "add",
                "title": "Build portable SQLite index",
                "description": "Standalone core task",
                "project_id": "CORE",
                "role": "dev_1",
            }
        )
        assert r_add["success"] is True
        tid = r_add["task_id"]

        # Hard dedup triggers at the door on near-identical active title
        r_dup = door.dispatch(
            {
                "action": "add",
                "title": "Build portable SQLite index",
                "project_id": "CORE",
                "role": "dev_1",
            }
        )
        assert r_dup["success"] is False
        assert "HARD_DEDUP_BLOCK" in r_dup["error"]

        # Claim -> complete -> notify -> inbox -> ack -> pin
        assert door.dispatch({"action": "claim", "task_id": tid, "role": "dev_1"})["success"] is True
        comp = door.dispatch(
            {
                "action": "complete",
                "task_id": tid,
                "role": "dev_1",
                "commit_hash": "1234abcd",
                "branch": "main",
            }
        )
        assert comp["success"] is True
        assert comp["status"] == "done_main"

        # Calling a Class 2 module action when module is disabled fails loudly with module name
        r_mem = door.dispatch({"action": "remember", "role": "dev_1", "content": "note"})
        assert r_mem["success"] is False
        assert r_mem["required_module"] == "memory"

        # Core action cannot be overridden by custom module registration
        with pytest.raises(ValueError, match="Cannot override Class 1 core action"):
            door.register_module_action("add", lambda _a: {"success": True})
    finally:
        board.close()


# --- 3. Class 2 Pluggable Modules (zero local settings) ---


def test_class2_modules_wired_end_to_end_via_bundle(tmp_path: Path):
    """Exercise all 6 new Class 2 modules + optional Qdrant manifest through one bundle."""
    registry = RoleRegistry()
    assert registry.valid_roles() is None  # empty default = permissive, zero local roster!
    registry.load_from_dict(
        {
            "roles": [
                {"callsign": "Alice", "domain": "engine", "default_project": "PROJ", "captain": "Cap"},
                {"callsign": "Cap", "domain": "engine", "is_captain": True},
                {"callsign": "Reviewer", "domain": "engine", "is_verifier": True},
            ]
        }
    )

    reflex = ReflexEngine(
        [
            ToolDescriptor(
                tool_id="sqlite_inspect",
                name="SQLite Inspector",
                description="Inspect SQLite schema and FTS5 tables",
                intent_tags=("sqlite", "schema", "fts5"),
                domains=("engine",),
                bootstrap=False,
            ),
            ToolDescriptor(
                tool_id="admin_wipe",
                name="Admin Wipe",
                description="Restricted admin tool",
                intent_tags=("admin", "wipe"),
                roles=("Cap",),
            ),
        ]
    )

    wake = WakeDispatcher(pulse_dir=tmp_path / "wake")
    woken = []
    wake.register_transport("in_memory", lambda target, msg: (woken.append((target, msg)) or True))

    workplaces = WorkplaceManager()
    workplaces.register_validator(
        "has_description",
        lambda t: (bool(str(t.get("description") or "").strip()), "description must be non-empty"),
    )

    bundle = ThalamusModuleBundle(
        registry=registry,
        reflex=reflex,
        memory=MemoryStore(),
        wake=wake,
        client_layouts=ClientLayoutRegistry(),
        workplaces=workplaces,
    )
    board = _make_board_with_bundle(tmp_path, bundle)
    door = TaskBoardDoor(board, bundle=bundle)
    try:
        # 1) Memory remember + recall + on_claim_recall + forget tombstone
        r_rem = door.dispatch(
            {
                "action": "remember",
                "role": "Alice",
                "content": "Always run FTS5 OR-prefetch before coverage filtering",
                "trigger_keys": ["fts5", "dedup", "sqlite"],
                "tags": ["sqlite"],
            }
        )
        assert r_rem["success"] is True
        mem_id = r_rem["memory_id"]

        # 2) Add task -> REFLEX tool_hints_provider auto-suggests `sqlite_inspect`
        r_add = door.dispatch(
            {
                "action": "add",
                "title": "Audit SQLite FTS5 schema",
                "description": "Verify FTS5 queries",
                "role": "Alice",
                "assigned_to": "Alice",
            }
        )
        assert r_add["success"] is True
        tid = r_add["task_id"]
        task = board.get_task(tid)
        assert task["domain"] == "engine"
        assert task["project_id"] == "PROJ"
        assert "sqlite_inspect" in (task.get("tool_hints") or [])

        # 3) Claim -> MemoryStore `on_claim_recall` injects recalled memory
        r_claim = door.dispatch({"action": "claim", "task_id": tid, "role": "Alice"})
        assert r_claim["success"] is True
        assert len(r_claim.get("role_memories") or []) == 1
        assert r_claim["role_memories"][0]["memory_id"] == mem_id

        # Forget tombstone hides memory from subsequent recalls
        r_fgt = door.dispatch(
            {"action": "forget", "memory_id": mem_id, "reason": "superseded", "role": "Alice"}
        )
        assert r_fgt["success"] is True
        assert door.dispatch({"action": "recall", "query": "fts5", "role": "Alice"})["memories"] == []

        # 4) REFLEX discover + policy-gated admit
        disc = door.dispatch({"action": "discover_tools", "query": "sqlite schema", "role": "Alice"})
        assert disc["tools"][0]["tool_id"] == "sqlite_inspect"
        admit_ok = door.dispatch(
            {"action": "admit_tool", "session_id": "s1", "tool_id": "sqlite_inspect", "role": "Alice"}
        )
        assert admit_ok["admitted"] is True
        admit_denied = door.dispatch(
            {"action": "admit_tool", "session_id": "s1", "tool_id": "admin_wipe", "role": "Alice"}
        )
        assert admit_denied["success"] is False
        assert "not eligible" in admit_denied["error"]

        # 5) Wake pulse fresh / stale / broken + notify bounce & transport
        assert read_pulse("Cap", pulse_dir=tmp_path / "wake").status == "missing"
        # Corrupt pulse fails loud
        (tmp_path / "wake").mkdir(parents=True, exist_ok=True)
        (tmp_path / "wake" / "Cap.json").write_text("{broken json", encoding="utf-8")
        broken = read_pulse("Cap", pulse_dir=tmp_path / "wake")
        assert broken.status == "broken"
        assert "invalid JSON" in (broken.error or "")

        # Notify while pulse broken reports honest bounce + fires transport
        n_bounce = board.notify("Cap", "Check task", source_role="Alice", task_id=tid)
        assert n_bounce["success"] is True
        assert n_bounce["bounce"] is True
        assert n_bounce["pulse_status"] == "broken"
        assert len(woken) == 1

        # Fresh pulse clears bounce
        write_pulse("Cap", mechanism="thalamus-wake", client="claude_code", pulse_dir=tmp_path / "wake")
        n_live = board.notify("Cap", "Now awake", source_role="Alice", task_id=tid)
        assert n_live.get("bounce") is None

        # 6) Workplaces single-holder exclusivity + gate check + settle
        wt_dir = tmp_path / "wt_alice"
        wt_dir.mkdir()
        wp1 = door.dispatch(
            {
                "action": "workplace_issue",
                "task_id": tid,
                "role": "Alice",
                "worktree_path": str(wt_dir),
                "branch": "feat/fts5",
            }
        )
        assert wp1["success"] is True
        wp_conflict = door.dispatch(
            {
                "action": "workplace_issue",
                "task_id": "tb_other",
                "role": "Cap",
                "worktree_path": str(wt_dir),
                "branch": "feat/other",
            }
        )
        assert wp_conflict["success"] is False
        assert "conflict" in wp_conflict["error"].lower()

        gate = door.dispatch({"action": "workplace_gate", "task_id": tid})
        assert gate["success"] is True
        assert gate["verdict"]["passed"] is True

        assert door.dispatch({"action": "workplace_settle", "task_id": tid})["settled"] is True
        assert door.dispatch({"action": "workplace_list"})["workplaces"] == []

        # 7) Client layouts + Manifest (incl. OpenCode, Antigravity, Codex real env signals)
        layouts = door.dispatch({"action": "client_layouts", "render_for": "claude_code"})
        assert layouts["config"]["config_path_template"] == ".mcp.json"
        assert "thalamus" in layouts["config"]["mcpServers"]
        oc_cfg = door.dispatch({"action": "client_layouts", "render_for": "opencode"})
        assert oc_cfg["config"]["config_path_template"] == "opencode.json"
        assert bundle.client_layouts.detect_client(env={"OPENCODE_CLIENT": "desktop"})["client_id"] == "opencode"
        assert bundle.client_layouts.detect_client(env={"ANTIGRAVITY_AGENT": "1"})["client_id"] == "antigravity"
        assert bundle.client_layouts.detect_client(mcp_client_name="codex-mcp-client")["client_id"] == "codex"

        manifest = door.dispatch({"action": "manifest"})
        assert manifest["success"] is True
        mod_names = [m["module"] for m in manifest["manifest"]["modules"]]
        assert set(mod_names) == {
            "role_registry",
            "reflex",
            "memory",
            "wake",
            "client_layouts",
            "workplaces_gate",
            "qdrant_vector_backend",
        }
        assert manifest["manifest"]["layers"]["local_settings"].startswith("Class 3")
    finally:
        board.close()


# --- 4. Pure-stdlib JSON-RPC 2.0 MCP Stdio Server round-trip ---


def test_stdio_mcp_server_jsonrpc_roundtrip(tmp_path: Path):
    """Verify real MCP JSON-RPC 2.0 protocol over in-memory stdio streams with zero `mcp` SDK."""
    server = build_standalone_server(tmp_path / "stdio_mcp.db", with_portable_modules=True)
    try:
        requests = [
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {"clientInfo": {"name": "cursor-ide", "version": "1.0"}},
            },
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "ping"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/list"},
            {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "thalamus_session_bind",
                    "arguments": {"role": "OperatorTest", "session_id": "s_stdio_1"},
                },
            },
            {
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "thalamus_task_board",
                    "arguments": {
                        "action": "add",
                        "title": "Verify stdio JSON-RPC server",
                        "project_id": "STDIO",
                        "role": "OperatorTest",
                    },
                },
            },
            {
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "thalamus_session_read",
                    "arguments": {"role": "OperatorTest", "session_id": "s_stdio_1"},
                },
            },
        ]
        in_buf = io.StringIO("\n".join(json.dumps(r) for r in requests) + "\n")
        out_buf = io.StringIO()

        processed = server.serve_streams(in_buf, out_buf)
        assert processed == len(requests)

        replies = [json.loads(line) for line in out_buf.getvalue().strip().splitlines()]
        # Notification produces no reply -> 6 replies for 7 messages
        assert len(replies) == 6
        assert replies[0]["result"]["protocolVersion"] == PROTOCOL_VERSION
        assert replies[1]["result"] == {}
        tool_names = [t["name"] for t in replies[2]["result"]["tools"]]
        assert tool_names == [
            "thalamus_session_read",
            "thalamus_session_bind",
            "thalamus_session_status",
            "thalamus_task_board",
        ]

        bind_payload = json.loads(replies[3]["result"]["content"][0]["text"])
        assert bind_payload["success"] is True
        assert bind_payload["session"]["client_type"] == "cursor"

        add_payload = json.loads(replies[4]["result"]["content"][0]["text"])
        assert add_payload["success"] is True

        read_payload = json.loads(replies[5]["result"]["content"][0]["text"])
        assert read_payload["mode"] == "read_only"
        assert read_payload["writes_performed"] == 0
        assert read_payload["board_summary"]["counts_by_status"]["pending"] == 1
        assert read_payload["client_hint"]["client_id"] == "cursor"
    finally:
        server.board.close()
