"""THALAMUS module (Class 2): Role & Fleet Registry mechanism.

Provides the portable role-registry, callsign resolution, captain routing,
and role telemetry mechanism without shipping any Class 3 local roster.
An empty registry is permissive (no roster gating); once a caller loads
their own role definitions (from JSON or dict), strict validation and
default domain/project/verifier/report_to routing activate automatically.
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence

from ..core.ports import EnginePorts


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass(frozen=True)
class RoleEntry:
    """Single role definition supplied by the operator's local config (Class 3)."""

    callsign: str
    function: str = ""
    domain: str = ""
    default_project: str = ""
    captain: str = ""
    is_captain: bool = False
    is_verifier: bool = False
    client_type: str = ""
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "callsign": self.callsign,
            "function": self.function,
            "domain": self.domain,
            "default_project": self.default_project,
            "captain": self.captain,
            "is_captain": self.is_captain,
            "is_verifier": self.is_verifier,
            "client_type": self.client_type,
            "metadata": dict(self.metadata),
        }


def ensure_role_telemetry_schema(db: sqlite3.Connection) -> None:
    """Create the optional Class 2 `role_telemetry` table idempotently."""
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS role_telemetry (
            callsign TEXT PRIMARY KEY,
            last_model TEXT DEFAULT '',
            last_cli TEXT DEFAULT '',
            last_session_at TEXT DEFAULT '',
            claim_count INTEGER DEFAULT 0,
            last_claim_at TEXT DEFAULT '',
            complete_count INTEGER DEFAULT 0,
            last_complete_at TEXT DEFAULT '',
            recent_paths_json TEXT DEFAULT '[]'
        );
        """
    )
    db.commit()


class RoleRegistry:
    """Portable role/fleet registry mechanism (ships with empty default roster)."""

    def __init__(self, entries: Optional[Sequence[RoleEntry]] = None) -> None:
        self._by_lower: Dict[str, RoleEntry] = {}
        self._order: List[str] = []
        for entry in entries or ():
            self.register(entry)

    def register(self, entry: RoleEntry) -> RoleEntry:
        callsign = str(entry.callsign or "").strip()
        if not callsign:
            raise ValueError("RoleEntry.callsign must be non-empty")
        key = callsign.lower()
        if key not in self._by_lower:
            self._order.append(key)
        self._by_lower[key] = entry
        return entry

    def load_from_dict(self, payload: Dict[str, Any]) -> int:
        """Load roles from `{roles: [...]}` or `{callsign: {...}}` dict."""
        count = 0
        raw_roles = payload.get("roles", payload)
        if isinstance(raw_roles, list):
            for item in raw_roles:
                if not isinstance(item, dict) or not item.get("callsign"):
                    continue
                self.register(
                    RoleEntry(
                        callsign=str(item["callsign"]).strip(),
                        function=str(item.get("function") or ""),
                        domain=str(item.get("domain") or ""),
                        default_project=str(item.get("default_project") or ""),
                        captain=str(item.get("captain") or ""),
                        is_captain=bool(item.get("is_captain", False)),
                        is_verifier=bool(item.get("is_verifier", False)),
                        client_type=str(item.get("client_type") or ""),
                        metadata=dict(item.get("metadata") or {}),
                    )
                )
                count += 1
        elif isinstance(raw_roles, dict):
            for callsign, spec in raw_roles.items():
                if not isinstance(spec, dict):
                    continue
                self.register(
                    RoleEntry(
                        callsign=str(spec.get("callsign") or callsign).strip(),
                        function=str(spec.get("function") or ""),
                        domain=str(spec.get("domain") or ""),
                        default_project=str(spec.get("default_project") or ""),
                        captain=str(spec.get("captain") or ""),
                        is_captain=bool(spec.get("is_captain", False)),
                        is_verifier=bool(spec.get("is_verifier", False)),
                        client_type=str(spec.get("client_type") or ""),
                        metadata=dict(spec.get("metadata") or {}),
                    )
                )
                count += 1
        return count

    def load_from_json(self, path: Path) -> int:
        """Load role definitions from an external JSON file (Class 3 local config)."""
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError(f"Role registry JSON at {path} must be an object")
        return self.load_from_dict(data)

    def __len__(self) -> int:
        return len(self._by_lower)

    def list_callsigns(self) -> List[str]:
        return [self._by_lower[k].callsign for k in self._order]

    def list_entries(self) -> List[RoleEntry]:
        return [self._by_lower[k] for k in self._order]

    def get(self, callsign: Optional[str]) -> Optional[RoleEntry]:
        key = str(callsign or "").strip().lower()
        return self._by_lower.get(key) if key else None

    def valid_roles(self) -> Optional[List[str]]:
        """Return canonical callsigns if roster is populated, else None (no gating)."""
        if not self._by_lower:
            return None
        return self.list_callsigns()

    def resolve_role(self, role: Optional[str]) -> Optional[str]:
        """Resolve and validate a callsign against the loaded roster."""
        cleaned = str(role or "").strip()
        if not cleaned:
            return None
        if not self._by_lower:
            return cleaned
        entry = self._by_lower.get(cleaned.lower())
        if entry is None:
            known = ", ".join(self.list_callsigns())
            raise ValueError(f"Unknown role '{cleaned}'. Registered roles: [{known}]")
        return entry.callsign

    def is_lawful_claim_name(self, name: str) -> bool:
        """Accept `<callsign>` or `<callsign>:<subworker>` when roster is loaded."""
        cleaned = str(name or "").strip()
        if not cleaned:
            return False
        if not self._by_lower:
            return True
        base = cleaned.split(":", 1)[0].strip().lower()
        return base in self._by_lower

    def role_default_domain(self, callsign: str) -> Optional[str]:
        entry = self.get(callsign)
        return entry.domain or None if entry else None

    def role_default_project(self, callsign: str) -> Optional[str]:
        entry = self.get(callsign)
        return entry.default_project or None if entry else None

    def captains_for(self, role_or_domain: str) -> List[str]:
        """Return captain callsign(s) for a role or domain."""
        entry = self.get(role_or_domain)
        if entry and entry.captain:
            cap = self.get(entry.captain)
            return [cap.callsign if cap else entry.captain]
        dom = str(role_or_domain or "").strip().lower()
        caps = [
            e.callsign
            for e in self.list_entries()
            if e.is_captain and (not dom or e.domain.lower() == dom)
        ]
        if caps:
            return caps
        return [e.callsign for e in self.list_entries() if e.is_captain]

    def default_verifier_for(self, domain: str) -> Optional[str]:
        dom = str(domain or "").strip().lower()
        for e in self.list_entries():
            if e.is_verifier and dom and e.domain.lower() == dom:
                return e.callsign
        for e in self.list_entries():
            if e.is_verifier:
                return e.callsign
        return None

    def resolve_report_to(
        self,
        role: Optional[str],
        domain: Optional[str],
        created_by: str,
    ) -> List[str]:
        targets: List[str] = []
        if role:
            targets.extend(self.captains_for(role))
        if not targets and domain:
            targets.extend(self.captains_for(domain))
        if not targets and created_by:
            resolved = self.get(created_by)
            if resolved:
                targets.append(resolved.callsign)
        seen = set()
        out: List[str] = []
        for t in targets:
            if t and t not in seen:
                seen.add(t)
                out.append(t)
        return out

    # --- Optional SQLite telemetry ---

    def record_session(
        self,
        db: sqlite3.Connection,
        callsign: str,
        *,
        model: str = "",
        cli: str = "",
    ) -> None:
        ensure_role_telemetry_schema(db)
        now = _utc_now()
        db.execute(
            """
            INSERT INTO role_telemetry (callsign, last_model, last_cli, last_session_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(callsign) DO UPDATE SET
                last_model = excluded.last_model,
                last_cli = excluded.last_cli,
                last_session_at = excluded.last_session_at
            """,
            (callsign, model, cli, now),
        )
        db.commit()

    def record_complete(
        self,
        db: sqlite3.Connection,
        callsign: str,
        paths: Iterable[str] = (),
    ) -> None:
        ensure_role_telemetry_schema(db)
        now = _utc_now()
        recent = list(dict.fromkeys(str(p) for p in paths if p))[:25]
        db.execute(
            """
            INSERT INTO role_telemetry (callsign, complete_count, last_complete_at, recent_paths_json)
            VALUES (?, 1, ?, ?)
            ON CONFLICT(callsign) DO UPDATE SET
                complete_count = role_telemetry.complete_count + 1,
                last_complete_at = excluded.last_complete_at,
                recent_paths_json = excluded.recent_paths_json
            """,
            (callsign, now, json.dumps(recent)),
        )
        db.commit()

    def role_card(self, db: sqlite3.Connection, callsign: str) -> Dict[str, Any]:
        entry = self.get(callsign)
        canonical = entry.callsign if entry else callsign
        telemetry: Dict[str, Any] = {}
        try:
            row = db.execute(
                """
                SELECT last_model, last_cli, last_session_at,
                       claim_count, last_claim_at, complete_count,
                       last_complete_at, recent_paths_json
                FROM role_telemetry WHERE callsign = ?
                """,
                (canonical,),
            ).fetchone()
            if row:
                telemetry = {
                    "last_model": row[0],
                    "last_cli": row[1],
                    "last_session_at": row[2],
                    "claim_count": row[3],
                    "last_claim_at": row[4],
                    "complete_count": row[5],
                    "last_complete_at": row[6],
                    "recent_paths": json.loads(row[7] or "[]"),
                }
        except sqlite3.OperationalError:
            pass
        return {
            "callsign": canonical,
            "registered": entry is not None,
            "role": entry.to_dict() if entry else None,
            "telemetry": telemetry,
        }

    def wire_ports(self, ports: EnginePorts) -> EnginePorts:
        """Attach role registry hooks onto an EnginePorts instance (non-destructive)."""
        if ports.valid_roles_provider is None:
            ports.valid_roles_provider = self.valid_roles
        if ports.resolve_role_hook is None:
            ports.resolve_role_hook = self.resolve_role
        if ports.is_lawful_claim_name is None:
            ports.is_lawful_claim_name = self.is_lawful_claim_name
        if ports.captain_resolver is None:
            ports.captain_resolver = self.captains_for
        if ports.role_default_domain_provider is None:
            ports.role_default_domain_provider = self.role_default_domain
        if ports.role_default_project_provider is None:
            ports.role_default_project_provider = self.role_default_project
        if ports.default_verifier_for_new_task is None:
            ports.default_verifier_for_new_task = self.default_verifier_for
        if ports.resolve_report_to_hook is None:
            ports.resolve_report_to_hook = self.resolve_report_to
        if ports.on_role_table_complete is None:
            def _on_complete(result, board, task_id, commit_hash, worktree_path):
                task = board.get_task(task_id) or {}
                who = str(task.get("closed_by") or task.get("assigned_to") or "").strip()
                if who:
                    self.record_complete(board.db, who, task.get("closure_files") or ())
            ports.on_role_table_complete = _on_complete
        return ports


def registry_manifest_entry(registry: Optional[RoleRegistry] = None) -> Dict[str, Any]:
    return {
        "module": "role_registry",
        "layer": "thalamus_module",
        "optional": True,
        "enabled": registry is not None,
        "registered_roles_count": len(registry) if registry is not None else 0,
        "actions": ["roles_list", "role_card"],
        "ports_wired": [
            "valid_roles_provider",
            "resolve_role_hook",
            "is_lawful_claim_name",
            "captain_resolver",
            "role_default_domain_provider",
            "role_default_project_provider",
            "default_verifier_for_new_task",
            "resolve_report_to_hook",
            "on_role_table_complete",
        ],
        "local_settings_required": "operator role roster (JSON/dict, empty by default)",
    }


__all__ = [
    "RoleEntry",
    "RoleRegistry",
    "ensure_role_telemetry_schema",
    "registry_manifest_entry",
]
