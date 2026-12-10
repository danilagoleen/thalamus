#!/usr/bin/env python3
"""Export the demo board to JSON for the in-browser preview (no Tauri).

The preview is a development aid: `bun run dev` in a plain browser renders the
same UI against this file. It is loaded by dynamic import, so the Tauri build
never executes it.

Run from the repo root: python3 scripts/export_mock.py
"""
import json
import os
import sqlite3

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "src-tauri", "resources", "task_board_demo.db")
OUT = os.path.join(ROOT, "src", "dev", "mock-board.json")


def rows(conn, sql, args=()):
    return [dict(r) for r in conn.execute(sql, args)]


def main():
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row

    tasks = rows(conn, "SELECT * FROM tasks ORDER BY created_at, id")
    extra_by_id = {}
    nodes = []
    for t in tasks:
        try:
            extra = json.loads(t.get("extra") or "{}")
        except ValueError:
            extra = {}
        parent = extra.get("parent_task_id") or None
        extra_by_id[t["id"]] = extra
        nodes.append(
            {
                "id": t["id"],
                "title": t["title"],
                "status": t["status"],
                "priority": t["priority"],
                "project_id": t["project_id"],
                "created_at": t["created_at"],
                "updated_at": t["updated_at"],
                "completed_at": t["completed_at"],
                "parent_id": parent,
            }
        )

    edges = rows(conn, "SELECT source_id, target_id, predicate FROM task_edges")
    pins = rows(conn, "SELECT * FROM task_pins WHERE unpinned_at IS NULL")
    letters = rows(conn, "SELECT * FROM notifications ORDER BY created_at DESC")
    debriefs = rows(conn, "SELECT * FROM debriefs")

    pin_by_task = {}
    for p in pins:
        pin_by_task.setdefault(p["task_id"], p)
    letters_by_task = {}
    for n in letters:
        letters_by_task.setdefault(n["task_id"], []).append(n)
    debrief_by_task = {}
    for d in debriefs:
        debrief_by_task.setdefault(d["task_id"], d)
    children = {}
    for n in nodes:
        if n["parent_id"]:
            children[n["parent_id"]] = children.get(n["parent_id"], 0) + 1

    details = {}
    for t in tasks:
        raw = dict(t)
        details[t["id"]] = {
            "task": raw,
            "extra": extra_by_id[t["id"]],
            "pin": pin_by_task.get(t["id"]),
            "notifications": letters_by_task.get(t["id"], []),
            "debrief": debrief_by_task.get(t["id"]),
            "children": children.get(t["id"], 0),
        }

    statuses = {}
    projects = {}
    for t in tasks:
        statuses[t["status"]] = statuses.get(t["status"], 0) + 1
        projects[t["project_id"]] = projects.get(t["project_id"], 0) + 1

    payload = {
        "info": {
            "path": "demo · task_board_demo.db (browser preview)",
            "tasks": len(tasks),
            "projects": [{"project_id": k, "count": v} for k, v in sorted(projects.items(), key=lambda kv: -kv[1])],
            "statuses": statuses,
            "pins": len(pins),
            "notifications": len(letters),
        },
        "tree": {"nodes": nodes, "edges": edges},
        "details": details,
    }

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False)
    print("wrote", OUT, f"({os.path.getsize(OUT)} bytes)")


if __name__ == "__main__":
    main()
