"""THALAMUS Class 2 pluggable modules.

Modules in this package extend the zero-dependency Class 1 `thalamus.core` engine
with optional capabilities (e.g. Qdrant vector acceleration, role/fleet registry,
REFLEX hints, memory/recall, wake hooks, client layouts, and code-agent gates).

Every third-party client library is imported lazily inside the module that uses it
so `thalamus.core` stays 100% dependency-free and G173-safe.
"""

from __future__ import annotations

__all__ = ["qdrant_backend"]
