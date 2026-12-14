"""THALAMUS core: task lineage, predicate edges, traversal API, and roadmap projection.

Extracted from vetka_live_03/src/thalamus/core/lineage.py (commit 33c4b6d0e).
Class 1 (core) — pure stdlib, zero external imports.
"""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

logger = logging.getLogger("THALAMUS_TASK_BOARD")

_TB_PATTERN = re.compile(r"\[tb_[0-9_]+\]")
_CHECKBOX_RE = re.compile(r"^- \[([x~ ])\]\s+(.+)$")


class LineageMixin:
    """Parent/child lineage, explicit predicate edges, and read-only roadmap export."""

    # MARKER_213.TASK_EDGES_V1 + MARKER_DEBRIEF_REGRESSION_IS_AN_EDGE + MARKER_QUEUE_CHAIN
    TASK_EDGE_PREDICATES = frozenset(
        {
            "duplicate_of",
            "supersedes",
            "depends_on",
            "related_to",
            "regression_of",
            "next_after",
        }
    )

    _TRAVERSAL_MAX_DEPTH = 100

    def link_tasks(
        self,
        source_id: str,
        target_id: str,
        predicate: str,
        created_by: str = "unknown",
        note: str = "",
    ) -> Dict[str, Any]:
        """Assert an explicit task->task predicate edge (idempotent on exact triple)."""
        if predicate not in self.TASK_EDGE_PREDICATES:
            raise ValueError(
                f"Invalid predicate '{predicate}'. Must be one of: "
                f"{sorted(self.TASK_EDGE_PREDICATES)}"
            )
        if source_id == target_id:
            raise ValueError("source_id and target_id must differ (no self-links)")
        if not self.get_task(source_id):
            raise ValueError(f"source_id task not found: {source_id}")
        if not self.get_task(target_id):
            raise ValueError(f"target_id task not found: {target_id}")

        existing = self.db.execute(
            "SELECT id FROM task_edges WHERE source_id=? AND target_id=? AND predicate=?",
            (source_id, target_id, predicate),
        ).fetchone()
        if existing:
            return {
                "created": False,
                "edge_id": existing["id"],
                "source_id": source_id,
                "target_id": target_id,
                "predicate": predicate,
            }

        cur = self.db.execute(
            "INSERT INTO task_edges (source_id, target_id, predicate, created_by, note) "
            "VALUES (?, ?, ?, ?, ?)",
            (source_id, target_id, predicate, created_by or "unknown", note or ""),
        )
        self.db.commit()
        return {
            "created": True,
            "edge_id": cur.lastrowid,
            "source_id": source_id,
            "target_id": target_id,
            "predicate": predicate,
        }

    def get_task_edges(self, task_id: str) -> List[Dict[str, Any]]:
        """Return all explicit edges touching `task_id` in either direction."""
        rows = self.db.execute(
            "SELECT id, source_id, target_id, predicate, created_by, note, created_at "
            "FROM task_edges WHERE source_id=? OR target_id=? ORDER BY created_at",
            (task_id, task_id),
        ).fetchall()
        edges = []
        for r in rows:
            edges.append(
                {
                    "id": r["id"],
                    "source_id": r["source_id"],
                    "target_id": r["target_id"],
                    "predicate": r["predicate"],
                    "created_by": r["created_by"],
                    "note": r["note"],
                    "created_at": r["created_at"],
                    "direction": "outgoing" if r["source_id"] == task_id else "incoming",
                }
            )
        return edges

    @staticmethod
    def _traversal_brief(task: dict) -> Dict[str, Any]:
        """Compact node view for tree listings."""
        return {
            "id": task.get("id"),
            "title": task.get("title", ""),
            "status": task.get("status", ""),
            "parent_task_id": task.get("parent_task_id") or None,
            "project_id": task.get("project_id") or None,
            "priority": task.get("priority", 3),
        }

    def _require_task(self, task_id: str) -> dict:
        task = self.get_task(task_id)
        if not task:
            raise ValueError(f"Task {task_id} not found")
        return task

    def _query_children(self, parent_id: str) -> List[dict]:
        """SQL point-query for direct children of `parent_id`."""
        rows = self.db.execute(
            "SELECT * FROM tasks "
            "WHERE json_extract(extra, '$.parent_task_id') = ? "
            "ORDER BY created_at",
            (parent_id,),
        ).fetchall()
        return [self._row_to_task(r) for r in rows]

    def get_subtasks(self, task_id: str) -> List[Dict[str, Any]]:
        """Direct children of `task_id` (compact dicts)."""
        self._require_task(task_id)
        return [self._traversal_brief(t) for t in self._query_children(task_id)]

    def get_ancestors(self, task_id: str) -> List[Dict[str, Any]]:
        """Cycle-safe parent chain root-ward (immediate parent first)."""
        task = self._require_task(task_id)
        chain: List[Dict[str, Any]] = []
        seen = {task_id}
        current = task
        for _ in range(self._TRAVERSAL_MAX_DEPTH):
            parent_id = current.get("parent_task_id")
            if not parent_id or parent_id in seen:
                break
            parent = self.get_task(parent_id)
            if not parent:
                break
            chain.append(self._traversal_brief(parent))
            seen.add(parent_id)
            current = parent
        return chain

    def get_siblings(self, task_id: str) -> List[Dict[str, Any]]:
        """Tasks sharing the same `parent_task_id`, excluding self."""
        task = self._require_task(task_id)
        parent_id = task.get("parent_task_id")
        if not parent_id:
            return []
        return [
            self._traversal_brief(t)
            for t in self._query_children(parent_id)
            if t.get("id") != task_id
        ]

    def get_tree(self, project_id: str) -> Dict[str, Any]:
        """Full hierarchy and dependency forest for a project."""
        rows = self.db.execute(
            "SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at",
            (str(project_id),),
        ).fetchall()
        tasks = [self._row_to_task(r) for r in rows]
        ids = {t["id"] for t in tasks}
        nodes, edges, dep_edges, roots = [], [], [], []
        for t in tasks:
            nodes.append(self._traversal_brief(t))
            parent_id = t.get("parent_task_id")
            if parent_id and parent_id in ids:
                edges.append({"parent": parent_id, "child": t["id"]})
            else:
                roots.append(t["id"])
            for dep in t.get("dependencies") or []:
                if dep in ids:
                    dep_edges.append({"from": dep, "to": t["id"]})
        return {
            "project_id": str(project_id),
            "nodes": nodes,
            "edges": edges,
            "dependency_edges": dep_edges,
            "roots": roots,
        }

    def roadmap_export(
        self, root_task_id: str, write_path: Optional[str] = None
    ) -> Dict[str, Any]:
        """Export a task tree rooted at `root_task_id` as a read-only Markdown roadmap."""
        root = self.get_task(root_task_id)
        if not root:
            return {"success": False, "error": f"Root task {root_task_id} not found"}

        lines = [f"# {root.get('title', root_task_id)}"]
        if root.get("description"):
            lines.append("")
            first_line = root["description"].split("\n")[0][:200]
            lines.append(f"> {first_line}")
        lines.append("")

        seen = {root_task_id}
        self._roadmap_render_children(root_task_id, lines, indent=0, seen=seen)
        content = "\n".join(lines) + "\n"

        written_path = None
        if write_path:
            try:
                p = Path(write_path)
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(content, encoding="utf-8")
                written_path = str(p)
            except Exception as exc:
                return {"success": False, "error": f"Failed to write roadmap: {exc}"}

        count = self._roadmap_count_tree(root_task_id, seen={root_task_id})
        return {
            "success": True,
            "content": content,
            "task_count": count + 1,
            "path": written_path,
        }

    def _roadmap_related_neighbors(self, task_id: str) -> List[dict]:
        """Symmetric `related_to` edge neighbors (pure read)."""
        neighbors = []
        for edge in self.get_task_edges(task_id):
            if edge.get("predicate") != "related_to":
                continue
            other = (
                edge["target_id"]
                if edge["direction"] == "outgoing"
                else edge["source_id"]
            )
            task = self.get_task(other)
            if task:
                neighbors.append(task)
        return neighbors

    def _roadmap_render_children(
        self,
        parent_id: str,
        lines: list,
        indent: int,
        seen: Optional[Set[str]] = None,
    ) -> None:
        if seen is None:
            seen = {parent_id}
        nodes = [(c, False) for c in self._query_children(parent_id)]
        nodes += [(n, True) for n in self._roadmap_related_neighbors(parent_id)]
        for child, via_edge in nodes:
            task_id = child.get("id", "")
            if task_id in seen:
                continue
            seen.add(task_id)
            status = child.get("status", "")
            title = child.get("title", "Untitled")
            commit = child.get("commit_hash", "")
            heading_ids = child.get("heading_ids") or []

            if status in ("done_main", "done"):
                checkbox = "x"
            elif status in ("verified", "done_worktree"):
                checkbox = "~"
            else:
                checkbox = " "

            prefix = "  " * indent
            suffix = ""
            if commit:
                suffix = f" `({commit[:7]})`"
            if heading_ids:
                suffix += f" {{#{heading_ids[0]}}}"
            if via_edge:
                suffix += " (via related_to)"
            lines.append(f"{prefix}- [{checkbox}] {title} [{task_id}]{suffix}")
            self._roadmap_render_children(task_id, lines, indent + 1, seen)

    def _roadmap_count_tree(
        self, root_id: str, seen: Optional[Set[str]] = None
    ) -> int:
        if seen is None:
            seen = {root_id}
        count = 0
        nodes = list(self._query_children(root_id))
        nodes += self._roadmap_related_neighbors(root_id)
        for child in nodes:
            cid = child.get("id", "")
            if cid in seen:
                continue
            seen.add(cid)
            count += 1 + self._roadmap_count_tree(cid, seen)
        return count

    def _save_extra(self, task_id: str, extra: dict) -> None:
        """Persist `extra` JSON for a task and update in-memory cache."""
        self.db.execute(
            "UPDATE tasks SET extra = ? WHERE id = ?",
            (json.dumps(extra, default=str, ensure_ascii=False), task_id),
        )
        self.db.commit()
        task = self.tasks.get(task_id)
        if task:
            for k, v in extra.items():
                task[k] = v
            task["_extra_raw"] = extra

    def roadmap_import(
        self, md_content: str, root_task_id: Optional[str] = None
    ) -> Dict[str, Any]:
        """Parse a Markdown roadmap, wiring parent lineage or creating missing tasks."""
        created = 0
        updated = 0
        root_id = root_task_id

        parsed = []
        for line in md_content.strip().splitlines():
            if not line.strip() or line.startswith("#") or line.startswith(">"):
                continue
            stripped = line.lstrip()
            indent = (len(line) - len(stripped)) // 2
            match = _CHECKBOX_RE.match(stripped)
            if match:
                parsed.append((indent, match.group(1), match.group(2)))

        parent_stack = []
        if root_id:
            parent_stack.append((-1, root_id))

        for indent, _checkbox, rest in parsed:
            tb_match = _TB_PATTERN.search(rest)
            tb_id = tb_match.group(0)[1:-1] if tb_match else None

            if tb_match:
                title = rest[: tb_match.start()].strip().rstrip("`").strip()
            else:
                title = rest.strip().rstrip("`").strip()

            if not title:
                continue

            while parent_stack and parent_stack[-1][0] >= indent:
                parent_stack.pop()
            parent_task_id = parent_stack[-1][1] if parent_stack else None

            if tb_id:
                existing = self.get_task(tb_id)
                if existing:
                    if parent_task_id:
                        extra = dict(existing.get("_extra_raw", {}) or {})
                        extra["parent_task_id"] = parent_task_id
                        self._save_extra(tb_id, extra)
                        existing["parent_task_id"] = parent_task_id
                    updated += 1
            else:
                new_id = self.add_task(
                    title=title,
                    description="Imported from roadmap",
                    priority=3,
                    phase_type="build",
                    parent_task_id=parent_task_id,
                )
                created += 1
                tb_id = new_id

            parent_stack.append((indent, tb_id))
            if root_id is None and indent == 0:
                root_id = tb_id

        return {
            "success": True,
            "created": created,
            "updated": updated,
            "root_id": root_id or "",
        }
