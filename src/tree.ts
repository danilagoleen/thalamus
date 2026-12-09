import type { TaskNode } from "./types";

export type Row = { node: TaskNode; depth: number; hasChildren: boolean };

const byTime = (a: TaskNode, b: TaskNode) =>
  a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

/**
 * parent -> children. A node whose parent is missing (or is itself) is a root,
 * so a filtered or broken board never loses tasks.
 */
export function buildForest(nodes: TaskNode[]): Map<string | null, TaskNode[]> {
  const ids = new Set(nodes.map((n) => n.id));
  const forest = new Map<string | null, TaskNode[]>();
  for (const n of nodes) {
    const parent = n.parent_id && n.parent_id !== n.id && ids.has(n.parent_id) ? n.parent_id : null;
    const siblings = forest.get(parent) ?? [];
    siblings.push(n);
    forest.set(parent, siblings);
  }
  for (const siblings of forest.values()) siblings.sort(byTime);
  return forest;
}

/**
 * The rows the tree shows: depth-first, time-ordered inside each parent,
 * collapsed subtrees hidden. A search or status filter flattens the answer to
 * matching tasks, still in time order.
 */
export function visibleRows(
  nodes: TaskNode[],
  collapsed: Set<string>,
  query = "",
  status = "",
): Row[] {
  const q = query.trim().toLowerCase();
  if (q || status) {
    return nodes
      .filter(
        (n) =>
          (!q || n.title.toLowerCase().includes(q) || n.id.toLowerCase().includes(q)) &&
          (!status || n.status === status),
      )
      .sort(byTime)
      .map((node) => ({ node, depth: 0, hasChildren: false }));
  }

  const forest = buildForest(nodes);
  const rows: Row[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number, visible: boolean) => {
    for (const node of forest.get(parent) ?? []) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      const children = forest.get(node.id) ?? [];
      const open = visible && !collapsed.has(node.id);
      if (visible) rows.push({ node, depth, hasChildren: children.length > 0 });
      walk(node.id, depth + 1, open);
    }
  };
  walk(null, 0, true);
  // Safety net for cycles: show whatever the walk could not reach.
  for (const node of nodes) {
    if (!seen.has(node.id)) {
      seen.add(node.id);
      rows.push({ node, depth: 0, hasChildren: false });
    }
  }
  return rows;
}

export function statusCounts(nodes: TaskNode[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const n of nodes) out[n.status] = (out[n.status] ?? 0) + 1;
  return out;
}
