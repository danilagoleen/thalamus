/**
 * Focus order view (prototype behind a switch, off by default).
 *
 * Height in the focused group is ORDER, not date: whatever must come first stands below.
 * - Order comes only from `depends_on` and `next_after`, never from a status.
 * - Parent -> child is containment. It grows the tree upwards where no order edge objects,
 *   and gives way where one does (an open parent that waits for its child stands above it).
 * - Every other relation stands at the side, level with the task it belongs to.
 * - Tasks in a cycle have no order between them: they share a row and their edges are reported.
 * The main map is not touched: this only returns target positions, like the plain bloom.
 */
import type { Edge } from "../types";
import {
  collectBranchIds,
  type FocusBloomResult,
  type LayoutNode,
  type MaceLayout,
  type SelectedEdge,
} from "./maceLayout";

export type OrderEdge = { before: string; after: string; edge: Edge; inCycle: boolean };

export type FocusOrderResult = FocusBloomResult & {
  orderEdges: OrderEdge[];
  sideEdges: Edge[];
  rankOf: Map<string, number>;
  cycles: string[][];
};

/** Room for one title between two neighbours of the same line. */
const LABEL_STEP = 270;
/** Tasks of one row go to several lines when there are more than this. */
const PER_LINE = 3;
const MAX_LINES = 6;
const LINE_STEP = 34;
const ROW_GAP = 92;
const SIDE_MARGIN = 280;

/**
 * Which end of the edge comes first, or null when the predicate says nothing about order.
 * The two predicates are written in opposite directions on the board:
 *   A depends_on B  -> B first (A waits for B);
 *   A next_after B  -> A first (the board walks its queue source -> target, `pin_chain.queue`).
 */
export function orderOf(e: Edge): { before: string; after: string } | null {
  if (e.source_id === e.target_id) return null;
  if (e.predicate === "depends_on") return { before: e.target_id, after: e.source_id };
  if (e.predicate === "next_after") return { before: e.source_id, after: e.target_id };
  return null;
}

/** Strongly connected components (iterative Tarjan), as node -> component number. */
function components(ids: string[], out: Map<string, string[]>): Map<string, number> {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const comp = new Map<string, number>();
  const stack: string[] = [];
  let next = 0;
  let found = 0;
  for (const start of ids) {
    if (index.has(start)) continue;
    const work: { id: string; i: number }[] = [{ id: start, i: 0 }];
    while (work.length) {
      const top = work[work.length - 1];
      if (top.i === 0) {
        index.set(top.id, next);
        low.set(top.id, next++);
        stack.push(top.id);
      }
      const nb = out.get(top.id) ?? [];
      if (top.i < nb.length) {
        const to = nb[top.i++];
        if (!index.has(to)) work.push({ id: to, i: 0 });
        else if (!comp.has(to)) low.set(top.id, Math.min(low.get(top.id)!, index.get(to)!));
        continue;
      }
      work.pop();
      if (work.length) {
        const up = work[work.length - 1].id;
        low.set(up, Math.min(low.get(up)!, low.get(top.id)!));
      }
      if (low.get(top.id) === index.get(top.id)) {
        let id: string;
        do {
          id = stack.pop()!;
          comp.set(id, found);
        } while (id !== top.id);
        found++;
      }
    }
  }
  return comp;
}

/** Keep the given order, at least `gap` between neighbours, as close to `wanted` as possible. */
function spread(wanted: number[], gap: number): number[] {
  const blocks: { sum: number; n: number }[] = [];
  wanted.forEach((x, i) => {
    let b = { sum: x - i * gap, n: 1 };
    while (blocks.length && blocks[blocks.length - 1].sum / blocks[blocks.length - 1].n > b.sum / b.n) {
      const prev = blocks.pop()!;
      b = { sum: prev.sum + b.sum, n: prev.n + b.n };
    }
    blocks.push(b);
  });
  const res: number[] = [];
  for (const b of blocks) for (let k = 0; k < b.n; k++) res.push(b.sum / b.n + res.length * gap);
  return res;
}

export function computeFocusOrderTargets(
  layout: MaceLayout,
  focusIds: string[],
  selectedEdge: SelectedEdge | null = null,
): FocusOrderResult | null {
  const first = focusIds.find((id) => layout.byId.has(id));
  if (!first) return null;
  const clicked = layout.byId.get(first)!;
  const rootId = layout.byId.has(clicked.rootId) ? clicked.rootId : clicked.id;
  const coreSet = collectBranchIds(layout, rootId, false);
  coreSet.add(first);

  // The focused tree plus everything one edge away from it (and the other end of a clicked edge).
  const shown = new Set(coreSet);
  for (const id of coreSet) {
    for (const e of layout.edgesByNode.get(id) ?? []) {
      const other = e.source_id === id ? e.target_id : e.source_id;
      if (layout.byId.has(other)) shown.add(other);
    }
  }
  if (selectedEdge) {
    const ends =
      selectedEdge.kind === "parent"
        ? [selectedEdge.parentId, selectedEdge.childId]
        : [selectedEdge.edge.source_id, selectedEdge.edge.target_id];
    for (const id of ends) if (layout.byId.has(id)) shown.add(id);
  }

  const ids = [...shown].sort();
  const seen = new Set<Edge>();
  const ordered: { before: string; after: string; edge: Edge }[] = [];
  const sideEdges: Edge[] = [];
  for (const id of ids) {
    for (const e of layout.edgesByNode.get(id) ?? []) {
      if (seen.has(e) || !shown.has(e.source_id) || !shown.has(e.target_id)) continue;
      seen.add(e);
      const o = orderOf(e);
      if (o) ordered.push({ ...o, edge: e });
      else if (e.source_id !== e.target_id) sideEdges.push(e);
    }
  }

  // Cycles: their members collapse into one component and share a row.
  const hardOut = new Map<string, string[]>();
  for (const o of ordered) hardOut.set(o.before, [...(hardOut.get(o.before) ?? []), o.after]);
  const comp = components(ids, hardOut);
  const members = new Map<number, string[]>();
  for (const id of ids) members.set(comp.get(id)!, [...(members.get(comp.get(id)!) ?? []), id]);
  const cycles = [...members.values()].filter((m) => m.length > 1);
  const orderEdges: OrderEdge[] = ordered.map((o) => ({
    ...o,
    inCycle: comp.get(o.before) === comp.get(o.after),
  }));

  const out = new Map<number, Set<number>>();
  const link = (a: number, b: number) => {
    if (a === b) return;
    if (!out.has(a)) out.set(a, new Set());
    out.get(a)!.add(b);
  };
  for (const o of ordered) link(comp.get(o.before)!, comp.get(o.after)!);
  const reaches = (from: number, to: number): boolean => {
    const visited = new Set<number>([from]);
    const stack = [from];
    while (stack.length) {
      const c = stack.pop()!;
      if (c === to) return true;
      for (const n of out.get(c) ?? []) {
        if (!visited.has(n)) {
          visited.add(n);
          stack.push(n);
        }
      }
    }
    return false;
  };

  // Containment, from the root outwards, only where it does not contradict the order edges.
  const treeOrder: string[] = [];
  const walk = [rootId];
  const walked = new Set<string>();
  while (walk.length) {
    const id = walk.pop()!;
    if (walked.has(id) || !coreSet.has(id)) continue;
    walked.add(id);
    treeOrder.push(id);
    const kids = [...(layout.byId.get(id)?.childrenIds ?? [])].sort((a, b) => {
      const la = layout.byId.get(a);
      const lb = layout.byId.get(b);
      return (lb?.x ?? 0) - (la?.x ?? 0) || (lb?.createdMs ?? 0) - (la?.createdMs ?? 0) || (a < b ? 1 : -1);
    });
    walk.push(...kids);
  }
  for (const id of treeOrder) {
    const parent = layout.byId.get(id)?.parentId;
    if (!parent || !coreSet.has(parent)) continue;
    const p = comp.get(parent)!;
    const c = comp.get(id)!;
    if (!reaches(c, p)) link(p, c);
  }

  // Row = longest way up from the start.
  const waits = new Map<number, number>();
  for (const c of members.keys()) waits.set(c, 0);
  for (const tos of out.values()) for (const t of tos) waits.set(t, waits.get(t)! + 1);
  const starts = [...members.keys()].filter((c) => waits.get(c) === 0);
  const row = new Map<number, number>(starts.map((c) => [c, 0]));
  const queue = [...starts];
  for (let i = 0; i < queue.length; i++) {
    const c = queue[i];
    for (const t of out.get(c) ?? []) {
      row.set(t, Math.max(row.get(t) ?? 0, row.get(c)! + 1));
      waits.set(t, waits.get(t)! - 1);
      if (waits.get(t) === 0) queue.push(t);
    }
  }
  // A start with something above it moves up next to it, so its link is one row long.
  for (const c of starts) {
    const above = [...(out.get(c) ?? [])].map((t) => row.get(t)!);
    if (above.length) row.set(c, Math.min(...above) - 1);
  }

  const inOrder = new Set<string>();
  for (const o of ordered) {
    inOrder.add(o.before);
    inOrder.add(o.after);
  }
  const middle = ids.filter((id) => coreSet.has(id) || inOrder.has(id));
  const sides = ids.filter((id) => !coreSet.has(id) && !inOrder.has(id));

  const rankOf = new Map<string, number>();
  for (const id of middle) rankOf.set(id, row.get(comp.get(id)!)!);
  for (const id of sides) {
    const near = (layout.edgesByNode.get(id) ?? [])
      .map((e) => rankOf.get(e.source_id === id ? e.target_id : e.source_id))
      .filter((r): r is number => r !== undefined);
    rankOf.set(id, near.length ? Math.min(...near) : rankOf.get(first)!);
  }

  // X: rows from the bottom, each task as near as it can to what it grows from.
  const rows = new Map<number, string[]>();
  for (const id of middle) rows.set(rankOf.get(id)!, [...(rows.get(rankOf.get(id)!) ?? []), id]);
  const ranks = [...rows.keys()].sort((a, b) => a - b);
  const treeIdx = new Map(treeOrder.map((id, i) => [id, i]));
  const below = new Map<string, string[]>();
  for (const o of ordered) below.set(o.after, [...(below.get(o.after) ?? []), o.before]);
  const xOf = new Map<string, number>();
  const lineOf = new Map<string, number>();
  const rowBase = new Map<number, number>();
  let up = 0;
  for (const r of ranks) {
    const list = rows.get(r)!;
    const wanted = new Map<string, number>();
    for (const id of list) {
      const from = [...(below.get(id) ?? []), layout.byId.get(id)?.parentId ?? ""]
        .map((p) => xOf.get(p))
        .filter((x): x is number => x !== undefined);
      wanted.set(id, from.length ? from.reduce((a, b) => a + b, 0) / from.length : 0);
    }
    list.sort(
      (a, b) =>
        wanted.get(a)! - wanted.get(b)! ||
        (treeIdx.get(a) ?? Infinity) - (treeIdx.get(b) ?? Infinity) ||
        (a < b ? -1 : 1),
    );
    const lines = Math.min(MAX_LINES, Math.ceil(list.length / PER_LINE));
    const xs = spread(list.map((id) => wanted.get(id)!), LABEL_STEP / lines);
    list.forEach((id, i) => {
      xOf.set(id, xs[i]);
      lineOf.set(id, i % lines);
    });
    rowBase.set(r, up);
    up += (lines - 1) * LINE_STEP + ROW_GAP;
  }

  const targets = new Map<string, { x: number; y: number; pulled: boolean }>();
  const pulledSet = new Set<string>();
  for (const id of middle) {
    const pulled = !coreSet.has(id);
    if (pulled) pulledSet.add(id);
    // World Y grows downwards, so "above" is a smaller Y whatever way the time axis runs.
    targets.set(id, { x: xOf.get(id)!, y: -(rowBase.get(rankOf.get(id)!)! + lineOf.get(id)! * LINE_STEP), pulled });
  }

  // Other relations: columns to the left and right, level with their task.
  const minCoreX = Math.min(...xOf.values());
  const maxCoreX = Math.max(...xOf.values());
  const midX = (minCoreX + maxCoreX) / 2;
  const taken: Record<string, number[]> = {};
  let leftN = 0;
  let rightN = 0;
  for (const id of [...sides].sort((a, b) => rankOf.get(a)! - rankOf.get(b)! || (a < b ? -1 : 1))) {
    const anchor = (layout.edgesByNode.get(id) ?? [])
      .map((e) => (e.source_id === id ? e.target_id : e.source_id))
      .find((o) => targets.has(o) && xOf.has(o));
    const ax = anchor ? xOf.get(anchor)! : midX;
    const left = ax === midX ? leftN <= rightN : ax < midX;
    if (left) leftN++;
    else rightN++;
    const y = anchor ? targets.get(anchor)!.y : targets.get(first)!.y;
    let col = 0;
    while ((taken[`${left}${col}`] ??= []).some((t) => Math.abs(t - y) < LINE_STEP)) col++;
    taken[`${left}${col}`].push(y);
    const x = left ? minCoreX - SIDE_MARGIN - col * LABEL_STEP : maxCoreX + SIDE_MARGIN + col * LABEL_STEP;
    targets.set(id, { x, y, pulled: true });
    pulledSet.add(id);
  }

  // The clicked task stays where it is on the map; the group unfolds around it.
  const dx = clicked.x - targets.get(first)!.x;
  const dy = clicked.y - targets.get(first)!.y;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of targets.values()) {
    p.x += dx;
    p.y += dy;
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }

  return {
    targets,
    coreSet,
    pulledSet,
    frameIds: [...targets.keys()],
    bloomBounds: { minX, maxX, minY, maxY },
    orderEdges,
    sideEdges,
    rankOf,
    cycles,
  };
}

const sameProject = (a: string, b: string) => {
  const norm = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, "-");
  return norm(a) !== "" && norm(a) === norm(b);
};

/**
 * Title for the map and the quick preview: a leading `[TAG]` is dropped only when it repeats the
 * project of the tree in view and the task itself belongs to that project.
 */
export function titleInView(title: string, nodeProject: string, viewProject: string): string {
  const m = /^\s*\[([^\]]+)\]\s*(\S.*)$/s.exec(title);
  if (!m || !sameProject(m[1], viewProject) || !sameProject(nodeProject, viewProject)) return title;
  return m[2].trim();
}

/** Project of the tree in view: the focused tree when there is one, else the task's own tree. */
export function viewProjectOf(layout: MaceLayout, ln: LayoutNode, focusId: string | null): string {
  const at = (focusId && layout.byId.get(focusId)) || ln;
  return (layout.byId.get(at.rootId) ?? at).project;
}
