#!/usr/bin/env python3
"""Read-only exporter of recent real VETKA tasks for local browser dev preview.

Opens task_board.db with SQLite mode=ro (never writes, never checkpoints WAL).
Writes gitignored src/dev/real-board.json so `bun run dev` renders real tasks,
hierarchies, edges, active pins, notifications, and debriefs.
"""
from __future__ import annotations

import argparse
import json
import math
import sqlite3
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

DEFAULT_DB = Path("/Users/danilagulin/Documents/VETKA_Project/vetka_live_03/data/task_board.db")
DEFAULT_OUT = Path(__file__).resolve().parents[1] / "src" / "dev" / "real-board.json"
DEFAULT_VECTORS = Path.home() / ".vetka" / "task_vectors.json"


def extract_semantic_pairs(
    nodes: list[dict[str, Any]],
    vectors_path: Path = DEFAULT_VECTORS,
    min_cos: float = 0.44,
    top_k: int = 4,
) -> list[dict[str, Any]]:
    """Read-only extraction of compact intra-project Gemma semantic pairs."""
    if not vectors_path.is_file():
        return []
    try:
        raw = json.loads(vectors_path.read_text(encoding="utf-8"))
    except Exception:
        return []
    if not isinstance(raw, dict):
        return []

    by_proj: dict[str, list[tuple[str, list[float]]]] = {}
    for n in nodes:
        tid = n["id"]
        entry = raw.get(tid)
        if not isinstance(entry, dict):
            continue
        vec = entry.get("v")
        if not isinstance(vec, list) or not vec:
            continue
        norm = math.sqrt(sum(float(x) * float(x) for x in vec))
        if norm <= 1e-6:
            continue
        inv = 1.0 / norm
        unit = [float(x) * inv for x in vec]
        by_proj.setdefault(n["project_id"], []).append((tid, unit))

    best: dict[tuple[str, str], float] = {}
    try:
        import numpy as np  # type: ignore

        use_np = True
    except Exception:
        use_np = False

    for _proj, items in by_proj.items():
        if len(items) < 2:
            continue
        items.sort(key=lambda it: it[0])
        ids = [it[0] for it in items]
        if use_np:
            mat = np.asarray([it[1] for it in items], dtype=np.float32)
            sims = mat @ mat.T
            n = len(ids)
            for i in range(n):
                row = sims[i]
                row[i] = -1.0
                cand = np.where(row >= min_cos)[0]
                if cand.size == 0:
                    continue
                if cand.size > top_k:
                    order = np.argsort(row[cand])[::-1][:top_k]
                    cand = cand[order]
                for j in cand:
                    j_int = int(j)
                    s = float(row[j_int])
                    a, b = (ids[i], ids[j_int]) if ids[i] < ids[j_int] else (ids[j_int], ids[i])
                    if s > best.get((a, b), 0.0):
                        best[(a, b)] = s
        else:
            n = len(items)
            neighbors: list[list[tuple[int, float]]] = [[] for _ in range(n)]
            for i in range(n):
                vi = items[i][1]
                for j in range(i + 1, n):
                    vj = items[j][1]
                    s = sum(a * b for a, b in zip(vi, vj))
                    if s >= min_cos:
                        neighbors[i].append((j, s))
                        neighbors[j].append((i, s))
            for i in range(n):
                neighbors[i].sort(key=lambda p: p[1], reverse=True)
                for j, s in neighbors[i][:top_k]:
                    a, b = (ids[i], ids[j]) if ids[i] < ids[j] else (ids[j], ids[i])
                    if s > best.get((a, b), 0.0):
                        best[(a, b)] = s

    pairs = [
        {"a": a, "b": b, "sim": round(s, 3)}
        for (a, b), s in sorted(best.items(), key=lambda kv: (-kv[1], kv[0]))
    ]
    return pairs


def parse_extra(raw: Any) -> dict[str, Any]:
    if not raw or not isinstance(raw, str):
        return {}
    try:
        val = json.loads(raw)
        return val if isinstance(val, dict) else {}
    except Exception:
        return {}


def parse_ts(raw: Any) -> datetime | None:
    if not raw:
        return None
    s = str(raw).strip()
    if not s:
        return None
    try:
        if s.replace(".", "", 1).isdigit():
            return datetime.fromtimestamp(float(s), tz=timezone.utc)
        return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(timezone.utc)
    except Exception:
        return None


def export_board(db_path: Path, out_path: Path, days: int) -> dict[str, int]:
    conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row

    all_rows = [dict(r) for r in conn.execute("SELECT * FROM tasks").fetchall()]
    by_id = {r["id"]: r for r in all_rows}
    extra_by_id = {r["id"]: parse_extra(r.get("extra")) for r in all_rows}

    # Find newest timestamp to anchor the rolling window
    parsed_dates = [parse_ts(r.get("created_at")) for r in all_rows]
    max_dt = max((d for d in parsed_dates if d and d.year <= 2030), default=datetime.now(timezone.utc))
    cutoff = max_dt - timedelta(days=days)

    selected_ids: set[str] = set()
    for r in all_rows:
        dt = parse_ts(r.get("created_at"))
        if dt and dt >= cutoff:
            selected_ids.add(r["id"])

    # Also pull in active pinned task IDs so pins always resolve cleanly
    pin_rows = [
        dict(r)
        for r in conn.execute(
            "SELECT pin_id, role_id, task_id, context_summary, files_modified, next_steps, pinned_at "
            "FROM task_pins WHERE unpinned_at IS NULL ORDER BY pinned_at DESC LIMIT 100"
        ).fetchall()
    ]
    pinned_ids = {p["task_id"] for p in pin_rows if p.get("task_id")}
    for tid in pinned_ids:
        if tid in by_id:
            selected_ids.add(tid)

    # Also pull in all tasks carrying a Time Capsule (`extra.capsule`) or currently active (`claimed`/`in_progress`)
    for r in all_rows:
        ex = extra_by_id.get(r["id"], {})
        if ex.get("capsule") or (r.get("status") in ("claimed", "in_progress", "running")):
            selected_ids.add(r["id"])

    # Pull complete ancestor chains so every subtree has an intact root
    frontier = list(selected_ids)
    while frontier:
        cur = frontier.pop()
        parent = (extra_by_id.get(cur, {}).get("parent_task_id") or "").strip()
        if parent and parent in by_id and parent not in selected_ids:
            selected_ids.add(parent)
            frontier.append(parent)

    nodes = []
    project_counts: Counter[str] = Counter()
    status_counts: Counter[str] = Counter()
    for tid in selected_ids:
        r = by_id[tid]
        ex = extra_by_id[tid]
        parent = (ex.get("parent_task_id") or "").strip() or None
        proj = (r.get("project_id") or "").strip() or "(none)"
        project_counts[proj] += 1
        status_counts[r.get("status") or "unknown"] += 1
        desc_raw = (r.get("description") or "").strip()
        preview = " ".join(desc_raw.split())[:150] if desc_raw else ""
        raw_cap = ex.get("capsule")
        if isinstance(raw_cap, str):
            try:
                raw_cap = json.loads(raw_cap)
            except Exception:
                raw_cap = None
        capsule = None
        if isinstance(raw_cap, dict) and raw_cap.get("reveal_at"):
            v = raw_cap.get("verdict")
            verdict_str = v if isinstance(v, str) else (v.get("value") if isinstance(v, dict) else None)
            capsule = {
                "reveal_at": str(raw_cap.get("reveal_at")),
                "promise": raw_cap.get("promise") or None,
                "owner": raw_cap.get("owner") or None,
                "verdict": verdict_str or None,
            }
        nodes.append(
            {
                "id": r["id"],
                "title": r.get("title") or "",
                "status": r.get("status") or "pending",
                "priority": r.get("priority") if r.get("priority") is not None else 3,
                "project_id": proj,
                "assigned_to": r.get("assigned_to") or None,
                "created_by": r.get("created_by") or None,
                "domain": r.get("domain") or None,
                "phase_type": r.get("phase_type") or None,
                "created_at": r.get("created_at") or "",
                "started_at": r.get("started_at") or "",
                "updated_at": r.get("updated_at") or "",
                "completed_at": r.get("completed_at") or "",
                "closed_at": r.get("closed_at") or "",
                "commit_hash": r.get("commit_hash") or "",
                "parent_id": parent if parent in selected_ids else None,
                "result_class": ex.get("result_class") or None,
                "tags": ex.get("tags") if isinstance(ex.get("tags"), list) else [],
                "has_pin": tid in pinned_ids,
                "preview": preview,
                "capsule": capsule,
            }
        )

    edge_rows = [
        dict(r)
        for r in conn.execute(
            "SELECT source_id, target_id, predicate, created_by, note, created_at FROM task_edges"
        ).fetchall()
    ]
    edges = [
        e for e in edge_rows if e["source_id"] in selected_ids and e["target_id"] in selected_ids
    ]

    notif_rows = [
        dict(r)
        for r in conn.execute(
            "SELECT id, target_role, source_role, task_id, message, ntype, created_at, read_at "
            "FROM notifications ORDER BY created_at DESC LIMIT 80"
        ).fetchall()
    ]

    # Per-task notifications & debriefs for floating task windows
    notifs_by_task: dict[str, list[dict[str, Any]]] = {}
    for n in notif_rows:
        tid = n.get("task_id")
        if tid in selected_ids:
            notifs_by_task.setdefault(tid, []).append(n)

    debrief_by_task: dict[str, dict[str, Any]] = {}
    for d in conn.execute("SELECT * FROM debriefs").fetchall():
        dd = dict(d)
        if dd.get("task_id") in selected_ids and dd["task_id"] not in debrief_by_task:
            debrief_by_task[dd["task_id"]] = dd

    pin_by_task = {p["task_id"]: p for p in pin_rows if p.get("task_id") in selected_ids}
    children_count: Counter[str] = Counter()
    for n in nodes:
        if n["parent_id"]:
            children_count[n["parent_id"]] += 1

    details: dict[str, Any] = {}
    for tid in selected_ids:
        rec = dict(by_id[tid])
        rec.pop("extra", None)
        if isinstance(rec.get("description"), str) and len(rec["description"]) > 4000:
            rec["description"] = rec["description"][:4000] + "\n… [trimmed for dev preview]"
        ex = dict(extra_by_id[tid])
        # Trim giant audit/log/hash blobs in dev JSON so browser loads in <50ms
        for noisy in (
            "status_history",
            "commit_manifest",
            "dedup_pair",
            "recall_hits",
            "field_provenance",
            "closure_proof",
            "out_of_tree",
            "merge_result",
            "merge_worker",
            "closure_subtask",
            "debrief",
            "extra",
            "sentinel_verdict",
        ):
            ex.pop(noisy, None)
        if isinstance(ex.get("handoff_note"), str) and len(ex["handoff_note"]) > 3000:
            ex["handoff_note"] = ex["handoff_note"][-3000:]
        details[tid] = {
            "task": rec,
            "extra": ex,
            "pin": pin_by_task.get(tid),
            "notifications": notifs_by_task.get(tid, []),
            "debrief": debrief_by_task.get(tid),
            "children": children_count.get(tid, 0),
        }

    info = {
        "path": f"{db_path} (live {days}d slice)",
        "tasks": len(nodes),
        "projects": [
            {"project_id": p, "count": c} for p, c in project_counts.most_common()
        ],
        "statuses": dict(status_counts),
        "pins": len(pin_rows),
        "notifications": len(notif_rows),
        "unread_notifications": sum(1 for n in notif_rows if not n.get("read_at")),
        "edges": len(edges),
    }

    semantic_pairs = extract_semantic_pairs(nodes)

    payload = {
        "info": info,
        "tree": {"nodes": nodes, "edges": edges, "semantic_pairs": semantic_pairs},
        "pins": pin_rows,
        "notifications": notif_rows,
        "semantic_pairs": semantic_pairs,
        "details": details,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    return {
        "nodes": len(nodes),
        "edges": len(edges),
        "semantic_pairs": len(semantic_pairs),
        "pins": len(pin_rows),
        "notifications": len(notif_rows),
    }


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", type=Path, default=DEFAULT_DB)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--days", type=int, default=45)
    args = ap.parse_args()
    stats = export_board(args.db, args.out, args.days)
    print(f"Exported real board slice -> {args.out}: {stats}")
