"""THALAMUS module (Class 2): REFLEX Tool Hints & On-Demand Admission mechanism.

Provides deterministic intent-based tool discovery, session-scoped tool
admission (`discover_tools` / `admit_tool`), task `tool_hints` suggestion
(attaching to `EnginePorts.tool_hints_provider`), and SQLite `reflex_events`
usage telemetry — with zero hardcoded host tools or external LLM dependencies.
"""

from __future__ import annotations

import json
import re
import sqlite3
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set

from ..core.ports import EnginePorts

_WORD_RE = re.compile(r"[a-zA-Z0-9_\u0400-\u04ff]{2,}")


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _tokenize(text: str) -> Set[str]:
    return {m.group(0).lower() for m in _WORD_RE.finditer(text or "")}


@dataclass(frozen=True)
class ToolDescriptor:
    """Catalog entry for a discoverable/admissible tool."""

    tool_id: str
    name: str
    description: str = ""
    source: str = "mcp"
    intent_tags: tuple[str, ...] = ()
    roles: tuple[str, ...] = ()
    domains: tuple[str, ...] = ()
    bootstrap: bool = False
    risk_level: str = "low"
    input_schema: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "tool_id": self.tool_id,
            "name": self.name,
            "description": self.description,
            "source": self.source,
            "intent_tags": list(self.intent_tags),
            "roles": list(self.roles),
            "domains": list(self.domains),
            "bootstrap": self.bootstrap,
            "risk_level": self.risk_level,
        }


def ensure_reflex_schema(db: sqlite3.Connection) -> None:
    """Create optional Class 2 `reflex_tool_events` and `reflex_admissions` tables."""
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS reflex_tool_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT DEFAULT '',
            role TEXT DEFAULT '',
            tool_id TEXT NOT NULL,
            event_type TEXT NOT NULL,
            query TEXT DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_reflex_tool_events_tool ON reflex_tool_events(tool_id);
        CREATE TABLE IF NOT EXISTS reflex_admissions (
            session_id TEXT NOT NULL,
            tool_id TEXT NOT NULL,
            role TEXT DEFAULT '',
            reason TEXT DEFAULT '',
            admitted_at TEXT NOT NULL,
            PRIMARY KEY (session_id, tool_id)
        );
        """
    )
    db.commit()


class ReflexEngine:
    """Portable REFLEX catalog, tool-hint provider, and session admission broker."""

    def __init__(self, tools: Optional[Sequence[ToolDescriptor]] = None) -> None:
        self._tools: Dict[str, ToolDescriptor] = {}
        self._order: List[str] = []
        for tool in tools or ():
            self.register_tool(tool)

    def register_tool(self, tool: ToolDescriptor) -> ToolDescriptor:
        tid = str(tool.tool_id or "").strip()
        if not tid:
            raise ValueError("ToolDescriptor.tool_id must be non-empty")
        if tid not in self._tools:
            self._order.append(tid)
        self._tools[tid] = tool
        return tool

    def load_catalog_from_json(self, path: Path) -> int:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
        items = raw.get("tools", raw) if isinstance(raw, dict) else raw
        if not isinstance(items, list):
            raise ValueError(f"REFLEX catalog at {path} must be a list or {{tools: [...]}}")
        count = 0
        for item in items:
            if not isinstance(item, dict) or not item.get("tool_id"):
                continue
            self.register_tool(
                ToolDescriptor(
                    tool_id=str(item["tool_id"]).strip(),
                    name=str(item.get("name") or item["tool_id"]).strip(),
                    description=str(item.get("description") or ""),
                    source=str(item.get("source") or "mcp"),
                    intent_tags=tuple(str(t) for t in (item.get("intent_tags") or ())),
                    roles=tuple(str(r) for r in (item.get("roles") or ())),
                    domains=tuple(str(d) for d in (item.get("domains") or ())),
                    bootstrap=bool(item.get("bootstrap", False)),
                    risk_level=str(item.get("risk_level") or "low"),
                    input_schema=dict(item.get("input_schema") or {}),
                )
            )
            count += 1
        return count

    def __len__(self) -> int:
        return len(self._tools)

    def get_tool(self, tool_id: str) -> Optional[ToolDescriptor]:
        return self._tools.get(tool_id)

    def list_tools(self) -> List[ToolDescriptor]:
        return [self._tools[tid] for tid in self._order]

    def bootstrap_tools(self, *, role: Optional[str] = None) -> List[ToolDescriptor]:
        role_low = str(role or "").strip().lower()
        out = []
        for t in self.list_tools():
            if not t.bootstrap:
                continue
            if t.roles and role_low and role_low not in {r.lower() for r in t.roles}:
                continue
            out.append(t)
        return out

    def discover_tools(
        self,
        query: str,
        *,
        role: Optional[str] = None,
        domain: Optional[str] = None,
        limit: int = 8,
        db: Optional[sqlite3.Connection] = None,
        session_id: str = "",
    ) -> List[Dict[str, Any]]:
        """Score catalog tools deterministically by intent tags, name, and description."""
        q_tokens = _tokenize(query)
        role_low = str(role or "").strip().lower()
        dom_low = str(domain or "").strip().lower()
        scored: List[tuple[float, ToolDescriptor, List[str]]] = []

        for tool in self.list_tools():
            if tool.roles and role_low and role_low not in {r.lower() for r in tool.roles}:
                continue
            if tool.domains and dom_low and dom_low not in {d.lower() for d in tool.domains}:
                continue

            tag_tokens = set()
            for tag in tool.intent_tags:
                tag_tokens.update(_tokenize(tag))
            name_tokens = _tokenize(f"{tool.tool_id} {tool.name}")
            desc_tokens = _tokenize(tool.description)

            score = 0.0
            matched: List[str] = []
            for tok in q_tokens:
                if tok in tag_tokens:
                    score += 3.0
                    matched.append(f"tag:{tok}")
                elif tok in name_tokens:
                    score += 2.0
                    matched.append(f"name:{tok}")
                elif tok in desc_tokens:
                    score += 1.0
                    matched.append(f"desc:{tok}")

            if score > 0.0 or (not q_tokens and tool.bootstrap):
                scored.append((score, tool, matched))

        scored.sort(key=lambda item: (-item[0], item[1].tool_id))
        results = [
            {
                **tool.to_dict(),
                "score": round(score, 3),
                "matched": sorted(set(matched)),
            }
            for score, tool, matched in scored[: max(1, int(limit))]
        ]

        if db is not None and results:
            for item in results[:3]:
                self.record_event(
                    db,
                    tool_id=item["tool_id"],
                    event_type="discovered",
                    session_id=session_id,
                    role=role or "",
                    query=query,
                )
        return results

    def admit_tool(
        self,
        db: sqlite3.Connection,
        *,
        session_id: str,
        tool_id: str,
        role: str = "",
        reason: str = "",
    ) -> Dict[str, Any]:
        """Policy-gated admission of a discovered tool into the current session."""
        tool = self._tools.get(tool_id)
        if tool is None:
            return {
                "success": False,
                "admitted": False,
                "tool_id": tool_id,
                "error": f"Tool '{tool_id}' is not in the REFLEX catalog",
            }
        role_low = str(role or "").strip().lower()
        if tool.roles and role_low and role_low not in {r.lower() for r in tool.roles}:
            return {
                "success": False,
                "admitted": False,
                "tool_id": tool_id,
                "error": f"Role '{role}' is not eligible for tool '{tool_id}' (allowed: {list(tool.roles)})",
            }
        ensure_reflex_schema(db)
        now = _utc_now()
        db.execute(
            """
            INSERT INTO reflex_admissions (session_id, tool_id, role, reason, admitted_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(session_id, tool_id) DO UPDATE SET
                role = excluded.role,
                reason = excluded.reason,
                admitted_at = excluded.admitted_at
            """,
            (session_id, tool_id, role, reason, now),
        )
        db.execute(
            """
            INSERT INTO reflex_tool_events (session_id, role, tool_id, event_type, query, created_at)
            VALUES (?, ?, ?, 'admitted', ?, ?)
            """,
            (session_id, role, tool_id, reason, now),
        )
        db.commit()
        return {
            "success": True,
            "admitted": True,
            "session_id": session_id,
            "tool": tool.to_dict(),
            "admitted_at": now,
        }

    def admitted_tools(self, db: sqlite3.Connection, session_id: str) -> List[str]:
        try:
            rows = db.execute(
                "SELECT tool_id FROM reflex_admissions WHERE session_id = ? ORDER BY admitted_at ASC",
                (session_id,),
            ).fetchall()
            return [r[0] for r in rows]
        except sqlite3.OperationalError:
            return []

    def record_event(
        self,
        db: sqlite3.Connection,
        *,
        tool_id: str,
        event_type: str,
        session_id: str = "",
        role: str = "",
        query: str = "",
    ) -> None:
        ensure_reflex_schema(db)
        db.execute(
            """
            INSERT INTO reflex_tool_events (session_id, role, tool_id, event_type, query, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (session_id, role, tool_id, event_type, query, _utc_now()),
        )
        db.commit()

    def usage_stats(self, db: sqlite3.Connection) -> List[Dict[str, Any]]:
        try:
            rows = db.execute(
                """
                SELECT tool_id, event_type, COUNT(*) AS cnt
                FROM reflex_tool_events
                GROUP BY tool_id, event_type
                ORDER BY cnt DESC, tool_id ASC
                """
            ).fetchall()
            return [{"tool_id": r[0], "event_type": r[1], "count": r[2]} for r in rows]
        except sqlite3.OperationalError:
            return []

    def suggest_tool_hints(
        self,
        board: Any,
        task_payload: Dict[str, Any],
        parent_hints: List[str],
    ) -> Optional[List[str]]:
        """Implements `EnginePorts.tool_hints_provider`; the author's own hints win."""
        explicit = list(task_payload.get("tool_hints") or [])
        if explicit:
            return list(dict.fromkeys([*explicit, *parent_hints]))
        query = " ".join(
            str(task_payload.get(k) or "")
            for k in ("title", "description", "phase_type", "domain")
        )
        hits = self.discover_tools(
            query,
            role=task_payload.get("assigned_to") or task_payload.get("created_by"),
            domain=task_payload.get("domain"),
            limit=4,
        )
        suggested = [h["tool_id"] for h in hits if h["score"] >= 2.0]
        merged = list(dict.fromkeys([*parent_hints, *suggested]))
        return merged or None

    def wire_ports(self, ports: EnginePorts) -> EnginePorts:
        if ports.tool_hints_provider is None:
            ports.tool_hints_provider = self.suggest_tool_hints
        if ports.claim_tool_hints_provider is None:
            ports.claim_tool_hints_provider = lambda board, task: self.suggest_tool_hints(
                board, task, []
            )
        return ports


def reflex_manifest_entry(engine: Optional[ReflexEngine] = None) -> Dict[str, Any]:
    return {
        "module": "reflex",
        "layer": "thalamus_module",
        "optional": True,
        "enabled": engine is not None,
        "catalog_size": len(engine) if engine is not None else 0,
        "actions": ["discover_tools", "admit_tool", "reflex_stats"],
        "ports_wired": ["tool_hints_provider", "claim_tool_hints_provider"],
        "local_settings_required": "tool catalog descriptors (empty by default)",
    }


__all__ = [
    "ReflexEngine",
    "ToolDescriptor",
    "ensure_reflex_schema",
    "reflex_manifest_entry",
]
