"""THALAMUS core: G211 false-empty mailbox guard (`mailbox_truth`).

Synced with vetka_live_03 main `src/thalamus/core/mailbox_truth.py` (2c5686b94).
Class 1 (core) — guarantees an empty unread inbox response is proven empty via
independent `_count_unread`, retries once on mismatch, fails loud on FALSE-EMPTY,
and explicitly names `session_role != role` mismatches.
"""

from __future__ import annotations

from typing import Any, Dict, Optional


def verify(
    board: Any,
    role: str,
    notifs: list,
    *,
    unread_only: bool = True,
    kind: Optional[str] = None,
    limit: int = 20,
    session_role: Optional[str] = None,
    scope: str = "page",
) -> Dict[str, Any]:
    """Cross-check an inbox response against independent unread count.

    Returns a dict of patches/warnings to merge into the inbox response;
    empty dict means nothing needs correction.
    """
    out: Dict[str, Any] = {}
    notes = []
    if session_role and session_role != role:
        out["session_role"] = session_role
        notes.append(
            f"Inbox read targeted role={role}, while session inbox summaries "
            f"track session_role={session_role} — these are different mailboxes."
        )
    # An empty answer about named ids says nothing about the rest of the mailbox.
    if scope != "ids" and unread_only and not kind and not notifs and limit > 0:
        total = board._count_unread(role)
        out["unread_total"] = total
        if total is None:
            out.update(
                success=False,
                error=(
                    f"FALSE-EMPTY GUARD: mailbox for role={role} could not be read "
                    "(unread count failed) — an empty list does NOT prove an empty inbox."
                ),
            )
        elif total > 0:
            again = board.get_notifications(
                role, unread_only=True, limit=limit, record_shown=True
            )
            if again:
                unacked = sum(1 for n in again if not n.get("read_at"))
                out.update(
                    notifications=again,
                    count=len(again),
                    shown_unacked=unacked,
                    remaining=max(0, total - len(again)),
                )
                notes.append(
                    f"First read returned 0 while {total} unread existed; "
                    f"retry returned {len(again)}."
                )
            else:
                out.update(
                    success=False,
                    error=(
                        f"FALSE-EMPTY: unread count reports {total} unread for "
                        f"role={role}, but read returned empty twice. Do not ack."
                    ),
                )
    if notes:
        out["inbox_warnings"] = notes
    return out
