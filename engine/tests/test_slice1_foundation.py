"""Slice 1 foundation unit tests for standalone thalamus-engine.

Covers every module moved in Slice 1:
- clock, contract, fts_query, board_connections, notify_address, paths
- runtime_junk, inline_reports, task_repo, migrate, lineage, store
- debrief_mixin, board_base (TaskBoardBase + EnginePorts seams)
"""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from thalamus.core import (
    clock,
    contract,
    fts_query,
    inline_reports,
    migrate,
    notify_address,
    paths,
    runtime_junk,
    task_repo,
)
from thalamus.core.board_base import (
    RepeatedFailureGuard,
    TaskBoardBase,
    _generate_task_id,
)
from thalamus.core.ports import EnginePorts
from thalamus.core.store import SCHEMA_VERSION_LATEST


def _make_task(
    tid: str,
    title: str = "Sample task",
    *,
    status: str = "pending",
    project_id: str = "DEMO",
    parent_task_id: str | None = None,
    description: str = "",
    extra_fields: dict | None = None,
) -> dict:
    task = {
        "id": tid,
        "title": title,
        "description": description,
        "priority": 2,
        "status": status,
        "phase_type": "build",
        "complexity": "medium",
        "project_id": project_id,
        "domain": "architect",
        "created_at": clock.now_utc_iso(),
        "tags": ["core"],
        "dependencies": [],
    }
    if parent_task_id is not None:
        task["parent_task_id"] = parent_task_id
    if extra_fields:
        task.update(extra_fields)
    return task


class TestClockAndContract:
    def test_utc_clock_and_parse_ts(self):
        iso = clock.now_utc_iso()
        parsed = clock.parse_ts(iso)
        assert parsed is not None
        assert parsed.tzinfo == timezone.utc
        assert clock.parse_ts("2026-12-14T10:00:00Z").tzinfo == timezone.utc
        assert clock.parse_ts("2026-12-14T10:00:00", naive_tz="utc").tzinfo == timezone.utc
        assert clock.parse_ts("") is None
        assert clock.parse_ts("not-a-timestamp") is None

    def test_stale_horizon_minutes_reads_both_shapes(self):
        mins, _ = clock._stale_horizon_minutes({"merge_budgets": {"no_gate": True}})
        assert mins == clock.MERGE_NO_GATE_HORIZON_MIN

        mins_floor, _ = clock._stale_horizon_minutes({})
        assert mins_floor == clock.MERGE_STALE_MINUTES

        mins_big, reason = clock._stale_horizon_minutes(
            {"extra": {"merge_budgets": {"gate_budget_s": 900, "js_budget_s": 600}}}
        )
        assert mins_big == 45  # (2*900 + 600 + 300) / 60 = 45
        assert "2x900s" in reason

    def test_contract_lifecycle_and_lawful_exits(self):
        assert set(contract.LIFECYCLE_TRANSITIONS.keys()) == contract.VALID_STATUSES
        for status, targets in contract.LIFECYCLE_TRANSITIONS.items():
            assert targets <= contract.VALID_STATUSES, f"bad target from {status}"
        for status in contract.LAWFUL_EXITS:
            assert status in contract.VALID_STATUSES
        assert "action=claim" in contract._lawful_exit_hint("failed")

    def test_contract_classify_updates_g68(self):
        res = contract.classify_updates(
            {"id": "tb_1", "custom_existing": 1},
            {"title": "ok", "domain": "arch", "skills": ["a@v1"], "custom_existing": 2, "bogus_key": 3},
        )
        assert set(res["accepted"]) == {"title", "domain", "skills", "custom_existing"}
        assert res["rejected"] == ["bogus_key"]

    def test_contract_reject_call_argument_leak_g71(self):
        contract._reject_call_argument_leak({"description": "clean prose"}, "add")
        with pytest.raises(ValueError, match="tail of your own tool call"):
            contract._reject_call_argument_leak(
                {"description": 'text\n<parameter name="priority">1'}, "add"
            )
        with pytest.raises(ValueError, match="tail of your own tool call"):
            contract._reject_call_argument_leak({"q1_bugs": "bug</q1_bugs>"}, "complete")

    def test_contract_result_class_and_deps(self):
        assert contract.normalize_result_class("out-of-tree") == "out_of_tree"
        with pytest.raises(ValueError):
            contract.normalize_result_class("invalid_class")
        assert contract.parse_none_reason("duplicate_of=tb_123") == ("duplicate_of", "tb_123")
        with pytest.raises(ValueError):
            contract.parse_none_reason("obsolete")
        assert contract.deps_satisfied({"a": "done_main", "b": "pending"}, "any") == (True, ["b"])
        assert contract.deps_satisfied({"a": "done_main", "b": "pending"}, "all") == (False, ["b"])
        assert contract.is_goal_task({"tags": ["GOAL", "core"]}) is True
        assert contract.capsule_reveal_raw({"capsule": {"reveal_at": "2026-12-31"}}) == "2026-12-31"


class TestBoardAddressedSafetyAndSeams:
    def test_notify_address_and_paths_isolate_temp_board(self, tmp_path):
        prod_db = tmp_path / "prod" / "task_board.db"
        temp_db = tmp_path / "scratch" / "temp.db"

        assert notify_address.is_production_board(prod_db, production_db=prod_db) is True
        assert notify_address.is_production_board(temp_db, production_db=prod_db) is False
        assert notify_address.is_production_board(None, production_db=prod_db) is False

        home, _ = notify_address.resolve_signals_home(temp_db, production_db=prod_db)
        assert home == temp_db.parent
        assert notify_address.resolve_signals_home(None, production_db=prod_db)[0] is None
        assert notify_address.should_emit_bus(temp_db, production_db=prod_db)[0] is False
        assert notify_address.should_emit_bus(prod_db, production_db=prod_db)[0] is True

        written = paths._fire_done_main_triggers("tb_999", board_db=temp_db, production_db=prod_db)
        assert len(written) == 3
        for p in written:
            assert p.parent == temp_db.parent
            assert p.read_text(encoding="utf-8") == "tb_999"
        # Production directory must remain completely untouched
        assert not prod_db.parent.exists()
        # Unknown board address refuses loudly
        assert paths._fire_done_main_triggers("tb_999", board_db=None, production_db=prod_db) == []

    def test_runtime_junk_split_and_hygiene(self):
        kept, junk = runtime_junk.split_junk(
            ["src/app.py", "data/chat_history.json", "CLAUDE.md", "docs/notes.md"]
        )
        assert kept == ["src/app.py", "docs/notes.md"]
        assert junk == ["data/chat_history.json", "CLAUDE.md"]

        verdict_ok = runtime_junk.hygiene_verdict("all_dirty", [], ["CLAUDE.md"])
        assert verdict_ok is not None and verdict_ok["success"] is True

        verdict_refuse = runtime_junk.hygiene_verdict("explicit", [], ["CLAUDE.md"])
        assert verdict_refuse is not None and verdict_refuse["success"] is False

    def test_task_repo_seam_fail_loud_and_injected_resolver(self, tmp_path):
        main_checkout = tmp_path / "main_repo"
        side_checkout = tmp_path / "side_repo"
        main_checkout.mkdir()
        side_checkout.mkdir()

        # Empty project_id uses main root
        assert task_repo.task_repo({"project_id": ""}, root=main_checkout) == main_checkout
        # Non-empty project_id without resolver fails loud
        with pytest.raises(KeyError):
            task_repo.task_repo({"project_id": "SIDE"}, root=main_checkout)
        # Injected resolver works cleanly
        resolved = task_repo.task_repo(
            {"project_id": "SIDE"},
            resolver=lambda pid: side_checkout if pid == "SIDE" else (_ for _ in ()).throw(KeyError(pid)),
            root=main_checkout,
        )
        assert resolved == side_checkout
        # Legacy label TEST falls back to main_root for non-report verify_root
        assert task_repo.verify_root({"project_id": "TEST"}, is_report=False, root=main_checkout) == main_checkout


class TestStorageMigrationsLineageAndDebrief:
    def test_fresh_board_migrations_1_to_14_and_roles_seam(self, tmp_path):
        synced_dbs = []
        ports = EnginePorts(on_sync_roles=lambda conn: synced_dbs.append(conn))
        board = TaskBoardBase(board_file=tmp_path / "board.db", ports=ports)
        try:
            assert board._get_schema_version() == SCHEMA_VERSION_LATEST
            assert len(synced_dbs) == 1

            tables = {
                r[0]
                for r in board.db.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            expected_tables = {
                "tasks", "tasks_fts", "settings", "meta", "notifications",
                "agents", "audit_log", "memories", "memory_snapshots",
                "memory_calls", "memories_fts", "task_pins", "engram_cache",
                "engram_cache_fts", "token_usage", "reflex_events",
                "task_edges", "debriefs", "debriefs_fts", "task_reports",
            }
            assert expected_tables <= tables

            # Verify Migration 14 VIRTUAL generated column parent_task_id works
            child = _make_task("tb_child", "Child", parent_task_id="tb_root")
            board._save_task(child)
            row = board.db.execute(
                "SELECT parent_task_id FROM tasks WHERE id = ?", ("tb_child",)
            ).fetchone()
            assert row[0] == "tb_root"
        finally:
            board.close()

    def test_fts5_search_and_bracket_fallback(self, tmp_path):
        board = TaskBoardBase(board_file=tmp_path / "fts.db")
        try:
            board._save_task(
                _make_task(
                    "tb_fts_1",
                    "[CONTENT] THALAMUS standalone engine extraction",
                    description="SQLite WAL migrations and FTS5 fallback",
                )
            )
            hits = board.search_fts("THALAMUS standalone")
            assert len(hits) == 1
            assert hits[0]["task_id"] == "tb_fts_1"

            # Raw fts5_fetchall with brackets triggers safe quote fallback instead of OperationalError
            raw_rows = fts_query.fts5_fetchall(
                board.db,
                "SELECT task_id FROM tasks_fts WHERE tasks_fts MATCH ?",
                ("[CONTENT] THALAMUS:",),
                empty=[],
            )
            assert [r[0] for r in raw_rows] == ["tb_fts_1"]
        finally:
            board.close()

    def test_threaded_connections_concurrent_reads_and_writes(self, tmp_path):
        board = TaskBoardBase(board_file=tmp_path / "threads.db")
        errors: list[Exception] = []

        def worker(idx: int) -> None:
            try:
                for step in range(25):
                    tid = f"tb_t{idx}_{step}"
                    board._save_task(_make_task(tid, f"Thread {idx} task {step}"))
                    loaded = board.get_task(tid)
                    assert loaded is not None and loaded["id"] == tid
            except Exception as exc:
                errors.append(exc)

        try:
            threads = [threading.Thread(target=worker, args=(i,)) for i in range(4)]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
            assert errors == []
            assert len(board._load_all_tasks()) == 100
        finally:
            board.close()
        assert board.db is None

    def test_lineage_edges_traversal_and_roadmap_export(self, tmp_path):
        board = TaskBoardBase(board_file=tmp_path / "lineage.db")
        try:
            board._save_task(_make_task("tb_1", "Root Goal", status="in_progress"))
            board._save_task(_make_task("tb_2", "Child A", status="done_main", parent_task_id="tb_1"))
            board._save_task(_make_task("tb_3", "Child B", status="pending", parent_task_id="tb_1"))
            board._save_task(_make_task("tb_4", "Grandchild", status="verified", parent_task_id="tb_2"))
            board._save_task(_make_task("tb_5", "Related Peer", status="pending"))

            edge1 = board.link_tasks("tb_1", "tb_5", "related_to", created_by="Zeta", note="peer")
            assert edge1["created"] is True
            edge1_dup = board.link_tasks("tb_1", "tb_5", "related_to", created_by="Zeta")
            assert edge1_dup["created"] is False

            with pytest.raises(ValueError):
                board.link_tasks("tb_1", "tb_1", "related_to")
            with pytest.raises(ValueError):
                board.link_tasks("tb_1", "tb_5", "not_a_predicate")

            assert [t["id"] for t in board.get_subtasks("tb_1")] == ["tb_2", "tb_3"]
            assert [t["id"] for t in board.get_ancestors("tb_4")] == ["tb_2", "tb_1"]
            assert [t["id"] for t in board.get_siblings("tb_2")] == ["tb_3"]
            assert board.get_siblings("tb_1") == []

            tree = board.get_tree("DEMO")
            assert set(tree["roots"]) == {"tb_1", "tb_5"}
            assert {"parent": "tb_1", "child": "tb_2"} in tree["edges"]

            roadmap = board.roadmap_export("tb_1")
            assert roadmap["success"] is True
            assert roadmap["task_count"] == 5
            assert "- [x] Child A [tb_2]" in roadmap["content"]
            assert "(via related_to)" in roadmap["content"]
        finally:
            board.close()

    def test_inline_reports_atomic_write_and_purge(self, tmp_path):
        board = TaskBoardBase(board_file=tmp_path / "reports.db")
        try:
            task = _make_task(
                "tb_rep_1",
                "Architecture Recon",
                status="claimed",
                extra_fields={"result_class": "report"},
            )
            board._save_task(task)
            old_closed = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
            task["status"] = "done_main"
            task["closed_at"] = old_closed
            ok = board._save_task(task, inline_report=("claimed", "# Findings\nAll clean.", False))
            assert ok is True

            stored = inline_reports.read(board.db, "tb_rep_1")
            assert stored is not None
            assert stored["body"] == "# Findings\nAll clean."
            assert stored["keep"] is False

            dry = inline_reports.purge(board, days=14, dry_run=True)
            assert dry["count"] == 1 and dry["dropped_count"] == 0

            applied = inline_reports.purge(board, days=14, dry_run=False)
            assert applied["dropped_count"] == 1
            after = inline_reports.read(board.db, "tb_rep_1")
            assert after is not None and after["body"] is None and after["dropped_at"]
        finally:
            board.close()

    def test_debrief_routing_seams_and_readback(self, tmp_path):
        l2_calls = []
        auto_calls = []
        ports = EnginePorts(
            on_debrief_l2_store=lambda *args: l2_calls.append(args),
            on_debrief_auto_task=lambda payload, b, tid: (auto_calls.append((payload, tid)) or True),
        )
        board = TaskBoardBase(board_file=tmp_path / "debrief.db", ports=ports)
        try:
            task = _make_task(
                "tb_deb_1",
                "Cut store seam",
                extra_fields={
                    "handoff_note": "Watch migration ordering",
                    "commit_manifest": {"touched": ["engine/thalamus/core/store.py"]},
                },
            )
            answers = board._resolve_debrief_answers(
                task,
                q1_bugs="Duplicate migration 2 found",
                q2_worked="Injected EnginePorts cleanly",
                q3_idea="Add SQLite cosine embeddings",
                q5_hot_files="stale_typed_path.py",
            )
            # commit_manifest.touched overrides typed q5_hot_files
            assert answers[3] == "Watch migration ordering"
            assert answers[4] == "engine/thalamus/core/store.py"

            result: dict = {}
            saved = board._persist_debrief_or_shout(
                task_id="tb_deb_1",
                answers=answers,
                role="Zeta",
                domain="architect",
                session_id="sess_1",
                result=result,
            )
            assert saved is True
            assert result["debrief_saved"] is True
            assert len(l2_calls) == 3  # q1, q2, q3
            assert len(auto_calls) == 1  # only q1 has board=True

            records = board.query_debriefs(agent_id="Zeta", limit=5)
            assert len(records) == 1
            assert records[0]["q4_handoff"] == "Watch migration ordering"
            assert "debriefs" in records[0]["sources"]

            board._set_debrief_counters("Zeta", 3, 0)
            assert board._get_debrief_counters("Zeta") == (3, 0)
        finally:
            board.close()

    def test_json_sqlite_migrate_verify_export_roundtrip(self, tmp_path):
        src_json = tmp_path / "legacy_board.json"
        db_path = tmp_path / "migrated.db"
        exported_json = tmp_path / "exported.json"
        src_json.write_text(
            json.dumps(
                {
                    "tasks": {
                        "tb_m1": _make_task("tb_m1", "First migrated task"),
                        "tb_m2": _make_task("tb_m2", "Second migrated task", status="done_main"),
                    },
                    "settings": {"max_concurrent": 4},
                }
            ),
            encoding="utf-8",
        )

        mig = migrate.migrate_json_to_sqlite(src_json, db_path)
        assert mig["success"] is True and mig["migrated"] == 2

        ver = migrate.verify_migration(src_json, db_path)
        assert ver["success"] is True and ver["count_match"] is True

        exp = migrate.export_sqlite_to_json(db_path, exported_json)
        assert exp["success"] is True and exp["exported"] == 2
        assert json.loads(exported_json.read_text(encoding="utf-8"))["settings"]["max_concurrent"] == 4

    def test_generate_task_id_and_repeated_failure_guard(self):
        id1 = _generate_task_id()
        id2 = _generate_task_id()
        assert id1 != id2 and id1.startswith("tb_")

        guard = RepeatedFailureGuard(threshold=2, cooldown_seconds=60)
        first = guard.record("Zeta", "complete", "tb_1", "missing hash")
        assert first["alert"] is False
        second = guard.record("Zeta", "complete", "tb_1", "missing hash")
        assert second["alert"] is True
        assert "REPEATED_FAILURE" in second["message"]
