"""THALAMUS module: structured debrief canon store, ENGRAM L1 routing, and readback.

Extracted from vetka_live_03/src/thalamus/core/debrief_mixin.py (commit 33c4b6d0e).
Class 2 (THALAMUS module) — memory & experience capture shipped with THALAMUS.

Seams created for back-port:
- `self.ports.on_debrief_l2_store` replaces the hardcoded
  `src.orchestration.resource_learnings.get_learning_store` import.
- `self.ports.on_debrief_auto_task` replaces the hardcoded
  `src.services.smart_debrief._create_auto_tasks` import.
- Canonical debrief schema constants (`_DEBRIEF_EVERY_N`, `_DEBRIEF_QUESTIONS`,
  `_DEBRIEF_MACHINE_FIELDS`, `_DEBRIEF_ANSWER_FIELDS`, `_DEBRIEF_GENUS`,
  `_ENGRAM_KIND_TO_FIELD`) are defined directly on `DebriefMixin` so the mixin
  is self-contained.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from .clock import now_utc_iso
from .contract import _reject_call_argument_leak

logger = logging.getLogger(__name__)


class DebriefMixin:
    """Canon `debriefs` + `debriefs_fts` + `engram_cache` routing and readback."""

    _DEBRIEF_EVERY_N: int = 3
    _DEBRIEF_QUESTIONS: Dict[str, str] = {
        "q1_bugs": (
            "What's broken? Bugs you noticed — including outside your zone. "
            "Stale code, broken tools, bad process that everyone walks past?"
        ),
        "q2_worked": (
            "What unexpectedly worked? A workaround or pattern worth making standard?"
        ),
        "q3_idea": (
            "What idea came to mind that nobody asked about? "
            "What would you do with 2 more hours?"
        ),
        "q4_handoff": (
            "What must the next agent holding your callsign know before they "
            "touch anything? The trap you only found the hard way."
        ),
    }
    _DEBRIEF_MACHINE_FIELDS: Tuple[str, ...] = ("q5_hot_files",)
    _DEBRIEF_ANSWER_FIELDS: Tuple[str, ...] = (
        tuple(_DEBRIEF_QUESTIONS) + _DEBRIEF_MACHINE_FIELDS
    )
    _DEBRIEF_GENUS: Dict[str, Dict[str, Any]] = {
        "q1_bugs": {"genus": "bug", "memory": True, "board": True, "upd": False},
        "q2_worked": {"genus": "worked", "memory": True, "board": False, "upd": True},
        "q3_idea": {"genus": "idea", "memory": True, "board": False, "upd": False},
        "q4_handoff": {"genus": "handoff", "memory": True, "board": False, "upd": True},
    }
    _ENGRAM_KIND_TO_FIELD: Dict[str, str] = {
        spec["genus"]: field_name for field_name, spec in _DEBRIEF_GENUS.items()
    }

    def _ensure_debriefs_table(self) -> None:
        """Lazily create the canon `debriefs` store + FTS5 mirror."""
        self.db.executescript(
            """
            CREATE TABLE IF NOT EXISTS debriefs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                task_id TEXT,
                agent_id TEXT NOT NULL,
                session_id TEXT DEFAULT '',
                model_tier TEXT DEFAULT '',
                domain TEXT DEFAULT '',
                q1_bugs TEXT DEFAULT '',
                q2_worked TEXT DEFAULT '',
                q3_idea TEXT DEFAULT '',
                q4_handoff TEXT DEFAULT '',
                q5_hot_files TEXT DEFAULT '',
                q6_project TEXT DEFAULT '',
                subsystems TEXT DEFAULT '[]',
                created_at TEXT DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_debriefs_task ON debriefs(task_id);
            CREATE INDEX IF NOT EXISTS idx_debriefs_agent ON debriefs(agent_id);
            CREATE INDEX IF NOT EXISTS idx_debriefs_created ON debriefs(created_at);
            CREATE VIRTUAL TABLE IF NOT EXISTS debriefs_fts USING fts5(
                task_id UNINDEXED,
                agent_id UNINDEXED,
                q1_bugs,
                q2_worked,
                q3_idea,
                q4_handoff,
                q5_hot_files,
                q6_project,
                tokenize='unicode61'
            );
            """
        )
        cols = {
            r[1] for r in self.db.execute("PRAGMA table_info(debriefs)").fetchall()
        }
        if "q5_experience" not in cols:
            self.db.execute(
                "ALTER TABLE debriefs ADD COLUMN q5_experience TEXT DEFAULT ''"
            )

    def _ensure_debrief_counters_table(self) -> None:
        self.db.execute(
            "CREATE TABLE IF NOT EXISTS debrief_counters ("
            "role TEXT PRIMARY KEY, "
            "completions INTEGER NOT NULL DEFAULT 0, "
            "missed INTEGER NOT NULL DEFAULT 0, "
            "updated_at TEXT)"
        )

    @staticmethod
    def _resolve_debrief_answers(
        task: Optional[Dict[str, Any]],
        q1_bugs: Optional[str] = None,
        q2_worked: Optional[str] = None,
        q3_idea: Optional[str] = None,
        q4_handoff: Optional[str] = None,
        q5_hot_files: Optional[str] = None,
    ) -> Tuple[str, str, str, str, str]:
        """Resolve debrief answers once (explicit > task record > accumulated handoff).

        Enforces `commit_manifest.touched` precedence for `q5_hot_files` and
        blocks call-argument XML tail leaks (G71).
        """
        task = task or {}
        manifest = task.get("commit_manifest") or {}
        touched = manifest.get("touched") if isinstance(manifest, dict) else None
        typed = q5_hot_files or task.get("q5_hot_files") or ""
        if isinstance(touched, (list, tuple)) and touched:
            hot = ", ".join(str(p) for p in touched)
            if typed and typed != hot:
                logger.info(
                    "[DebriefCore] MARKER_DEBRIEF_MEASURED_NOT_TYPED: hot files "
                    "taken from commit_manifest.touched (%d paths), not from the "
                    "%d chars sent by the caller",
                    len(touched),
                    len(typed),
                )
        else:
            hot = typed

        answers = (
            q1_bugs or task.get("q1_bugs") or "",
            q2_worked or task.get("q2_worked") or "",
            q3_idea or task.get("q3_idea") or "",
            q4_handoff or task.get("q4_handoff") or task.get("handoff_note") or "",
            hot,
        )
        _reject_call_argument_leak(
            dict(
                zip(
                    ("q1_bugs", "q2_worked", "q3_idea", "q4_handoff", "q5_hot_files"),
                    answers,
                )
            ),
            "complete (debrief)",
        )
        return answers

    def _persist_debrief_or_shout(
        self,
        *,
        task_id: str,
        answers: tuple,
        role: str,
        domain: str,
        session_id: str,
        result: Dict[str, Any],
        context: str = "complete",
    ) -> bool:
        """Persist debrief to canon store or explicitly flag `debrief_lost` in result."""
        q1, q2, q3, q4, q5 = answers
        saved = False
        err: Optional[BaseException] = None
        try:
            stats = (
                self._route_debrief(
                    task_id=task_id,
                    q1=q1,
                    q2=q2,
                    q3=q3,
                    q4=q4,
                    q5=q5,
                    role=role or "unknown",
                    domain=domain or "research",
                    session_id=session_id or task_id,
                )
                or {}
            )
            saved = bool(stats.get("debriefs"))
        except Exception as deb_err:
            err = deb_err

        if saved:
            result["debrief_saved"] = True
            result.pop("debrief_lost", None)
            return True

        result["debrief_saved"] = False
        result["debrief_lost"] = True
        result["debrief_answers"] = {
            "q1": q1,
            "q2": q2,
            "q3": q3,
            "q4": q4,
            "q5": q5,
        }
        logger.warning(
            "[TaskBoard] DEBRIEF_LOST: task=%s role=%s context=%s — answers were "
            "provided but did NOT reach the canon `debriefs` table (%s).",
            task_id,
            role or "unknown",
            context,
            err or "no row written",
        )
        return False

    def _get_debrief_counters(self, role: str) -> Tuple[int, int]:
        try:
            self._ensure_debrief_counters_table()
            row = self.db.execute(
                "SELECT completions, missed FROM debrief_counters WHERE role = ?",
                (role,),
            ).fetchone()
            return (int(row[0]), int(row[1])) if row else (0, 0)
        except Exception as cnt_err:
            logger.debug("[TaskBoard] debrief counter read failed: %s", cnt_err)
            return (0, 0)

    def _set_debrief_counters(
        self, role: str, completions: int, missed: int
    ) -> None:
        try:
            self._ensure_debrief_counters_table()
            with self.db:
                self.db.execute(
                    "INSERT OR REPLACE INTO debrief_counters "
                    "(role, completions, missed, updated_at) VALUES (?, ?, ?, ?)",
                    (role, int(completions), int(missed), now_utc_iso()),
                )
        except Exception as cnt_err:
            logger.debug("[TaskBoard] debrief counter write failed: %s", cnt_err)

    def _route_debrief(
        self,
        task_id: str,
        q1: str,
        q2: str,
        q3: str,
        role: str = "unknown",
        domain: str = "research",
        session_id: str = "default",
        q4: str = "",
        q5: str = "",
        q6: str = "",
    ) -> Dict[str, Any]:
        """Route debrief answers to canon SQLite + ENGRAM L1 + optional L2/auto-task ports."""
        stats: Dict[str, Any] = {
            "engram": 0,
            "qdrant": 0,
            "auto_task": False,
            "debriefs": 0,
            "fts": 0,
            "attribution_missing": False,
        }

        norm_role = (role or "").strip()
        if not norm_role or norm_role.lower() in ("unknown", "none"):
            norm_role = "unknown"
            stats["attribution_missing"] = True
            logger.warning(
                "[DebriefCore] task=%s debrief has no owner — experience will not "
                "be returned to any role",
                task_id,
            )

        # 0. Canon store (`debriefs` + `debriefs_fts`)
        try:
            self._ensure_debriefs_table()
            by_name = {
                "q1_bugs": q1,
                "q2_worked": q2,
                "q3_idea": q3,
                "q4_handoff": q4,
                "q5_hot_files": q5,
                "q6_project": q6,
            }
            cols = list(self._DEBRIEF_ANSWER_FIELDS)
            answers = [(by_name.get(c) or "")[:2000] for c in cols]
            names = ", ".join(cols)
            holes = ", ".join("?" for _ in cols)
            self.db.execute(
                f"INSERT INTO debriefs "
                f"(task_id, agent_id, session_id, model_tier, domain, {names}, subsystems) "
                f"VALUES (?, ?, ?, ?, ?, {holes}, ?)",
                (task_id, norm_role, session_id, "", domain, *answers, "[]"),
            )
            self.db.execute(
                f"INSERT INTO debriefs_fts (task_id, agent_id, {names}) "
                f"VALUES (?, ?, {holes})",
                (task_id, norm_role, *answers),
            )
            self.db.commit()
            stats["debriefs"] = 1
            stats["fts"] = 1
        except Exception as db_err:
            stats["debriefs_error"] = str(db_err)[:300]
            logger.warning(
                "[DebriefCore] task=%s role=%s canon `debriefs` INSERT FAILED: %s",
                task_id,
                norm_role,
                db_err,
            )

        # 1. ENGRAM L1 cache (inside board SQLite DB)
        try:
            if q1:
                self.db.execute(
                    "INSERT OR REPLACE INTO engram_cache "
                    "(key, value, category, source_learning_id, match_count) VALUES (?,?,?,?,?)",
                    (
                        f"{norm_role}::debrief::bug::{session_id}",
                        q1[:500],
                        "danger",
                        f"debrief_q1:{session_id}",
                        0,
                    ),
                )
                stats["engram"] += 1
            if q2:
                self.db.execute(
                    "INSERT OR REPLACE INTO engram_cache "
                    "(key, value, category, source_learning_id, match_count) VALUES (?,?,?,?,?)",
                    (
                        f"{norm_role}::debrief::worked::{session_id}",
                        q2[:500],
                        "architecture",
                        f"debrief_q2:{session_id}",
                        0,
                    ),
                )
                stats["engram"] += 1
            if q3:
                self.db.execute(
                    "INSERT OR REPLACE INTO engram_cache "
                    "(key, value, category, source_learning_id, match_count) VALUES (?,?,?,?,?)",
                    (
                        f"{norm_role}::debrief::idea::{session_id}",
                        q3[:500],
                        "pattern",
                        f"debrief_q3:{session_id}",
                        0,
                    ),
                )
                stats["engram"] += 1
            self.db.commit()
        except Exception as e_err:
            logger.debug("[DebriefCore] ENGRAM routing failed: %s", e_err)

        ports = getattr(self, "ports", None)

        # 2. Optional L2 vector backend seam (replaces hardcoded resource_learnings)
        l2_hook = getattr(ports, "on_debrief_l2_store", None) if ports is not None else None
        if l2_hook is not None:
            try:
                files: List[str] = []
                if q1:
                    l2_hook(
                        f"[BUG] {q1}",
                        "pitfall",
                        task_id,
                        session_id,
                        files,
                        {"source": "debrief_q1", "agent": norm_role},
                    )
                    stats["qdrant"] += 1
                if q2:
                    l2_hook(
                        f"[WORKED] {q2}",
                        "pattern",
                        task_id,
                        session_id,
                        files,
                        {"source": "debrief_q2", "agent": norm_role},
                    )
                    stats["qdrant"] += 1
                if q3:
                    l2_hook(
                        f"[IDEA] {q3}",
                        "architecture",
                        task_id,
                        session_id,
                        files,
                        {"source": "debrief_q3", "agent": norm_role},
                    )
                    stats["qdrant"] += 1
            except Exception as l2_err:
                logger.debug("[DebriefCore] L2 store hook failed (non-blocking): %s", l2_err)

        # 3. Optional auto-task hook seam (replaces hardcoded smart_debrief._create_auto_tasks)
        board_fields = [
            f for f, spec in self._DEBRIEF_GENUS.items() if spec.get("board")
        ]
        board_answers = {
            "q1_bugs": q1,
            "q2_worked": q2,
            "q3_idea": q3,
            "q4_handoff": q4,
        }
        auto_task_hook = (
            getattr(ports, "on_debrief_auto_task", None) if ports is not None else None
        )
        if auto_task_hook is not None and any(board_answers.get(f) for f in board_fields):
            try:
                report_payload = {
                    "agent_callsign": norm_role,
                    "domain": domain,
                    "lessons_learned": [q1] if q1 else [],
                    "q2_worked": "",
                    "recommendations": [],
                }
                created = auto_task_hook(report_payload, self, task_id)
                stats["auto_task"] = bool(created)
            except Exception as sd_err:
                logger.debug("[DebriefCore] auto-task hook failed: %s", sd_err)

        return stats

    def _check_debrief_silence(
        self, min_completes: int = 3, days: int = 7
    ) -> List[Dict[str, Any]]:
        """Canary: warn if >=min_completes closed recently with 0 ENGRAM debrief rows."""
        if self.db is None:
            return []
        warnings: List[Dict[str, Any]] = []
        try:
            cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
            row = self.db.execute(
                "SELECT COUNT(*) FROM tasks "
                "WHERE (status LIKE 'done%' OR status = 'need_qa' OR status = 'verified') "
                "AND updated_at >= ?",
                (cutoff,),
            ).fetchone()
            completes = row[0] if row else 0
            debrief_row = self.db.execute(
                "SELECT COUNT(*) FROM engram_cache WHERE key LIKE '%debrief%'"
            ).fetchone()
            debrief_count = debrief_row[0] if debrief_row else 0
            if completes >= min_completes and debrief_count == 0:
                warnings.append(
                    {
                        "type": "debrief_silence",
                        "completes": completes,
                        "min_threshold": min_completes,
                        "days": days,
                        "message": (
                            f"Canary: {completes} completes but 0 ENGRAM debrief records "
                            f"in last {days} days — routing may be dead"
                        ),
                    }
                )
        except Exception as exc:
            logger.debug("[DebriefCore] _check_debrief_silence failed: %s", exc)
        return warnings

    def query_debriefs(self, agent_id: str = "", limit: int = 10) -> List[Dict[str, Any]]:
        """Merge canon `debriefs` rows with legacy `engram_cache` rows keyed by (agent, session)."""
        if self.db is None:
            return []

        def _blank(agent: str, session: str) -> Dict[str, Any]:
            rec: Dict[str, Any] = {
                "task_id": "",
                "agent_id": agent,
                "session_id": session,
                "domain": "",
                "created_at": "",
                "sources": [],
            }
            rec.update({f: "" for f in self._DEBRIEF_ANSWER_FIELDS})
            return rec

        merged: Dict[tuple, Dict[str, Any]] = {}

        # Canon store wins
        try:
            self._ensure_debriefs_table()
            fields = ", ".join(self._DEBRIEF_ANSWER_FIELDS)
            sql = (
                f"SELECT task_id, agent_id, session_id, domain, created_at, {fields} "
                "FROM debriefs "
            )
            params: tuple = ()
            if agent_id:
                sql += "WHERE agent_id = ? "
                params = (agent_id,)
            sql += "ORDER BY id DESC LIMIT ?"
            rows = self.db.execute(sql, params + (max(limit, 1) * 10,)).fetchall()
            for r in rows:
                key = (r[1], r[2])
                rec = merged.setdefault(key, _blank(r[1], r[2]))
                rec["task_id"] = rec["task_id"] or (r[0] or "")
                rec["domain"] = rec["domain"] or (r[3] or "")
                rec["created_at"] = rec["created_at"] or (r[4] or "")
                for i, field_name in enumerate(self._DEBRIEF_ANSWER_FIELDS):
                    if not rec[field_name] and r[5 + i]:
                        rec[field_name] = r[5 + i]
                if "debriefs" not in rec["sources"]:
                    rec["sources"].append("debriefs")
        except Exception as exc:
            logger.debug("[DebriefCore] query_debriefs canon read failed: %s", exc)

        # Fill gaps from ENGRAM L1
        try:
            if agent_id:
                erows = self.db.execute(
                    "SELECT key, value FROM engram_cache WHERE key LIKE ? "
                    "ORDER BY rowid DESC LIMIT ?",
                    (f"{agent_id}::debrief::%", max(limit, 1) * 30),
                ).fetchall()
            else:
                erows = self.db.execute(
                    "SELECT key, value FROM engram_cache WHERE key LIKE '%::debrief::%' "
                    "ORDER BY rowid DESC LIMIT ?",
                    (max(limit, 1) * 30,),
                ).fetchall()
            for key_str, value in erows:
                parts = str(key_str).split("::")
                if len(parts) < 4:
                    continue
                field_name = self._ENGRAM_KIND_TO_FIELD.get(parts[2])
                if not field_name or not value:
                    continue
                rec = merged.setdefault(
                    (parts[0], "::".join(parts[3:])),
                    _blank(parts[0], "::".join(parts[3:])),
                )
                if not rec[field_name]:
                    rec[field_name] = value
                if "engram" not in rec["sources"]:
                    rec["sources"].append("engram")
        except Exception as exc:
            logger.debug("[DebriefCore] query_debriefs engram read failed: %s", exc)

        records = [
            r
            for r in merged.values()
            if any(r[f] for f in self._DEBRIEF_ANSWER_FIELDS)
        ]
        records.sort(key=lambda r: r["created_at"], reverse=True)
        return records[:limit]
