"""THALAMUS core: safe FTS5 MATCH query helper with parse-error fallback.

Extracted from vetka_live_03/src/thalamus/core/fts_query.py (commit 33c4b6d0e).
Class 1 (core) — pure stdlib, zero external imports.
"""

from __future__ import annotations

import re
import sqlite3
from typing import Any, Callable, Sequence

_WORD = re.compile(r"\w", re.UNICODE)
_PARSE_ERRORS = ("fts5", "syntax error", "no such column", "unterminated")


def fts5_quote_query(query: str) -> str:
    """Convert raw text into a safe FTS5 MATCH query by quoting every token.

    Inside double quotes, FTS5 treats punctuation (`[ ] : + - ( ) *`) and
    operators (`AND/OR/NOT/NEAR`) literally. Embedded double quotes are
    escaped by doubling; tokens with no word characters are dropped.
    """
    tokens = [t for t in str(query or "").split() if _WORD.search(t)]
    return " ".join('"' + t.replace('"', '""') + '"' for t in tokens)


def fts5_with_fallback(
    run: Callable[[str], Any], query: str, empty: Any = None
) -> Any:
    """Run `run(query)` as-is; on an FTS5 parse error, retry once with quoted tokens.

    Intentional FTS5 syntax (AND, OR, phrases, prefix*) continues to work.
    Non-parse sqlite OperationalErrors (such as database locked) propagate.
    """
    try:
        return run(query)
    except sqlite3.OperationalError as exc:
        if not any(marker in str(exc).lower() for marker in _PARSE_ERRORS):
            raise
        safe = fts5_quote_query(query)
        if not safe:
            return empty
        return run(safe)


def fts5_fetchall(
    db: Any, sql: str, params: Sequence[Any], empty: Any = None
) -> Any:
    """Execute `db.execute(sql, params).fetchall()` with FTS5 parse fallback.

    `params[0]` must be the MATCH query string.
    """
    rest = list(params[1:])
    return fts5_with_fallback(
        lambda q: db.execute(sql, [q] + rest).fetchall(),
        params[0],
        empty=empty,
    )
