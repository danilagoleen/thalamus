"""THALAMUS Standalone Pure-Stdlib JSON-RPC 2.0 MCP Stdio Server.

Speaks the standard Model Context Protocol (`2024-11-05`) over newline-delimited
JSON-RPC 2.0 stdio using 100% Python stdlib — ZERO external `mcp` SDK package,
ZERO third-party dependencies, ZERO Class 3 local settings.

Exposes clean, separated MCP tools:
- `thalamus_session_read`   (strictly read-only orientation; zero DB/FS writes)
- `thalamus_session_bind`   (explicit session/role binding write)
- `thalamus_session_status` (strictly read-only session status lookup)
- `thalamus_task_board`     (Class 1 core + enabled Class 2 module actions)
"""

from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, TextIO

from ..core.board import TaskBoard
from ..core.ports import EnginePorts
from ..modules.bundle import ThalamusModuleBundle
from .door import TaskBoardDoor
from .session import SessionDoor

logger = logging.getLogger("THALAMUS_TASK_BOARD")

PROTOCOL_VERSION = "2024-11-05"
SERVER_INFO = {"name": "thalamus-standalone", "version": "0.5.0"}


class ThalamusMcpServer:
    """Zero-dependency JSON-RPC 2.0 MCP server wrapping TaskBoardDoor + SessionDoor."""

    def __init__(
        self,
        board: TaskBoard,
        *,
        bundle: Optional[ThalamusModuleBundle] = None,
    ) -> None:
        self.board = board
        self.bundle = bundle if bundle is not None else ThalamusModuleBundle.core_only()
        self.door = TaskBoardDoor(board, bundle=self.bundle)
        self.session = SessionDoor(board, bundle=self.bundle)
        self.client_info: Dict[str, Any] = {}

    def tool_definitions(self) -> List[Dict[str, Any]]:
        return [
            {
                "name": "thalamus_session_read",
                "description": (
                    "Strictly read-only THALAMUS orientation snapshot: board summary, "
                    "pinned tasks, unread notification preview (never acked), active tasks, "
                    "and enabled modules. Performs zero DB or filesystem writes."
                ),
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "role": {"type": "string"},
                        "session_id": {"type": "string"},
                        "limit_pinned": {"type": "integer", "default": 5},
                        "limit_notifs": {"type": "integer", "default": 10},
                    },
                },
            },
            {
                "name": "thalamus_session_bind",
                "description": (
                    "Explicit write path: validate role against optional registry, bind "
                    "session_id to role in SQLite `agent_sessions`, and return a fresh read snapshot."
                ),
                "inputSchema": {
                    "type": "object",
                    "required": ["role"],
                    "properties": {
                        "role": {"type": "string"},
                        "session_id": {"type": "string"},
                        "client_type": {"type": "string"},
                        "workplace": {"type": "string"},
                        "model": {"type": "string"},
                        "metadata": {"type": "object"},
                    },
                },
            },
            {
                "name": "thalamus_session_status",
                "description": "Strictly read-only lookup of bound THALAMUS agent sessions.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "session_id": {"type": "string"},
                        "role": {"type": "string"},
                    },
                },
            },
            {
                "name": "thalamus_task_board",
                "description": (
                    "Standalone THALAMUS TaskBoard door splitting Class 1 core actions "
                    f"({len(self.door.core_actions)}) and enabled Class 2 module actions "
                    f"({len(self.door.module_actions)}). Pass action='manifest' to inspect capabilities."
                ),
                "inputSchema": {
                    "type": "object",
                    "required": ["action"],
                    "properties": {
                        "action": {
                            "type": "string",
                            "enum": self.door.all_actions,
                        },
                    },
                    "additionalProperties": True,
                },
            },
        ]

    def call_tool(self, name: str, arguments: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        args = dict(arguments or {})
        client_name = str(self.client_info.get("name") or "") or None
        if name == "thalamus_session_read":
            return self.session.read_session(
                role=args.get("role"),
                session_id=args.get("session_id"),
                mcp_client_name=client_name,
                limit_pinned=int(args.get("limit_pinned", 5)),
                limit_notifs=int(args.get("limit_notifs", 10)),
            )
        if name == "thalamus_session_bind":
            return self.session.bind_session(
                role=str(args.get("role") or ""),
                session_id=args.get("session_id"),
                client_type=args.get("client_type"),
                workplace=str(args.get("workplace") or ""),
                model=str(args.get("model") or ""),
                metadata=args.get("metadata"),
                mcp_client_name=client_name,
            )
        if name == "thalamus_session_status":
            return self.session.session_status(
                session_id=args.get("session_id"),
                role=args.get("role"),
            )
        if name == "thalamus_task_board":
            return self.door.dispatch(args)
        return {"success": False, "error": f"Unknown MCP tool '{name}'"}

    def handle_message(self, message: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Process a single JSON-RPC 2.0 request/notification dict."""
        if not isinstance(message, dict):
            return self._error(None, -32600, "Invalid Request: expected JSON object")

        msg_id = message.get("id")
        method = message.get("method")
        params = message.get("params") or {}

        # Notifications have no `id` and expect no reply
        if msg_id is None and method in ("notifications/initialized", "notifications/cancelled"):
            return None

        if method == "initialize":
            if isinstance(params, dict) and isinstance(params.get("clientInfo"), dict):
                self.client_info = dict(params["clientInfo"])
            return self._result(
                msg_id,
                {
                    "protocolVersion": PROTOCOL_VERSION,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": SERVER_INFO,
                },
            )

        if method == "ping":
            return self._result(msg_id, {})

        if method == "tools/list":
            return self._result(msg_id, {"tools": self.tool_definitions()})

        if method == "tools/call":
            if not isinstance(params, dict) or not params.get("name"):
                return self._error(msg_id, -32602, "tools/call requires params.name")
            tool_name = str(params["name"])
            tool_args = params.get("arguments") or {}
            if not isinstance(tool_args, dict):
                return self._error(msg_id, -32602, "params.arguments must be an object")
            try:
                payload = self.call_tool(tool_name, tool_args)
            except Exception as exc:
                # One failing action must not end the stdio loop for the client.
                logger.exception("[ThalamusMcp] %s failed", tool_name)
                payload = {"success": False, "error": f"{type(exc).__name__}: {exc}"}
            is_error = payload.get("success") is False
            return self._result(
                msg_id,
                {
                    "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
                    "isError": is_error,
                },
            )

        return self._error(msg_id, -32601, f"Method not found: {method}")

    def serve_streams(self, in_stream: TextIO, out_stream: TextIO) -> int:
        """Read newline-delimited JSON-RPC 2.0 messages until EOF."""
        processed = 0
        for raw_line in in_stream:
            line = raw_line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError as exc:
                resp = self._error(None, -32700, f"Parse error: {exc}")
                out_stream.write(json.dumps(resp, ensure_ascii=False) + "\n")
                out_stream.flush()
                continue
            reply = self.handle_message(msg)
            processed += 1
            if reply is not None:
                out_stream.write(json.dumps(reply, ensure_ascii=False) + "\n")
                out_stream.flush()
        return processed

    @staticmethod
    def _result(msg_id: Any, result: Dict[str, Any]) -> Dict[str, Any]:
        return {"jsonrpc": "2.0", "id": msg_id, "result": result}

    @staticmethod
    def _error(msg_id: Any, code: int, message: str) -> Dict[str, Any]:
        return {"jsonrpc": "2.0", "id": msg_id, "error": {"code": code, "message": message}}


def build_standalone_server(
    db_path: Path,
    *,
    with_portable_modules: bool = True,
    roles_json: Optional[Path] = None,
) -> ThalamusMcpServer:
    """Factory creating a ready-to-serve standalone THALAMUS MCP server."""
    bundle = (
        ThalamusModuleBundle.default_portable()
        if with_portable_modules
        else ThalamusModuleBundle.core_only()
    )
    if roles_json is not None and bundle.registry is not None:
        bundle.registry.load_from_json(roles_json)
    ports = EnginePorts()
    board_holder: List[TaskBoard] = []
    bundle.wire_into(ports, db_getter=lambda: board_holder[0].db)
    board = TaskBoard(board_file=db_path, ports=ports)
    board_holder.append(board)
    return ThalamusMcpServer(board, bundle=bundle)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="THALAMUS standalone stdio MCP server")
    parser.add_argument(
        "--db",
        type=Path,
        default=Path.home() / ".thalamus" / "task_board.db",
        help="Path to SQLite task_board.db",
    )
    parser.add_argument(
        "--core-only",
        action="store_true",
        help="Run Class 1 core engine only (disable Class 2 pluggable modules)",
    )
    parser.add_argument(
        "--roles-json",
        type=Path,
        default=None,
        help="Optional external Class 3 operator role roster JSON file",
    )
    ns = parser.parse_args(argv)
    server = build_standalone_server(
        ns.db,
        with_portable_modules=not ns.core_only,
        roles_json=ns.roles_json,
    )
    try:
        server.serve_streams(sys.stdin, sys.stdout)
    finally:
        server.board.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())


__all__ = [
    "PROTOCOL_VERSION",
    "SERVER_INFO",
    "ThalamusMcpServer",
    "build_standalone_server",
    "main",
]
