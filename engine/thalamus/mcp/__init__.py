"""THALAMUS Standalone MCP Surface (pure Python stdlib, zero external `mcp` SDK)."""

from __future__ import annotations

from .door import MODULE_ACTION_OWNERS, TaskBoardDoor
from .server import PROTOCOL_VERSION, SERVER_INFO, ThalamusMcpServer, build_standalone_server
from .session import SessionDoor, ensure_session_schema

__all__ = [
    "MODULE_ACTION_OWNERS",
    "PROTOCOL_VERSION",
    "SERVER_INFO",
    "SessionDoor",
    "TaskBoardDoor",
    "ThalamusMcpServer",
    "build_standalone_server",
    "ensure_session_schema",
]
