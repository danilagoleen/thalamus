/**
 * Focus order view (prototype behind a switch, off by default).
 *
 * Height in the focused group is ORDER, not date: whatever must come first stands below.
 * - Order comes only from `depends_on` and `next_after`, never from a status.
 * - Parent -> child is containment. It grows the tree upwards where no order edge objects,
 *   and gives way where one does (an open parent that waits for its child stands above it).
 * - Every other relation is counted on its task and stands at the side only for the picked one.
 * - Tasks in a cycle have no order between them: they share a row and their edges are reported.
 * Inside one cluster (children of one parent in one row), and only there, the earlier created task
 * stands a little lower (see clusterLift). Heights of different clusters say nothing about time.
 * X is belonging, solved from the weights the map already uses (see placeRows). No trunk and no
 * main parent is chosen: where the links branch the picture is a tree, where they meet it is not.
 * The main map is not touched: this only returns target positions, like the plain bloom.
 */
import { metaOf } from "../status";
import type { Edge } from "../types";
import {
  collectBranchIds,
  edgeWeight,
  PARENT_WEIGHT,
  type FocusBloomResult,
  type LayoutNode,
  type MaceLayout,
  type SelectedEdge,
} from "./maceLayout";

export type OrderEdge = { before: string; after: string; edge: Edge; inCycle: boolean };

export type FocusOrderResult = FocusBloomResult & {
  orderEdges: OrderEdge[];
  /** Relations that say nothing about order, of the picked task or edge only. */
  sideEdges: Edge[];
  /** Tasks that stand beside the rows: they are here for a side relation only. */
  sides: Set<string>;
  /** How many such relations each task of the group has that are not drawn. */
  foldedSides: Map<string, number>;
  /** Parent -> child pairs of the group whose order is not already said by an order edge. */
  nesting: { parentId: string; childId: string }[];
  /** Bends of links longer than one row, from the lower end to the upper one: `a|b` -> points. */
  routes: Map<string, { x: number; y: number }[]>;
  rankOf: Map<string, number>;
  cycles: string[][];
};

/** One place in a row: wide enough for a title when the group is small, narrow when it is big. */
const STEP_MAX = 230;
const STEP_MIN = 46;
const GROUP_WIDTH = 1700;
const LABEL_STEP = 270;
const LINE_STEP = 30;
const ROW_GAP = 80; // from the top of one row to the bottom of the next
const ROW_LIFT = 34; // height of a row whose tasks stand side by side
/** A picked task with more side relations than this shows only the ones to open work. */
const SIDES_ALL = 4;
const SIDES_OPEN = 6;
const SIDE_MARGIN = 280;
const TITLE_ROOM = 240;
/** So many children of one parent in one row are a cluster that a foreign link should go around. */
const DENSE = 3;
/** What a pass through such a cluster costs: as much as crossing two and a half plain nestings. */
const PASS_COST = 25;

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

/** One place of a row: a task, a group of sibling leaves, or a bend of a long link (no ids). */
type Unit = {
  ids: string[];
  row: number;
  cols: string[][]; // tasks of one column stand above each other
  width: number; // in steps
  branch: string; // what it grows from: units of one branch stand closer
  own: string[]; // clusters it may stand in: its brothers, and for a bend what its link begins or ends at
  x: number;
  at: number; // place in its row while neighbours are compared
};
/** `w` is how hard the link pulls, `c` is how much a crossing with it costs. */
type Pull = { to: Unit; w: number; c: number };

/** Least-squares places near `wanted` that keep the order of the row and its minimal distances. */
function spread(wanted: number[], weight: number[], offset: number[]): number[] {
  const blocks: { sum: number; w: number; n: number }[] = [];
  wanted.forEach((x, i) => {
    let b = { sum: (x - offset[i]) * weight[i], w: weight[i], n: 1 };
    while (blocks.length && blocks[blocks.length - 1].sum / blocks[blocks.length - 1].w > b.sum / b.w) {
      const prev = blocks.pop()!;
      b = { sum: prev.sum + b.sum, w: prev.w + b.w, n: prev.n + b.n };
    }
    blocks.push(b);
  });
  const res: number[] = [];
  for (const b of blocks) for (let k = 0; k < b.n; k++) res.push(b.sum / b.w + offset[res.length]);
  return res;
}

/**
 * What swaps of neighbours can not do: on the way round a wide cluster every single step may cost
 * more than the last one. Here a long link takes the cheapest way through all its rows at once, and
 * a task the cheapest place of its row, while everything else stands. Only a real gain moves anybody.
 */
function reroute(rows: Unit[][], drawn: Map<Unit, Pull[]>, chains: Unit[][], passes: (row: Unit[]) => number) {
  type Seg = { a: number; b: number; c: number };
  const number = (row: Unit[]) => row.forEach((u, i) => (u.at = i));
  rows.forEach(number);
  /** Links between row r and the next one, without those of the units that move. */
  const segsOf = (r: number, moving: Set<Unit>) => {
    const segs: Seg[] = [];
    for (const u of rows[r] ?? []) {
      if (moving.has(u)) continue;
      for (const p of drawn.get(u) ?? []) {
        if (p.to.row === r + 1 && !moving.has(p.to)) segs.push({ a: u.at, b: p.to.at, c: p.c });
      }
    }
    return segs;
  };
  const meets = (segs: Seg[], a: number, b: number, c: number) => {
    let sum = 0;
    for (const s of segs) if ((s.a - a) * (s.b - b) < 0) sum += Math.sqrt(s.c * c);
    return sum;
  };
  const without = (row: Unit[], u: Unit) => row.filter((v) => v !== u);
  const into = (rest: Unit[], u: Unit, i: number) => [...rest.slice(0, i), u, ...rest.slice(i)];
  /** Place i of a row that `u` has left stands between its members i-1 and i, in their old numbers. */
  const slotAt = (rest: Unit[], i: number) =>
    !rest.length ? 0 : i === 0 ? rest[0].at - 0.5 : i === rest.length ? rest[i - 1].at + 0.5 : (rest[i - 1].at + rest[i].at) / 2;
  const slotX = (rest: Unit[], i: number) =>
    !rest.length ? 0 : i === 0 ? rest[0].x - 1 : i === rest.length ? rest[i - 1].x + 1 : (rest[i - 1].x + rest[i].x) / 2;
  const NEAR = 1e-4; // among equal ways the shorter one

  const moveChain = (chain: Unit[]) => {
    const moving = new Set(chain);
    const low = drawn.get(chain[0])!.find((p) => p.to.row === chain[0].row - 1)!;
    const high = drawn.get(chain[chain.length - 1])!.find((p) => p.to.row === chain[chain.length - 1].row + 1)!;
    const c = low.c;
    type Way = { cost: number; at: number; x: number; slot: number; from: Way | null };
    let ways: Way[] = [{ cost: 0, at: low.to.at, x: low.to.x, slot: -1, from: null }];
    const step = (segs: Seg[], at: number, x: number, slot: number, own: number): Way => {
      let best: Way | null = null;
      for (const w of ways) {
        const cost = w.cost + own + meets(segs, w.at, at, c) + NEAR * Math.abs(x - w.x);
        if (!best || cost < best.cost) best = { cost, at, x, slot, from: w };
      }
      return best!;
    };
    let now = 0;
    let [at, x] = [low.to.at, low.to.x];
    for (const u of chain) {
      const segs = segsOf(u.row - 1, moving);
      const rest = without(rows[u.row], u);
      now += meets(segs, at, u.at, c) + passes(rows[u.row]) + NEAR * Math.abs(u.x - x);
      [at, x] = [u.at, u.x];
      const next: Way[] = [];
      for (let i = 0; i <= rest.length; i++) next.push(step(segs, slotAt(rest, i), slotX(rest, i), i, passes(into(rest, u, i))));
      ways = next;
    }
    const top = segsOf(chain[chain.length - 1].row, moving);
    now += meets(top, at, high.to.at, c) + NEAR * Math.abs(high.to.x - x);
    const end = step(top, high.to.at, high.to.x, -1, 0);
    if (end.cost > now - 0.5) return false;
    let way = end.from;
    for (const u of [...chain].reverse()) {
      u.x = way!.x;
      rows[u.row] = into(without(rows[u.row], u), u, way!.slot);
      way = way!.from;
    }
    for (const u of chain) number(rows[u.row]);
    return true;
  };

  for (let turn = 0; turn < 4; turn++) {
    let moved = false;
    for (const chain of chains) moved = moveChain(chain) || moved;
    if (!moved) break;
  }
}

/**
 * X of every unit, in steps: a layered drawing (Sugiyama) over all the links at once.
 * `drawn` are links between neighbouring rows, they pull and must not cross;
 * `felt` are relations that are not drawn (semantic, related), they only pull.
 * Order of a row: fewer weighted crossings and passes through foreign clusters first, then a
 * shorter weighted length. `chains` are the bends of every long link, from its lower end up.
 */
function placeRows(rows: Unit[][], drawn: Map<Unit, Pull[]>, felt: Map<Unit, Pull[]>, chains: Unit[][]) {
  const settle = (row: Unit[], from: (u: Unit) => Pull[]) => {
    const wanted = row.map((u) => {
      let sum = 0;
      let w = 0;
      for (const p of from(u)) {
        sum += p.to.x * p.w;
        w += p.w;
      }
      return w ? { u, x: sum / w, w } : { u, x: u.x, w: 1 };
    });
    return wanted;
  };
  const put = (list: { u: Unit; x: number; w: number }[]) => {
    const offset = [0];
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1].u;
      const b = list[i].u;
      offset.push(offset[i - 1] + (a.width + b.width) / 2 + (a.branch === b.branch ? 0 : 0.5));
    }
    const xs = spread(list.map((l) => l.x), list.map((l) => l.w), offset);
    list.forEach((l, i) => (l.u.x = xs[i]));
  };
  const all = (u: Unit) => [...(drawn.get(u) ?? []), ...(felt.get(u) ?? [])];

  const crossings = (lower: Unit[], upper: Unit[]) => {
    const at = new Map(upper.map((u, i) => [u, i]));
    const segs: { a: number; b: number; w: number }[] = [];
    lower.forEach((u, a) => {
      for (const p of drawn.get(u) ?? []) {
        const b = at.get(p.to);
        if (b !== undefined) segs.push({ a, b, w: p.c });
      }
    });
    let sum = 0;
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        if ((segs[i].a - segs[j].a) * (segs[i].b - segs[j].b) < 0) sum += Math.sqrt(segs[i].w * segs[j].w);
      }
    }
    return sum;
  };
  /** Crossings between the links of two neighbours of a row, when `a` stands left of `b`. */
  const tangle = (a: Unit, b: Unit) => {
    let sum = 0;
    for (const p of drawn.get(a) ?? []) {
      for (const q of drawn.get(b) ?? []) {
        if (p.to.row === q.to.row && p.to.at > q.to.at) sum += Math.sqrt(p.c * q.c);
      }
    }
    return sum;
  };
  const number = (row: Unit[]) => row.forEach((u, i) => (u.at = i));
  /** Price of the places in a row where something foreign stands between the children of one parent. */
  const passes = (row: Unit[]) => {
    const span = new Map<string, { from: number; to: number; n: number }>();
    row.forEach((u, i) => {
      if (!u.ids.length) return;
      const s = span.get(u.branch);
      if (s) [s.to, s.n] = [i, s.n + u.ids.length];
      else span.set(u.branch, { from: i, to: i, n: u.ids.length });
    });
    let sum = 0;
    for (const [branch, { from, to, n }] of span) {
      if (n < DENSE) continue;
      for (let i = from + 1; i < to; i++) if (!row[i].own.includes(branch)) sum += PASS_COST;
    }
    return sum;
  };
  const lengthOf = (u: Unit) => all(u).reduce((sum, p) => sum + p.w * Math.abs(p.to.x - u.x), 0);
  const cost = () => {
    let cross = 0;
    for (let r = 1; r < rows.length; r++) cross += crossings(rows[r - 1], rows[r]);
    for (const row of rows) cross += passes(row);
    let length = 0;
    for (const row of rows) for (const u of row) length += lengthOf(u);
    return { cross, length };
  };

  for (const row of rows) put(row.sort((a, b) => a.x - b.x).map((u) => ({ u, x: u.x, w: 1 })));
  let best = cost();
  let kept = rows.map((row) => [...row]);
  for (let turn = 0; turn < 16; turn++) {
    const upwards = turn % 2 === 0;
    for (let k = 0; k < rows.length; k++) {
      const r = upwards ? k : rows.length - 1 - k;
      const near = upwards ? r - 1 : r + 1;
      const list = settle(rows[r], (u) => {
        const own = (drawn.get(u) ?? []).filter((p) => p.to.row === near);
        return own.length ? [...own, ...(felt.get(u) ?? [])] : all(u);
      });
      list.sort((a, b) => a.x - b.x || a.u.x - b.u.x);
      rows[r] = list.map((l) => l.u);
      put(list);
    }
    // Two neighbours change places when that removes crossings, or shortens the links at no cost.
    rows.forEach(number);
    for (const row of rows) {
      for (let i = 0; i + 1 < row.length; i++) {
        const [a, b] = [row[i], row[i + 1]];
        const gain = tangle(a, b) - tangle(b, a);
        if (gain < -1e-9) continue;
        const [ax, bx] = [a.x, b.x];
        const before = lengthOf(a) + lengthOf(b);
        b.x = ax + (b.width - a.width) / 2;
        a.x = bx + (b.width - a.width) / 2;
        if (gain > 1e-9 || lengthOf(a) + lengthOf(b) < before - 1e-9) {
          [row[i], row[i + 1]] = [b, a];
          number(row);
        } else {
          a.x = ax;
          b.x = bx;
        }
      }
    }
    for (const row of rows) put(settle(row, all));
    const now = cost();
    if (now.cross < best.cross - 1e-9 || (now.cross <= best.cross + 1e-9 && now.length < best.length)) {
      best = now;
      kept = rows.map((row) => [...row]);
    }
  }
  kept.forEach((row, r) => (rows[r] = row));
  if (best.cross > 1e-9) {
    reroute(rows, drawn, chains, passes);
    best = cost();
  }
  // The order is final: pull every link as short as the distances allow.
  for (const row of rows) put(settle(row, all));
  for (let turn = 0; turn < 40; turn++) {
    for (let k = 0; k < rows.length; k++) {
      const row = rows[turn % 2 ? rows.length - 1 - k : k];
      put(settle(row, all));
    }
  }
  return best;
}

/**
 * Left-to-right order of the brother branches of every parent: from the order of the map, a branch
 * moves only where that shortens the weighted links between whole branches (the map lifts its
 * semantic weights to whole trees in the same way).
 */
function seatBranches(layout: MaceLayout, treeOrder: string[]): string[] {
  const inTree = new Set(treeOrder);
  const kids = new Map<string, string[]>();
  for (const id of treeOrder.slice(1)) {
    const p = layout.byId.get(id)!.parentId!;
    kids.set(p, [...(kids.get(p) ?? []), id]);
  }
  const wayUp = (id: string) => {
    const way = [id];
    while (way[way.length - 1] !== treeOrder[0]) way.push(layout.byId.get(way[way.length - 1])!.parentId!);
    return way.reverse();
  };
  const ways = new Map(treeOrder.map((id) => [id, wayUp(id)]));
  const between = new Map<string, number>();
  for (const id of treeOrder) {
    for (const { otherId, weight } of layout.affinity.get(id) ?? []) {
      if (id >= otherId || !inTree.has(otherId)) continue;
      const a = ways.get(id)!;
      const b = ways.get(otherId)!;
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      if (i === a.length || i === b.length) continue; // one holds the other
      for (const k of [`${a[i]}|${b[i]}`, `${b[i]}|${a[i]}`]) between.set(k, (between.get(k) ?? 0) + weight);
    }
  }
  for (const [p, list] of kids) {
    const size = list.map((id) => layout.byId.get(id)!.subtreeSize);
    const tie = list.map((a) => list.map((b) => between.get(`${a}|${b}`) ?? 0));
    const length = (row: number[]) => {
      let at = 0;
      const mid = row.map((k) => (at += size[k]) - size[k] / 2);
      let sum = 0;
      for (let i = 0; i < row.length; i++) {
        for (let j = i + 1; j < row.length; j++) sum += tie[row[i]][row[j]] * (mid[j] - mid[i]);
      }
      return sum;
    };
    let row = list.map((_, i) => i);
    let best = length(row);
    for (let turn = 0; best > 0 && turn < 3; turn++) {
      const was = best;
      for (let id = 0; id < list.length; id++) {
        const rest = row.filter((k) => k !== id);
        for (let i = 0; i <= rest.length; i++) {
          const tried = [...rest.slice(0, i), id, ...rest.slice(i)];
          const l = length(tried);
          if (l < best - 1e-9) {
            best = l;
            row = tried;
          }
        }
      }
      if (best === was) break;
    }
    kids.set(p, row.map((k) => list[k]));
  }
  const seated: string[] = [];
  const walk = [treeOrder[0]];
  while (walk.length) {
    const id = walk.pop()!;
    seated.push(id);
    walk.push(...[...(kids.get(id) ?? [])].reverse());
  }
  return seated;
}

const isOpenTask = (ln: LayoutNode) => !["done", "closed"].includes(metaOf(ln.node.status).group);

/** Side relations of a picked task that are drawn: all when they are few, else the ones to open work. */
function drawnSides(layout: MaceLayout, id: string): Edge[] {
  const other = (e: Edge) => layout.byId.get(e.source_id === id ? e.target_id : e.source_id);
  const all = (layout.edgesByNode.get(id) ?? []).filter((e) => !orderOf(e) && other(e));
  if (all.length <= SIDES_ALL) return all;
  return all
    .filter((e) => isOpenTask(other(e)!))
    .sort((a, b) => other(b)!.createdMs - other(a)!.createdMs || (other(a)!.id < other(b)!.id ? -1 : 1))
    .slice(0, SIDES_OPEN);
}

/**
 * Height inside one cluster: the earlier created child stands lower, by its place among its brothers
 * and not by the length of time. Creation is the one time mark every task has and that never changes
 * later. The cluster is centred in its row, a task without brothers stands in the middle, and the
 * lift ends well below the next row, so it can not turn an order edge round.
 */
function clusterLift(layout: MaceLayout, cluster: string[], height: number, room: number): Map<string, number> {
  const born = (id: string) => layout.byId.get(id)!.createdMs;
  const sorted = [...cluster].sort((a, b) => born(a) - born(b) || (a < b ? -1 : 1));
  const low = (room - height) / 2;
  return new Map(sorted.map((id, i) => [id, sorted.length > 1 ? low + (height * i) / (sorted.length - 1) : room / 2]));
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

  // The focused tree, everything its order depends on or leads to (a blocker is never folded),
  // and the other relations of the picked task only.
  const picked = new Set(selectedEdge ? [] : focusIds);
  const shown = new Set(coreSet);
  const besides = new Set<Edge>([...picked].flatMap((id) => drawnSides(layout, id)));
  for (const id of coreSet) {
    for (const e of layout.edgesByNode.get(id) ?? []) {
      const other = e.source_id === id ? e.target_id : e.source_id;
      if (layout.byId.has(other) && (orderOf(e) || besides.has(e))) shown.add(other);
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
  const foldedSides = new Map<string, number>();
  for (const id of ids) {
    for (const e of layout.edgesByNode.get(id) ?? []) {
      if (seen.has(e) || !shown.has(e.source_id) || !shown.has(e.target_id)) continue;
      seen.add(e);
      const o = orderOf(e);
      if (o) ordered.push({ ...o, edge: e });
      else if (besides.has(e) || (selectedEdge?.kind === "edge" && selectedEdge.edge === e)) sideEdges.push(e);
    }
    if (!coreSet.has(id)) continue;
    const folded = (layout.edgesByNode.get(id) ?? []).filter(
      (e) => !orderOf(e) && !besides.has(e) && (picked.has(id) || (!picked.has(e.source_id) && !picked.has(e.target_id))),
    ).length;
    if (folded) foldedSides.set(id, folded);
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

  // Rows from the bottom. Leaves of one parent with no order of their own stand as one group.
  const ranks = [...new Set(middle.map((id) => rankOf.get(id)!))].sort((a, b) => a - b);
  const rowAt = new Map(ranks.map((r, i) => [r, i]));
  const rowOf = (id: string) => rowAt.get(rankOf.get(id)!)!;
  const parentIn = (id: string) => {
    const p = layout.byId.get(id)?.parentId;
    return p && coreSet.has(id) && coreSet.has(p) ? p : null;
  };
  const rows: Unit[][] = ranks.map(() => []);
  const unitOf = new Map<string, Unit>();
  const leaves = new Map<string, string[]>();
  const middleSet = new Set(middle);
  const inTree = new Set(treeOrder);
  const sequence = [...treeOrder, ...middle.filter((id) => !inTree.has(id))].filter((id) => middleSet.has(id));
  const alone: string[] = [];
  for (const id of sequence) {
    const p = parentIn(id);
    const isLeaf = p && !inOrder.has(id) && !(layout.byId.get(id)?.childrenIds.length ?? 0) && rowOf(id) === rowOf(p) + 1;
    if (isLeaf) leaves.set(p, [...(leaves.get(p) ?? []), id]);
    else alone.push(id);
  }
  // Row-lift sizing: preserve exact packing for small/medium leaf groups, and scale up smoothly
  // for wide sibling clusters (> 8 children, including non-leaf children in the same row) or
  // all-singleton unordered rows so earlier -> later progression stays clearly legible.
  const heightFor = (n: number) =>
    n <= 3 ? ROW_LIFT : n <= 8 ? 1.5 * LINE_STEP : n <= 12 ? 2.5 * LINE_STEP : Math.min(115, 2.5 * LINE_STEP + (n - 12) * 5);
  const clusters = new Map<string, string[]>();
  const rowNodes: string[][] = ranks.map(() => []);
  for (const id of middle) {
    const r = rowOf(id);
    rowNodes[r].push(id);
    const k = `${r}|${parentIn(id) ?? id}`;
    clusters.set(k, [...(clusters.get(k) ?? []), id]);
  }
  const clustersByRow: string[][][] = ranks.map(() => []);
  for (const cluster of clusters.values()) {
    clustersByRow[rowOf(cluster[0])].push(cluster);
  }
  const clusterHeightOf = (cluster: string[], r: number) => {
    const p = parentIn(cluster[0]);
    if (!p || rowOf(p) + 1 !== r) return ROW_LIFT;
    const leafCount = leaves.get(p)?.length ?? 0;
    const effN = cluster.length > 8 ? Math.max(leafCount, cluster.length) : leafCount;
    return heightFor(effN);
  };
  const isAllSingletonUnorderedRow = (r: number) => {
    const maxCluster = clustersByRow[r].reduce((m, c) => Math.max(m, c.length), 0);
    return maxCluster <= 1 && rowNodes[r].length > 1 && rowNodes[r].every((id) => !inOrder.has(id));
  };
  const rowHeight = ranks.map((_, r) => {
    if (isAllSingletonUnorderedRow(r)) return heightFor(rowNodes[r].length);
    return clustersByRow[r].reduce((m, c) => Math.max(m, clusterHeightOf(c, r)), ROW_LIFT);
  });
  const lift = new Map<string, number>();
  for (let r = 0; r < ranks.length; r++) {
    if (isAllSingletonUnorderedRow(r)) {
      for (const [id, y] of clusterLift(layout, rowNodes[r], rowHeight[r], rowHeight[r])) lift.set(id, y);
    } else {
      for (const cluster of clustersByRow[r]) {
        const height = clusterHeightOf(cluster, r);
        for (const [id, y] of clusterLift(layout, cluster, height, rowHeight[r])) lift.set(id, y);
      }
    }
  }
  const addUnit = (list: string[], row: number, branch: string, own = [branch]): Unit => {
    // Oldest first, each into the first column where it does not touch the one below
    const cols: string[][] = [];
    for (const id of [...list].sort((a, b) => lift.get(a)! - lift.get(b)!)) {
      const col = cols.find((c) => lift.get(id)! - lift.get(c[c.length - 1])! >= LINE_STEP - 6);
      if (col) col.push(id);
      else cols.push([id]);
    }
    const u: Unit = { ids: list, row, cols, width: cols.length || 0.4, branch, own, x: 0, at: 0 };
    rows[row].push(u);
    for (const id of list) unitOf.set(id, u);
    return u;
  };
  for (const id of alone) addUnit([id], rowOf(id), parentIn(id) ?? id);
  for (const [p, list] of leaves) addUnit(list, rowOf(p) + 1, p);

  const drawn = new Map<Unit, Pull[]>();
  const felt = new Map<Unit, Pull[]>();
  const pull = (kind: Map<Unit, Pull[]>, a: Unit, b: Unit, w: number, c = w) => {
    if (a === b) return;
    kind.set(a, [...(kind.get(a) ?? []), { to: b, w, c }]);
    kind.set(b, [...(kind.get(b) ?? []), { to: a, w, c }]);
  };
  const key = (a: string, b: string) => (rowOf(a) < rowOf(b) || (rowOf(a) === rowOf(b) && a < b) ? `${a}|${b}` : `${b}|${a}`);
  const nesting: { parentId: string; childId: string }[] = [];
  const lines = new Map<string, number>();
  for (const o of ordered) lines.set(key(o.before, o.after), edgeWeight(o.edge.predicate));
  for (const id of treeOrder) {
    const p = parentIn(id);
    if (!p) continue;
    if (!lines.has(key(p, id))) nesting.push({ parentId: p, childId: id });
    // The heavier the subtree, the straighter it is led: this is what lets a trunk appear by itself.
    const w = PARENT_WEIGHT * Math.sqrt(Math.log2(1 + layout.byId.get(id)!.subtreeSize));
    lines.set(key(p, id), (lines.get(key(p, id)) ?? 0) + w);
  }
  const bends = new Map<string, Unit[]>();
  for (const [k, w] of lines) {
    const [a, b] = k.split("|");
    const from = unitOf.get(a)!;
    const to = unitOf.get(b)!;
    if (from.row === to.row) {
      pull(felt, from, to, w);
      continue;
    }
    let last = from;
    const own: Unit[] = [];
    for (let r = from.row + 1; r < to.row; r++) {
      const bend = addUnit([], r, k, [a, b]);
      // Straight between two bends first, then where a bend meets a task (Gansner et al. 1993)
      pull(drawn, last, bend, own.length ? w * 8 : w * 2, w);
      own.push(bend);
      last = bend;
    }
    pull(drawn, last, to, own.length ? w * 2 : w, w);
    if (own.length) bends.set(k, own);
  }
  for (const id of middle) {
    for (const { otherId, weight } of layout.affinity.get(id) ?? []) {
      if (id < otherId && unitOf.has(otherId) && !lines.has(key(id, otherId))) {
        pull(felt, unitOf.get(id)!, unitOf.get(otherId)!, weight);
      }
    }
  }

  // Two starts: the branches in the order of the map, and seated by closeness. Fewer crossings win.
  const outside = middle.filter((id) => !inTree.has(id));
  let best: { cross: number; length: number; xs: Map<Unit, number> } | null = null;
  for (const seats of [treeOrder, seatBranches(layout, treeOrder)]) {
    const start = new Map(seats.map((id, i) => [id, i]));
    for (const id of [...seats].reverse()) {
      const kids = (layout.byId.get(id)?.childrenIds ?? []).map((k) => start.get(k)).filter((x) => x !== undefined);
      if (kids.length) start.set(id, kids.reduce((a, b) => a + b, 0) / kids.length);
    }
    for (const id of outside) {
      const near = (layout.edgesByNode.get(id) ?? [])
        .map((e) => start.get(e.source_id === id ? e.target_id : e.source_id))
        .filter((x) => x !== undefined);
      start.set(id, near.length ? near.reduce((a, b) => a + b, 0) / near.length : seats.length);
    }
    for (const u of new Set(unitOf.values())) u.x = u.ids.reduce((a, id) => a + start.get(id)!, 0) / u.ids.length;
    for (const [k, own] of bends) {
      const [from, to] = k.split("|").map((id) => unitOf.get(id)!);
      for (const u of own) u.x = from.x + ((to.x - from.x) * (u.row - from.row)) / (to.row - from.row);
    }
    const got = placeRows(rows, drawn, felt, [...bends.values()]);
    if (!best || got.cross < best.cross - 1e-9 || (got.cross <= best.cross + 1e-9 && got.length < best.length)) {
      best = { ...got, xs: new Map(rows.flat().map((u) => [u, u.x])) };
    }
  }
  for (const [u, x] of best!.xs) u.x = x;

  let left0 = Infinity;
  let right0 = -Infinity;
  for (const row of rows) {
    for (const u of row) {
      left0 = Math.min(left0, u.x - u.width / 2);
      right0 = Math.max(right0, u.x + u.width / 2);
    }
  }
  const step = Math.max(STEP_MIN, Math.min(STEP_MAX, GROUP_WIDTH / (right0 - left0)));
  const xOf = new Map<string, number>();
  const targets = new Map<string, { x: number; y: number; pulled: boolean }>();
  const pulledSet = new Set<string>();
  const rowY: number[] = [];
  let up = 0;
  rows.forEach((row, r) => {
    rowY.push(up + rowHeight[r] / 2);
    for (const u of row) {
      u.cols.forEach((col, k) => {
        const x = (u.x + k - (u.cols.length - 1) / 2) * step;
        for (const id of col) {
          const pulled = !coreSet.has(id);
          if (pulled) pulledSet.add(id);
          xOf.set(id, x);
          // World Y grows downwards, so "above" is a smaller Y whatever way the time axis runs.
          targets.set(id, { x, y: -(up + lift.get(id)!), pulled });
        }
      });
    }
    up += rowHeight[r] + ROW_GAP;
  });
  const routes = new Map<string, { x: number; y: number }[]>();
  for (const [k, own] of bends) routes.set(k, own.map((u) => ({ x: u.x * step, y: -rowY[u.row] })));

  // Other relations of the picked task: beside its row, level with it, outside what stands there.
  const taken: Record<string, number[]> = {};
  let leftN = 0;
  let rightN = 0;
  for (const id of [...sides].sort((a, b) => rankOf.get(a)! - rankOf.get(b)! || (a < b ? -1 : 1))) {
    const anchor = (layout.edgesByNode.get(id) ?? [])
      .map((e) => (e.source_id === id ? e.target_id : e.source_id))
      .find((o) => targets.has(o) && xOf.has(o));
    const ax = xOf.get(anchor ?? first)!;
    const left = leftN <= rightN; // the title of the picked task takes the right side
    if (left) leftN++;
    else rightN++;
    const y = anchor ? targets.get(anchor)!.y : targets.get(first)!.y;
    const level = middle.filter((m) => Math.abs(targets.get(m)!.y - y) < ROW_GAP / 2).map((m) => xOf.get(m)!);
    const minCoreX = Math.min(...level, ax);
    const maxCoreX = Math.max(...level, ax);
    let col = 0;
    while ((taken[`${left}${col}`] ??= []).some((t) => Math.abs(t - y) < LINE_STEP)) col++;
    taken[`${left}${col}`].push(y);
    const x = left ? minCoreX - SIDE_MARGIN - col * LABEL_STEP : maxCoreX + SIDE_MARGIN + TITLE_ROOM + col * LABEL_STEP;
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
  for (const list of routes.values()) {
    for (const p of list) {
      p.x += dx;
      p.y += dy;
    }
  }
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
    sides: new Set(sides),
    foldedSides,
    nesting,
    routes,
    rankOf,
    cycles,
  };
}

/**
 * The open group on a live re-read: who stood in it keeps the place, a newcomer takes a free one in
 * its row, between its elder and its younger brothers. When the order itself changed (a row split, or two
 * joined), there is nothing to keep and the group is laid out anew.
 */
export function settleOrder(
  last: { layout: MaceLayout; order: FocusOrderResult },
  layout: MaceLayout,
  fresh: FocusOrderResult,
  focusId: string,
): FocusOrderResult {
  const old = last.order;
  const inRow = (o: FocusOrderResult, id: string) => o.rankOf.has(id) && !o.sides.has(id);
  const dx = layout.byId.get(focusId)!.x - last.layout.byId.get(focusId)!.x;
  const dy = layout.byId.get(focusId)!.y - last.layout.byId.get(focusId)!.y;
  const parentOf = (l: MaceLayout, id: string) => l.byId.get(id)?.parentId ?? null;

  const rows = new Map<number, string[]>(); // new row -> who is already seated in it
  const pairs = new Map<number, number>(); // old row -> new row
  const targets: FocusOrderResult["targets"] = new Map();
  const newcomers: string[] = [];
  for (const [id, t] of fresh.targets) {
    const was = old.targets.get(id);
    const row = fresh.rankOf.get(id)!;
    const stood = was && inRow(old, id) === inRow(fresh, id);
    if (stood && inRow(fresh, id)) {
      const before = old.rankOf.get(id)!;
      if (pairs.has(before) && pairs.get(before) !== row) return fresh;
      pairs.set(before, row);
    }
    if (stood && parentOf(last.layout, id) === parentOf(layout, id)) {
      targets.set(id, { x: was.x + dx, y: was.y + dy, pulled: t.pulled });
      if (inRow(fresh, id)) rows.set(row, [...(rows.get(row) ?? []), id]);
    } else newcomers.push(id);
  }
  const moved = [...pairs].sort((a, b) => a[0] - b[0]).map(([, row]) => row);
  if (!moved.length || moved.some((row, i) => i > 0 && row <= moved[i - 1])) return fresh;
  const seated = [...rows.keys()].sort((a, b) => a - b);
  const low = seated[0];
  const high = seated[seated.length - 1];
  const freshRows = [...new Set([...fresh.rankOf].filter(([id]) => inRow(fresh, id)).map(([, r]) => r))];
  if (freshRows.some((r) => r > low && r < high && !rows.has(r))) return fresh;

  const free = (x: number, y: number) => {
    for (const t of targets.values()) if (Math.abs(t.y - y) < 24 && Math.abs(t.x - x) < 60) return false;
    return true;
  };
  const born = (id: string) => layout.byId.get(id)!.createdMs;
  const isElder = (a: string, b: string) => born(a) < born(b) || (born(a) === born(b) && a < b);
  const ys = (row: number) => rows.get(row)!.map((id) => targets.get(id)!.y);
  const neighbour = (id: string) =>
    [parentOf(layout, id), ...(layout.edgesByNode.get(id) ?? []).map((e) => (e.source_id === id ? e.target_id : e.source_id))]
      .map((o) => (o ? targets.get(o) : undefined))
      .find((t) => t !== undefined);
  // From the seated rows outwards, so a new row has a seated one beside it
  const far = (id: string) => (inRow(fresh, id) ? Math.max(0, fresh.rankOf.get(id)! - high, low - fresh.rankOf.get(id)!) : Infinity);
  newcomers.sort((a, b) => far(a) - far(b) || (isElder(a, b) ? -1 : 1));
  const focusX = targets.get(focusId)?.x ?? layout.byId.get(focusId)!.x;
  for (const id of newcomers) {
    const near = neighbour(id);
    const row = fresh.rankOf.get(id)!;
    if (!inRow(fresh, id)) {
      const y = near?.y ?? targets.get(focusId)!.y;
      const level = [...targets.values()].filter((t) => Math.abs(t.y - y) < ROW_GAP / 2).map((t) => t.x);
      const left = fresh.targets.get(id)!.x < (fresh.targets.get(focusId)?.x ?? focusX);
      const x = left ? Math.min(focusX, ...level) - SIDE_MARGIN : Math.max(focusX, ...level) + SIDE_MARGIN + TITLE_ROOM;
      targets.set(id, { x, y, pulled: true });
      continue;
    }
    let y: number;
    if (rows.has(row)) {
      const parent = parentOf(layout, id);
      const mates = parent ? rows.get(row)!.filter((m) => parentOf(layout, m) === parent) : [];
      const elders = mates.filter((m) => isElder(m, id)).map((m) => targets.get(m)!.y);
      const juniors = mates.filter((m) => !isElder(m, id)).map((m) => targets.get(m)!.y);
      if (mates.length) {
        const above = juniors.length ? Math.max(...juniors) : Math.min(...elders);
        const below = elders.length ? Math.min(...elders) : above;
        y = (above + below) / 2;
      } else y = (Math.min(...ys(row)) + Math.max(...ys(row))) / 2;
    } else if (row > high) {
      const beneath = Math.max(...[...rows.keys()].filter((r) => r < row));
      y = Math.min(...ys(beneath)) - ROW_GAP;
    } else {
      const over = Math.min(...[...rows.keys()].filter((r) => r > row));
      y = Math.max(...ys(over)) + ROW_GAP;
    }
    const from = near?.x ?? focusX;
    let x = from;
    for (let k = 1; !free(x, y); k++) x = from + Math.ceil(k / 2) * (k % 2 ? 30 : -30);
    targets.set(id, { x, y, pulled: fresh.targets.get(id)!.pulled });
    rows.set(row, [...(rows.get(row) ?? []), id]);
  }

  const routes: FocusOrderResult["routes"] = new Map();
  for (const [key, bends] of fresh.routes) {
    const was = old.routes.get(key);
    const [a, b] = key.split("|").map((id) => targets.get(id)!);
    const stood = was?.length === bends.length && key.split("|").every((id) => !newcomers.includes(id));
    routes.set(
      key,
      stood
        ? was.map((p) => ({ x: p.x + dx, y: p.y + dy }))
        : bends.map((_, i) => {
            const k = (i + 1) / (bends.length + 1);
            return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
          }),
    );
  }
  const all = [...targets.values()];
  return {
    ...fresh,
    targets,
    routes,
    bloomBounds: {
      minX: Math.min(...all.map((t) => t.x)),
      maxX: Math.max(...all.map((t) => t.x)),
      minY: Math.min(...all.map((t) => t.y)),
      maxY: Math.max(...all.map((t) => t.y)),
    },
  };
}

/** Accepted work only: `done_worktree` and `verified` are finished but not in main yet. */
const isAccepted = (status: string) => status === "done_main" || status === "done";

export type OrderSteps = {
  now: Set<string>;
  next: Set<string>;
  /** Every unfinished task that takes part in the order. */
  ahead: Set<string>;
  /** Unfinished task -> what it still waits for. */
  waitsFor: Map<string, string[]>;
};

/**
 * Where the work is and where it goes, only from the order edges and the statuses of the board.
 * Next = what waits for the current step; with nothing in work, the lowest tasks that wait for
 * nothing. A task without an order edge is never called next.
 */
export function stepsOf(layout: MaceLayout, order: FocusOrderResult): OrderSteps {
  const status = (id: string) => layout.byId.get(id)!.node.status;
  const now = new Set<string>();
  for (const id of order.rankOf.keys()) if (layout.byId.get(id)!.isActiveAgent) now.add(id);
  const isOpen = (id: string) => !["done", "closed"].includes(metaOf(status(id)).group);
  const waitsFor = new Map<string, string[]>();
  const linked = new Set<string>();
  const afterNow = new Set<string>();
  for (const e of order.orderEdges) {
    if (e.inCycle) continue;
    linked.add(e.before);
    linked.add(e.after);
    if (!isOpen(e.after)) continue;
    if (metaOf(status(e.before)).group === "closed" || isAccepted(status(e.before))) continue;
    waitsFor.set(e.after, [...(waitsFor.get(e.after) ?? []), e.before]);
    if (now.has(e.before) && !now.has(e.after)) afterNow.add(e.after);
  }
  const ahead = new Set([...linked].filter(isOpen));
  if (afterNow.size) return { now, next: afterNow, ahead, waitsFor };
  const ready = [...ahead].filter(
    (id) => !now.has(id) && !waitsFor.has(id) && !["hold", "blocked"].includes(status(id)),
  );
  const lowest = Math.min(...ready.map((id) => order.rankOf.get(id)!));
  return { now, next: new Set(ready.filter((id) => order.rankOf.get(id) === lowest)), ahead, waitsFor };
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
