"""THALAMUS module (Class 2): Client Hook Layouts mechanism.

Describes portable MCP client adapter layouts (Claude Code, OpenCode, Cursor,
Codex, Antigravity, Hermes, Mistral Vibe, Generic MCP) for read-only client
detection and MCP config rendering — pure mechanism with zero local machine
paths or user callsigns.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any, Dict, List, Mapping, Optional, Sequence


@dataclass(frozen=True)
class ClientLayout:
    """Portable structural descriptor for an MCP-capable coding agent client."""

    client_id: str
    display_name: str
    env_signals: tuple[str, ...] = ()
    process_hints: tuple[str, ...] = ()
    mcp_config_path_template: str = ""
    hook_events: tuple[str, ...] = ()
    supports_list_changed: bool = False

    def to_dict(self) -> Dict[str, Any]:
        return {
            "client_id": self.client_id,
            "display_name": self.display_name,
            "env_signals": list(self.env_signals),
            "process_hints": list(self.process_hints),
            "mcp_config_path_template": self.mcp_config_path_template,
            "hook_events": list(self.hook_events),
            "supports_list_changed": self.supports_list_changed,
        }


DEFAULT_CLIENT_LAYOUTS: tuple[ClientLayout, ...] = (
    ClientLayout(
        client_id="claude_code",
        display_name="Claude Code",
        env_signals=("CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"),
        process_hints=("claude-code", "claude"),
        mcp_config_path_template=".mcp.json",
        hook_events=("SessionStart", "PreToolUse", "PostToolUse", "Stop", "PreCompact"),
        supports_list_changed=True,
    ),
    ClientLayout(
        client_id="opencode",
        display_name="OpenCode",
        env_signals=("OPENCODE_CLIENT",),
        process_hints=("opencode", "OpenCode.app"),
        mcp_config_path_template="opencode.json",
        hook_events=("tool.execute.before", "tool.execute.after"),
        supports_list_changed=False,
    ),
    ClientLayout(
        client_id="cursor",
        display_name="Cursor",
        env_signals=("CURSOR_AGENT", "CURSOR_TRACE_ID"),
        process_hints=("cursor",),
        mcp_config_path_template=".cursor/mcp.json",
        hook_events=("sessionStart", "beforeSubmitPrompt", "afterFileEdit"),
        supports_list_changed=False,
    ),
    ClientLayout(
        client_id="codex",
        display_name="Codex CLI",
        env_signals=("CODEX_SESSION", "CODEX_CLI", "CODEX_SANDBOX"),
        process_hints=("codex-mcp-client", "codex"),
        mcp_config_path_template="~/.codex/config.toml",
        hook_events=("PreToolUse", "PostToolUse", "Stop"),
        supports_list_changed=False,
    ),
    ClientLayout(
        client_id="antigravity",
        display_name="Antigravity",
        env_signals=("ANTIGRAVITY_AGENT", "ANTIGRAVITY_CONVERSATION_ID", "ANTIGRAVITY_APP_DATA_DIR"),
        process_hints=("antigravity-client", "antigravity", "agy"),
        mcp_config_path_template="~/.gemini/config/mcp_config.json",
        hook_events=("SessionStart", "PreToolUse", "PostToolUse", "PreInvocation", "PostInvocation", "Stop"),
        supports_list_changed=False,
    ),
    ClientLayout(
        client_id="hermes",
        display_name="Hermes",
        env_signals=("HERMES_PROFILE", "HERMES_SESSION_ID"),
        process_hints=("hermes-agent", "hermes"),
        mcp_config_path_template="~/.hermes/cli-config.yaml",
        hook_events=("pre_tool_call", "pre_llm_call"),
        supports_list_changed=True,
    ),
    ClientLayout(
        client_id="vibe",
        display_name="Mistral Vibe",
        env_signals=(),
        process_hints=("mistral-vibe", "/bin/vibe"),
        mcp_config_path_template="~/.vibe/config.toml",
        hook_events=(),
        supports_list_changed=False,
    ),
    ClientLayout(
        client_id="generic_mcp",
        display_name="Generic MCP Client",
        env_signals=(),
        process_hints=(),
        mcp_config_path_template="mcp.json",
        hook_events=(),
        supports_list_changed=False,
    ),
)


class ClientLayoutRegistry:
    """Registry of client adapter layouts with deterministic detection and config rendering."""

    def __init__(self, layouts: Optional[Sequence[ClientLayout]] = None) -> None:
        self._layouts: Dict[str, ClientLayout] = {}
        self._order: List[str] = []
        for layout in (layouts if layouts is not None else DEFAULT_CLIENT_LAYOUTS):
            self.register(layout)

    def register(self, layout: ClientLayout) -> ClientLayout:
        cid = str(layout.client_id or "").strip().lower()
        if not cid:
            raise ValueError("ClientLayout.client_id must be non-empty")
        if cid not in self._layouts:
            self._order.append(cid)
        self._layouts[cid] = layout
        return layout

    def get(self, client_id: str) -> Optional[ClientLayout]:
        return self._layouts.get(str(client_id or "").strip().lower())

    def list_layouts(self) -> List[ClientLayout]:
        return [self._layouts[cid] for cid in self._order]

    def detect_client(
        self,
        *,
        env: Optional[Mapping[str, str]] = None,
        mcp_client_name: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Detect active MCP client from handshake name or environment signals (read-only)."""
        if mcp_client_name:
            low = mcp_client_name.strip().lower()
            for layout in self.list_layouts():
                if layout.client_id == low or any(h in low for h in layout.process_hints):
                    return {
                        "client_id": layout.client_id,
                        "display_name": layout.display_name,
                        "source": "mcp_handshake",
                        "evidence": mcp_client_name,
                    }

        environ = env if env is not None else os.environ
        for layout in self.list_layouts():
            for var in layout.env_signals:
                if environ.get(var):
                    return {
                        "client_id": layout.client_id,
                        "display_name": layout.display_name,
                        "source": "env",
                        "evidence": var,
                    }

        return {
            "client_id": "generic_mcp",
            "display_name": "Generic MCP Client",
            "source": "fallback",
            "evidence": "",
        }

    def render_mcp_config(
        self,
        client_id: str,
        *,
        server_name: str = "thalamus",
        command: str = "python3",
        args: Sequence[str] = ("-m", "thalamus.mcp.server"),
        env: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """Render a standard MCP server entry for the requested client layout."""
        layout = self.get(client_id) or self.get("generic_mcp")
        entry: Dict[str, Any] = {
            "command": command,
            "args": list(args),
        }
        if env:
            entry["env"] = dict(env)
        return {
            "client_id": layout.client_id if layout else client_id,
            "config_path_template": layout.mcp_config_path_template if layout else "mcp.json",
            "mcpServers": {server_name: entry},
        }


def client_layouts_manifest_entry(
    registry: Optional[ClientLayoutRegistry] = None,
) -> Dict[str, Any]:
    return {
        "module": "client_layouts",
        "layer": "thalamus_module",
        "optional": True,
        "enabled": registry is not None,
        "supported_clients": [l.client_id for l in registry.list_layouts()] if registry is not None else [],
        "actions": ["client_layouts"],
    }


__all__ = [
    "ClientLayout",
    "ClientLayoutRegistry",
    "DEFAULT_CLIENT_LAYOUTS",
    "client_layouts_manifest_entry",
]
