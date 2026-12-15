"""THALAMUS Class 2 pluggable modules.

Modules in this package extend the zero-dependency Class 1 `thalamus.core` engine
with optional capabilities: role/fleet registry, REFLEX hints & admission,
role memory/recall/forget, wake pulse & dispatcher, client hook layouts,
workplaces & verification gates, and optional Qdrant vector acceleration.

Every third-party client library is imported lazily inside the module that uses it
so `thalamus.core` stays 100% dependency-free and G173-safe. Zero Class 3 local
settings (rosters, local project paths, media profiles) are bundled here.
"""

from __future__ import annotations

from .bundle import ThalamusModuleBundle
from .client_layouts import ClientLayout, ClientLayoutRegistry
from .memory import MemoryStore
from .qdrant_backend import QdrantConfig, QdrantVectorBackend, build_vector_backend, qdrant_manifest_entry
from .reflex import ReflexEngine, ToolDescriptor
from .registry import RoleEntry, RoleRegistry
from .wake import WakeDispatcher, WakePulse, read_pulse, write_pulse
from .workplaces import GateVerdict, WorkplaceManager

__all__ = [
    "ClientLayout",
    "ClientLayoutRegistry",
    "GateVerdict",
    "MemoryStore",
    "QdrantConfig",
    "QdrantVectorBackend",
    "ReflexEngine",
    "RoleEntry",
    "RoleRegistry",
    "ThalamusModuleBundle",
    "ToolDescriptor",
    "WakeDispatcher",
    "WakePulse",
    "WorkplaceManager",
    "build_vector_backend",
    "qdrant_manifest_entry",
    "read_pulse",
    "write_pulse",
]
