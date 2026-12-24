"""THALAMUS core: which session of a role is live, and which ones were replaced.

Ported from vetka_live_03 main `src/thalamus/core/role_sessions.py` (2e09b1b20);
same `role_sessions` table and ids, so both engines can read one board file.

1. Binding a role to a new session marks its older active sessions replaced and
   sends each ONE stop letter addressed to that session.
2. Role letters without an explicit target_session go to the newest session.
3. claim and complete from a replaced session are refused; files stay on disk.

The host also guessed the caller's session from client environment variables.
Here the caller passes session_id, or the host supplies
`EnginePorts.caller_session_resolver`: the engine reads no client's environment.
"""

from __future__ import annotations

import logging
import sqlite3
import uuid
from typing import Any, Dict, Optional

from .clock import now_utc_iso

logger = logging.getLogger("THALAMUS_TASK_BOARD")

STOP_LETTER_NTYPE = "session_replaced"
STOP_LETTER_SOURCE = "session_guard"
_NO_SESSION = ("", "default", "mcp_default")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS role_sessions (
    session_id TEXT PRIMARY KEY,
    role TEXT NOT NULL,
    cli TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    bound_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    replaced_at TEXT NOT NULL DEFAULT '',
    replaced_by TEXT NOT NULL DEFAULT '',
    replaced_by_cli TEXT NOT NULL DEFAULT '',
    stop_letter_id TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_role_sessions_role_status
    ON role_sessions(role, status);
"""

# A conversation shared by two roles never changes owner on collision.
_UPSERT = """
INSERT INTO role_sessions (session_id, role, cli, model, bound_at, last_seen_at)
VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(session_id) DO UPDATE SET
    cli = CASE WHEN excluded.cli != '' THEN excluded.cli ELSE role_sessions.cli END,
    model = CASE WHEN excluded.model != '' THEN excluded.model ELSE role_sessions.model END,
    last_seen_at = excluded.last_seen_at,
    status = 'active', replaced_at = '', replaced_by = '', replaced_by_cli = '',
    stop_letter_id = ''
WHERE lower(role_sessions.role) = lower(excluded.role)
"""


def _scoped_session_id(session_id: str, role: str) -> str:
    # The name is part of the stored id: changing it orphans existing rows.
    return str(
        uuid.uuid5(uuid.NAMESPACE_URL, f"vetka:role-session:{role.casefold()}:{session_id}")
    )


def bind_role_session(
    board: Any,
    *,
    role: str,
    session_id: str,
    cli: str = "",
    model: str = "",
    now: Optional[str] = None,
) -> Dict[str, Any]:
    """Bind `role` to `session_id`; replace its older sessions and write to each."""
    who, sid = str(role or "").strip(), str(session_id or "").strip()
    if not who or not sid:
        return {"session_id": sid, "role": who, "replaced": []}
    db = board.db
    db.executescript(_SCHEMA)
    ts = now or now_utc_iso()
    cli = str(cli or "").strip().lower()
    model = str(model or "").strip()

    if db.execute(_UPSERT, (sid, who, cli, model, ts, ts)).rowcount == 0:
        sid = _scoped_session_id(sid, who)
        if db.execute(_UPSERT, (sid, who, cli, model, ts, ts)).rowcount == 0:
            raise RuntimeError("cannot reserve an independent role session binding")

    previous = db.execute(
        "SELECT session_id, cli FROM role_sessions "
        "WHERE lower(role) = lower(?) AND status = 'active' "
        "AND lower(session_id) != lower(?) ORDER BY bound_at",
        (who, sid),
    ).fetchall()
    replaced = []
    for old_sid, old_cli in previous:
        # Mark first: a letter that fails to send must not leave two live sessions.
        db.execute(
            "UPDATE role_sessions SET status = 'replaced', replaced_at = ?, "
            "replaced_by = ?, replaced_by_cli = ? WHERE session_id = ?",
            (ts, sid, cli, old_sid),
        )
        db.commit()
        letter = board.notify(
            who,
            f"role {who} moved to {cli or 'another client'} session {sid} at {ts}; "
            "stop work, do not claim",
            ntype=STOP_LETTER_NTYPE,
            source_role=STOP_LETTER_SOURCE,
            target_session=old_sid,
        )
        letter_id = str(letter.get("notification_id") or "")
        if letter_id:
            db.execute(
                "UPDATE role_sessions SET stop_letter_id = ? WHERE session_id = ?",
                (letter_id, old_sid),
            )
        else:
            logger.warning(
                "[TaskBoard] stop letter to %s session %s was not written: %s",
                who, old_sid, letter.get("error"),
            )
        replaced.append(
            {"session_id": old_sid, "cli": old_cli, "replaced_at": ts,
             "replaced_by": sid, "stop_letter_id": letter_id}
        )
    db.commit()
    return {"session_id": sid, "role": who, "cli": cli, "replaced": replaced}


def active_session_id(db: Any, role: str) -> str:
    """The newest active session bound to `role`, or ''."""
    try:
        row = db.execute(
            "SELECT session_id FROM role_sessions "
            "WHERE lower(role) = lower(?) AND status = 'active' "
            "ORDER BY last_seen_at DESC, bound_at DESC LIMIT 1",
            (str(role or "").strip(),),
        ).fetchone()
    except sqlite3.OperationalError:  # no session was ever bound on this board
        return ""
    return str(row[0]) if row else ""


def replaced_refusal(
    board: Any, *, role: str = "", session_id: Optional[str] = None
) -> Optional[str]:
    """Refusal text when the caller's session was replaced, else None."""
    who, sid = str(role or "").strip(), str(session_id or "").strip()
    if sid in _NO_SESSION:
        resolver = getattr(getattr(board, "ports", None), "caller_session_resolver", None)
        sid = str((resolver(who) if resolver is not None else "") or "").strip()
    if sid in _NO_SESSION or not who:
        return None
    try:
        row = board.db.execute(
            "SELECT session_id, role, replaced_at, replaced_by, replaced_by_cli "
            "FROM role_sessions WHERE lower(session_id) IN (lower(?), ?) "
            "AND lower(role) = lower(?) AND status = 'replaced' LIMIT 1",
            (sid, _scoped_session_id(sid, who), who),
        ).fetchone()
    except sqlite3.OperationalError:
        return None
    if row is None:
        return None
    return (
        f"SESSION_REPLACED: session {row[0]} for role {row[1]} was replaced by "
        f"{row[4] or 'another client'} session {row[3]} at {row[2]}; stop work, do not "
        "claim or complete (the new session can take over the workplace; "
        "uncommitted files stay on disk)."
    )
