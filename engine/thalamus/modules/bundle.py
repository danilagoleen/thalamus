"""THALAMUS module (Class 2): Composable Module Bundle & Manifest Builder.

Composes any enabled subset of Class 2 pluggable THALAMUS modules into
`EnginePorts` without ever shipping Class 3 local settings (role rosters,
project paths, media profiles, or machine-specific scripts).
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from typing import Any, Callable, Dict, Optional

from ..core.ports import EnginePorts
from .client_layouts import ClientLayoutRegistry, client_layouts_manifest_entry
from .memory import MemoryStore, ensure_memory_schema, memory_manifest_entry
from .qdrant_backend import QdrantConfig, QdrantVectorBackend, qdrant_manifest_entry
from .reflex import ReflexEngine, ensure_reflex_schema, reflex_manifest_entry
from .registry import RoleRegistry, ensure_role_telemetry_schema, registry_manifest_entry
from .wake import WakeDispatcher, wake_manifest_entry
from .workplaces import WorkplaceManager, ensure_workplaces_schema, workplaces_manifest_entry


@dataclass
class ThalamusModuleBundle:
    """Optional Class 2 module container wired cleanly onto `TaskBoard` / `TaskBoardDoor`."""

    registry: Optional[RoleRegistry] = None
    reflex: Optional[ReflexEngine] = None
    memory: Optional[MemoryStore] = None
    wake: Optional[WakeDispatcher] = None
    client_layouts: Optional[ClientLayoutRegistry] = None
    workplaces: Optional[WorkplaceManager] = None
    qdrant: Optional[QdrantVectorBackend] = None

    @classmethod
    def default_portable(cls) -> "ThalamusModuleBundle":
        """Build a full portable Class 2 bundle with ZERO local settings (empty roster/catalog)."""
        return cls(
            registry=RoleRegistry(),
            reflex=ReflexEngine(),
            memory=MemoryStore(),
            wake=WakeDispatcher(),
            client_layouts=ClientLayoutRegistry(),
            workplaces=WorkplaceManager(),
            qdrant=None,
        )

    @classmethod
    def core_only(cls) -> "ThalamusModuleBundle":
        """Empty bundle (Class 1 core engine only, zero Class 2 modules enabled)."""
        return cls()

    def ensure_schemas(self, db: sqlite3.Connection) -> None:
        """Create SQLite tables for all enabled Class 2 modules (write path only)."""
        if self.registry is not None:
            ensure_role_telemetry_schema(db)
        if self.reflex is not None:
            ensure_reflex_schema(db)
        if self.memory is not None:
            ensure_memory_schema(db)
        if self.workplaces is not None:
            ensure_workplaces_schema(db)

    def wire_into(
        self,
        ports: Optional[EnginePorts] = None,
        *,
        db_getter: Optional[Callable[[], sqlite3.Connection]] = None,
    ) -> EnginePorts:
        """Attach every enabled module to `EnginePorts` without overwriting explicit caller hooks."""
        target = ports if ports is not None else EnginePorts()
        if self.registry is not None:
            self.registry.wire_ports(target)
        if self.reflex is not None:
            self.reflex.wire_ports(target)
        if self.memory is not None and db_getter is not None:
            self.memory.wire_ports(target, db_getter=db_getter)
        if self.wake is not None:
            self.wake.wire_ports(target)
        if self.workplaces is not None:
            self.workplaces.wire_ports(target)
        if self.qdrant is not None and target.vector_backend is None:
            target.vector_backend = self.qdrant
        return target

    def build_manifest(self) -> Dict[str, Any]:
        """Return the machine-readable THALAMUS + agents module manifest."""
        q_entry = qdrant_manifest_entry()
        q_entry["module"] = q_entry["name"]
        q_entry["enabled"] = self.qdrant is not None
        modules = [
            registry_manifest_entry(self.registry),
            reflex_manifest_entry(self.reflex),
            memory_manifest_entry(self.memory),
            wake_manifest_entry(self.wake),
            client_layouts_manifest_entry(self.client_layouts),
            workplaces_manifest_entry(self.workplaces),
            q_entry,
        ]
        return {
            "product": "THALAMUS",
            "architecture": "three_layer",
            "layers": {
                "core": "Class 1 — zero-dep SQLite board, lineage, dedup, pins, letters, FTS5",
                "thalamus_modules": "Class 2 — pluggable mechanisms (roles, REFLEX, memory, wake, layouts, workplaces, Qdrant)",
                "local_settings": "Class 3 — external operator config only (never bundled in package)",
            },
            "enabled_modules": [m["module"] for m in modules if m.get("enabled")],
            "modules": modules,
        }


__all__ = ["QdrantConfig", "ThalamusModuleBundle"]
