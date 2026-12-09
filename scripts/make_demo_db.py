#!/usr/bin/env python3
"""Build the demo board shipped inside THALAMUS β.

Synthetic rows only: no VETKA task is copied here. The schema mirrors the
live board for the tables the viewer reads, so the demo exercises the same
code path as a real task_board.db.

Run from the repo root: python3 scripts/make_demo_db.py
"""
import json
import os
import sqlite3
from datetime import datetime, timedelta

OUT = os.path.join(
    os.path.dirname(__file__), "..", "src-tauri", "resources", "task_board_demo.db"
)

SCHEMA = """
CREATE TABLE tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT DEFAULT '',
  priority INTEGER DEFAULT 3, status TEXT DEFAULT 'pending',
  phase_type TEXT DEFAULT 'build', complexity TEXT DEFAULT 'medium',
  project_id TEXT DEFAULT '', assigned_to TEXT DEFAULT '',
  agent_type TEXT DEFAULT '', assigned_at TEXT DEFAULT '',
  created_by TEXT DEFAULT '', created_at TEXT NOT NULL,
  started_at TEXT DEFAULT '', completed_at TEXT DEFAULT '',
  closed_at TEXT DEFAULT '', commit_hash TEXT DEFAULT '',
  commit_message TEXT DEFAULT '', extra TEXT DEFAULT '{}',
  updated_at TEXT DEFAULT '', domain TEXT DEFAULT ''
);
CREATE TABLE task_edges (
  id INTEGER PRIMARY KEY, source_id TEXT NOT NULL, target_id TEXT NOT NULL,
  predicate TEXT NOT NULL, created_by TEXT NOT NULL DEFAULT 'unknown',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now'))
);
CREATE TABLE task_pins (
  pin_id TEXT PRIMARY KEY, role_id TEXT NOT NULL, task_id TEXT NOT NULL,
  context_summary TEXT NOT NULL DEFAULT '', files_modified TEXT NOT NULL DEFAULT '[]',
  next_steps TEXT NOT NULL DEFAULT '',
  pinned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now')),
  unpinned_at TEXT
);
CREATE TABLE notifications (
  id TEXT PRIMARY KEY, target_role TEXT NOT NULL, source_role TEXT DEFAULT '',
  task_id TEXT DEFAULT '', message TEXT NOT NULL, ntype TEXT NOT NULL DEFAULT 'custom',
  created_at TEXT NOT NULL, read_at TEXT, target_session TEXT DEFAULT '',
  sender_model TEXT DEFAULT ''
);
CREATE TABLE debriefs (
  id INTEGER PRIMARY KEY, task_id TEXT, agent_id TEXT NOT NULL, session_id TEXT DEFAULT '',
  model_tier TEXT DEFAULT '', domain TEXT DEFAULT '', q1_bugs TEXT DEFAULT '',
  q2_worked TEXT DEFAULT '', q3_idea TEXT DEFAULT '', q4_handoff TEXT DEFAULT '',
  q5_hot_files TEXT DEFAULT '', q6_project TEXT DEFAULT '', subsystems TEXT DEFAULT '[]',
  created_at TEXT DEFAULT (datetime('now')), q5_experience TEXT DEFAULT ''
);
"""

BASE = datetime(2026, 11, 20, 9, 0, 0)

# (title, project, status, priority, parent index, day offset, description)
TASKS = [
    ("THALAMUS β v0.1: read-only viewer of task_board.db", "THALAMUS-BETA", "done_main", 1, None, 0,
     "A standalone desktop viewer: task hierarchy, full task record, search and filters. React + Tauri, SQLite opened read-only."),
    ("Recon: boundary of a standalone THALAMUS", "THALAMUS-BETA", "done_main", 2, 0, 1,
     "Measure what the board pulls from VETKA by real imports: 151 files / 72 145 lines through package __init__; the boundary is drawn by imports, not folders."),
    ("Rust DB layer: read-only open + WAL snapshot fallback", "THALAMUS-BETA", "done_main", 2, 0, 2,
     "The picked board is never written to. If a WAL database cannot be read read-only, copy db + -wal + -shm to a temp snapshot and read the copy."),
    ("Tree queries: parent from extra JSON + task_edges", "THALAMUS-BETA", "done_main", 2, 2, 3,
     "parent_task_id lives in tasks.extra; named relations live in task_edges (related_to, depends_on, duplicate_of, supersedes, regression_of, next_after)."),
    ("UI: Y is time, X is depth", "THALAMUS-BETA", "verified", 2, 0, 4,
     "The CUT index window's discipline: the vertical axis is time only. Tasks are ordered by created_at; branches grow right by depth."),
    ("Details panel: the whole record on click", "THALAMUS-BETA", "done_main", 3, 0, 5,
     "Identity, people, dates, landing commit, the rest of extra as key/value, the active pin, recent letters, the debrief row, subtree count."),
    ("Search and status filters", "THALAMUS-BETA", "done_main", 3, 0, 6,
     "Local filter over loaded nodes for v0.1; SQL LIKE on the Rust side with escaped wildcards."),
    ("Package the dmg for Apple Silicon", "THALAMUS-BETA", "done_main", 2, 0, 7,
     "bun run tauri build produces the .app and a .dmg. Unsigned: right-click -> Open on first launch."),
    ("CI: macOS Intel dmg and Windows exe", "THALAMUS-BETA", "pending", 2, 0, 8,
     "GitHub Actions matrix: macos-13 for the Intel dmg, windows-latest for the exe. The friend has both machines."),
    ("User guide for the friend", "THALAMUS-BETA", "pending", 3, 0, 9,
     "How to open a board, where the demo lives, what read-only means, the two Gatekeeper/SmartScreen warnings."),
    ("v0.2: canvas spine with zoom by time", "THALAMUS-BETA", "hold", 3, 0, 10,
     "The list is honest but flat. Next: canvas time spine with pixels-per-day zoom, edges drawn as elbows, collapse on the canvas."),
    ("v0.2: pins and letters as first-class panels", "THALAMUS-BETA", "pending", 3, 0, 11,
     "The handoff layer is why THALAMUS exists. Show pins, unread letters and their targets without opening the details of each task."),
    ("CUT: multicam seam brief", "CUT-DEMO", "done_main", 2, None, 2,
     "One call gives the editing agent every fact for choosing a cut in a window: people, whose turn, voice tracks, pose, scale, words, frames."),
    ("CUT: index module moved to its own repo", "CUT-DEMO", "done_main", 2, 12, 3,
     "cut_index / cut_edit / cut_mcp split with a redirect shim; the player UI stays in ui/."),
    ("CUT: heads over encoders doc", "CUT-DEMO", "done_main", 2, 12, 4,
     "Facts stay layers, judgements become trainable heads. Probe plan: shot-scale head on stored vectors vs rule R0, leave-one-file-out."),
    ("CUT: shot-scale probe report", "CUT-DEMO", "done_main", 2, 14, 5,
     "No head beats rule R0 on held-out files. Negative result recorded with the numbers."),
    ("CUT: multicam camera-choice head H5", "CUT-DEMO", "needs_fix", 2, 14, 6,
     "Labels from operator edits, control head on explicit numbers vs + EG2. The acceptance gate found a scale jump after replacement."),
    ("CUT: seam acceptance gate", "CUT-DEMO", "verified", 2, 13, 7,
     "Every removal gets a blocking verdict on the published XML: sync +0, same-person pose, scale jump, MIX L/J without video link, foreign mic bleed."),
    ("CUT: edit skills from the operator's review", "CUT-DEMO", "done_main", 2, 12, 8,
     "edit-general v3, edit-studio-multicam-game v4, show-edit-pomenyatsya v4."),
    ("CUT: rhythm root doc v5", "CUT-DOC", "done_main", 3, None, 5,
     "The PULSE layer, McKee pendulum, BPM profile per genre; JEPA correction: it was a hash stub, not a model."),
    ("CUT: genre families doc", "CUT-DOC", "done_main", 2, 19, 6,
     "Perplexity summary mapped to index routes and onboarding intake."),
    ("CUT: UI spec - the window is the palette", "CUT-DOC", "done_main", 2, 19, 7,
     "Spine = script text at 1 page = 1 minute (Courier 12), operator 07.12."),
    ("CUT: index docs brought up to the module", "CUT-DOC", "recon_done", 2, 19, 8,
     "74 commits since 20.11 are not in the canon, vision and runbook yet."),
    ("HARNESS: merge gate re-measures only failing files", "HARNESS-DEMO", "done_main", 2, None, 1,
     "When HEAD is red, re-run on BASE only the failing test files, not the whole selection: one red doubled a 22-minute gate."),
    ("HARNESS: gate selection capped by time budget", "HARNESS-DEMO", "done_main", 2, 23, 2,
     "The hub rule no longer grows with the test count; the rest goes to the nightly run."),
    ("HARNESS: wake letter never woken after a bulk read", "HARNESS-DEMO", "done_main", 2, 23, 3,
     "A letter shown in a bulk inbox read is never woken: the role that does not ack goes deaf. Fixed in the wake decision."),
    ("HARNESS: embeddings off the hash runtime", "HARNESS-DEMO", "done_main", 2, 23, 4,
     "Every consumer moved to embeddinggemma 768 behind one switch, cross-model comparison refused, the 8099 server removed."),
    ("HARNESS: zone of responsibility instead of owned_paths", "HARNESS-DEMO", "in_progress", 2, 23, 5,
     "D19 step 1: role zone lives in the roles table (results, steps, code, verification). claim warns, complete records ZONE_VIOLATION."),
    ("HARNESS: D19 step 2 - removal of owned_paths readers", "HARNESS-DEMO", "pending", 2, 28, 6,
     "Drop the old checks that still read owned_paths: the ZETA block in task_board.py and MARKER_196.3.1 in task_board_tools."),
    ("HARNESS: pin identity lifecycle", "HARNESS-DEMO", "done_main", 2, 23, 7,
     "pin_id is not identity: re-pinning replaces the row and the version guard proves the writer saw it."),
    ("HARNESS: out_of_tree complete refuses a move", "HARNESS-DEMO", "done_main", 3, 23, 8,
     "A move/archive task was refused because the claimed objects were gone - though moving them was the task. The AFTER state is now recorded as moved_to."),
    ("HARNESS: REPORT_CLOSURE traps a report branch with a binary", "HARNESS-DEMO", "done_main", 3, 23, 9,
     "A binary read as missing, a deletion cannot be staged. Re-landed from a clean branch."),
    ("HARNESS: sqlite connections leak in production code", "HARNESS-DEMO", "done_main", 3, 23, 10,
     "embedding_cache_store, embedding_service, role_memory_service, engram_cache, jepa_runtime opened connections and never closed them."),
    ("HARNESS: nightly run - new red tests", "HARNESS-DEMO", "pending", 2, 23, 11,
     "The nightly run found new reds; triage pending."),
    ("HARNESS: merge station stale locks after restart", "HARNESS-DEMO", "needs_fix", 2, 23, 12,
     "Station names repeat after a restart; cleanup of dead stations needs a liveness check."),
]

STATUSES_DONE = {"done_main", "verified"}


def main():
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    if os.path.exists(OUT):
        os.remove(OUT)
    db = sqlite3.connect(OUT)
    db.executescript(SCHEMA)

    ids = []
    for n, (title, project, status, pri, parent, day, desc) in enumerate(TASKS):
        tid = f"tb_demo_{n + 1:04d}"
        ids.append(tid)
        created = BASE + timedelta(days=day, hours=n % 7)
        done = status in STATUSES_DONE
        completed = (created + timedelta(hours=3 + n % 5)).isoformat() if done else ""
        extra = {
            "parent_task_id": ids[parent] if parent is not None else "",
            "execution_mode": "solo",
            "proof_mode": "manual",
            "tags": [project.lower(), "demo"],
        }
        if status == "pending":
            extra["blocked_by"] = "waiting for the operator's word"
        db.execute(
            "INSERT INTO tasks (id,title,description,priority,status,phase_type,complexity,"
            "project_id,assigned_to,agent_type,assigned_at,created_by,created_at,started_at,"
            "completed_at,closed_at,commit_hash,commit_message,extra,updated_at,domain) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                tid, title, desc, pri, status,
                "research" if n % 5 == 1 else "build",
                "medium" if pri < 3 else "low",
                project,
                "Zeta" if project == "THALAMUS-BETA" else ("Xi" if n % 2 else "Devin"),
                "opencode" if project == "THALAMUS-BETA" else "claude_code",
                created.isoformat() if status not in ("pending", "hold") else "",
                "Zeta",
                created.isoformat(),
                created.isoformat() if status not in ("pending", "hold") else "",
                completed,
                completed,
                f"{n + 1:06x}" * 5 if done else "",
                f"demo commit {n + 1}" if done else "",
                json.dumps(extra, ensure_ascii=False),
                (created + timedelta(hours=1)).isoformat(),
                "harness" if project != "CUT-DEMO" and project != "CUT-DOC" else "media",
            ),
        )

    edges = [
        (0, 1, "related_to", "the product and its boundary"),
        (0, 4, "related_to", "the layout question"),
        (8, 7, "depends_on", "CI needs the bundle config"),
        (9, 8, "depends_on", "the guide describes the CI artifacts"),
        (12, 13, "related_to", "seam facts feed the index module"),
        (17, 16, "related_to", "the gate verdict on the H5 head"),
        (28, 27, "depends_on", "step 2 removes what step 1 stopped reading"),
    ]
    for src, dst, pred, note in edges:
        db.execute(
            "INSERT INTO task_edges (source_id,target_id,predicate,created_by,note,created_at) "
            "VALUES (?,?,?,?,?,?)",
            (ids[src], ids[dst], pred, "Zeta", note, (BASE + timedelta(days=2)).isoformat()),
        )

    pins = [
        ("pin_demo_session_zeta", "Zeta", "session:Zeta",
         "Zeta session pin (demo): THALAMUS β v0.1 is built; dmg aarch64 is ready; CI for Intel/Windows is next. Nothing claimed in VETKA; the live board is never written to.",
         json.dumps(["docs/RECON_v0.1.md", "src-tauri/src/db.rs"]),
         "Rebuild the dmg after the demo board lands; then push and let CI build Intel + Windows."),
        ("pin_demo_task_gate", "Zeta", ids[16],
         "H5 camera-choice head: the seam gate refused a scale jump after replacement. Fix the replacement scale, then re-run the published-XML verdict.",
         json.dumps(["cut_edit/multicam.py"]),
         "Read the gate refusal, fix inside the task scope, resubmit."),
    ]
    for row in pins:
        db.execute(
            "INSERT INTO task_pins (pin_id,role_id,task_id,context_summary,files_modified,"
            "next_steps,pinned_at,unpinned_at) VALUES (?,?,?,?,?,?,?,NULL)",
            (*row, (BASE + timedelta(days=9)).isoformat()),
        )

    letters = [
        ("Zeta", "git_auto_close", ids[0], "Task seated on main\nCommit: 0d3m0d3m", "task_completed", None),
        ("Zeta", "Xi", ids[20], "Genre families doc merged. The index routes table is the part to reuse.", "task_completed", None),
        ("Zeta", "status_reconciler", ids[-1], "QA BYPASS: the task is in main and QA never gave a verdict. Human review required.", "qa_bypassed", None),
        ("Zeta", "Devin", ids[28], "D19 step 1 is verified. Step 2 can start when the board is quiet.", "custom", (BASE + timedelta(days=9)).isoformat()),
        ("Zeta", "Commander", ids[15], "The shot-scale probe is a negative result: no head beats R0 on held-out files. Keep the rule.", "custom", (BASE + timedelta(days=8)).isoformat()),
        ("Zeta", "Archivist", ids[22], "The 218 canon is behind the module by 74 commits. Bring it up before onboarding.", "custom", None),
    ]
    for i, (target, source, task_id, message, ntype, read_at) in enumerate(letters):
        db.execute(
            "INSERT INTO notifications (id,target_role,source_role,task_id,message,ntype,"
            "created_at,read_at,target_session,sender_model) VALUES (?,?,?,?,?,?,?,?,?,?)",
            (f"notif_demo_{i + 1:03d}", target, source, task_id, message, ntype,
             (BASE + timedelta(days=3 + i)).isoformat(), read_at, "", "demo-model"),
        )

    debriefs = [
        (ids[0], "Zeta", "The standalone boundary is drawn by imports, not folders: measure sys.modules, never grep the module list.",
         "Lazy package __init__ is the whole trick; a viewer does not need the MCP stack.",
         "Ship the demo board inside the binary with include_bytes: no bundle resource path to get wrong.", "Keep the read-only contract first: open READ_ONLY, snapshot for WAL."),
        (ids[3], "Zeta", "A parent id lives in extra JSON while named edges live in their own table - the tree needs both readers.",
         "Orphans and cycles must be first-class: a filtered board must never lose a task.", "The UI can stay a list until the canvas earns its place.", ""),
        (ids[24], "Xi", "The gate re-measured the whole selection on BASE when only one file was red: 22 minutes for one failure.",
         "Re-running only the failing files on BASE keeps the proof and cuts the time.", "Cap the hub rule by a time budget and give the rest to the nightly run.", ""),
    ]
    for task_id, agent, q1, q2, q3, q4 in debriefs:
        db.execute(
            "INSERT INTO debriefs (task_id,agent_id,q1_bugs,q2_worked,q3_idea,q4_handoff,"
            "q5_experience,created_at) VALUES (?,?,?,?,?,?,?,?)",
            (task_id, agent, q1, q2, q3, q4, "", (BASE + timedelta(days=10)).isoformat()),
        )

    db.commit()
    db.close()
    print("wrote", os.path.normpath(OUT))


if __name__ == "__main__":
    main()
