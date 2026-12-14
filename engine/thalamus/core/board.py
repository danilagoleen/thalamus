"""THALAMUS core: unified standalone `TaskBoard` engine.

Composes all six de-knotted core mixins (`AddMixin`, `ClaimMixin`, `CompleteMixin`,
`NotifyMixin`, `UpdateMixin`, `HeartbeatMixin`) on top of `TaskBoardBase` (storage,
schema 1..14, FTS5, lineage, debriefs, and threaded SQLite connections).

Class 1 (core) — runs full `add_task -> claim_task -> complete_task` lifecycle with
zero `mcp` package imports, zero external repo dependencies, and zero local settings.
"""

from __future__ import annotations

from .add_mixin import AddMixin
from .board_base import TaskBoardBase
from .claim_mixin import ClaimMixin
from .complete_mixin import CompleteMixin
from .dedup_mixin import DedupMixin


class TaskBoard(
    AddMixin,
    ClaimMixin,
    CompleteMixin,
    DedupMixin,
    TaskBoardBase,
):
    """Complete standalone THALAMUS board engine."""


__all__ = ["TaskBoard"]
