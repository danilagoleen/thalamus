import type { Edge, SemanticPair, TaskNode } from "../types";
import type { FocusBloomResult, MaceLayout } from "./maceLayout";

/**
 * The live board is re-read on every write to its file, also on writes the map does not show
 * (a letter, a memory). These helpers keep the picture still: equal facts give back the same
 * objects, so nothing is laid out again, and a real change starts from what is on the screen.
 */

type Facts = Record<string, unknown>;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function sameFacts(a: object, b: object): boolean {
  const x = a as Facts;
  const y = b as Facts;
  const keys = Object.keys(x);
  if (keys.length !== Object.keys(y).length) return false;
  for (const k of keys) {
    const u = x[k];
    const v = y[k];
    if (u === v) continue;
    if (typeof u !== "object" || typeof v !== "object" || !u || !v) return false;
    if (JSON.stringify(u) !== JSON.stringify(v)) return false;
  }
  return true;
}

/**
 * Which answer may go to the screen. Opening a board makes every earlier read void; re-reads
 * run one at a time, so an older answer never replaces a newer one.
 */
export class BoardReads {
  private opened = 0;
  private busy = false;

  /** The user opens a board: take the ticket before asking for it. */
  open(): number {
    return ++this.opened;
  }

  isCurrent(ticket: number): boolean {
    return ticket === this.opened;
  }

  /** Runs one re-read, or nothing while another one is still under way. */
  async reread(run: (ticket: number) => Promise<void>): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await run(this.opened);
    } finally {
      this.busy = false;
    }
  }
}

/**
 * Rows in a fixed order (the board writes a saved row anew, at the end of the table), with the
 * previous object for every unchanged row and the previous array when no row changed.
 */
export function mergeRows<T extends { created_at?: string | null }>(
  prev: T[],
  next: T[],
  keyOf: (row: T) => string,
): T[] {
  const known = new Map(prev.map((row) => [keyOf(row), row]));
  const out = next
    .map((row) => ({ key: keyOf(row), born: row.created_at ?? "", row }))
    .sort((a, b) => cmp(a.born, b.born) || cmp(a.key, b.key))
    .map(({ key, row }) => {
      const old = known.get(key);
      return old && sameFacts(old, row) ? old : row;
    });
  return out.length === prev.length && out.every((row, i) => row === prev[i]) ? prev : out;
}

export const nodeKey = (n: TaskNode): string => n.id;
export const edgeKey = (e: Edge): string => `${e.source_id}|${e.target_id}|${e.predicate}`;
export const pairKey = (p: SemanticPair & { created_at?: string }): string => `${p.a}|${p.b}`;

/** Semantic pairs place only new tasks: they are asked for again only when the set of tasks changed. */
export function needsPairs(prev: TaskNode[], next: TaskNode[]): boolean {
  const known = new Map(prev.map((n) => [n.id, n.project_id]));
  return next.some((n) => known.get(n.id) !== n.project_id);
}

export type Point = { x: number; y: number };

/** Two view keys of one board that differ only in folds: grouping and time direction are the same. */
export function sameMap(a: string, b: string): boolean {
  const [x, y] = [JSON.parse(a), JSON.parse(b)];
  return [0, 1, 2].every((i) => x[i] === y[i]);
}

/** The task that has to stay where the eye is: the picked one, else the one nearest to the centre. */
export function anchorOf(
  prev: MaceLayout,
  next: MaceLayout,
  pickedId: string | null,
  centre: Point,
): string | null {
  if (pickedId && prev.byId.has(pickedId) && next.byId.has(pickedId)) return pickedId;
  let best: string | null = null;
  let bestD = Infinity;
  for (const n of prev.nodes) {
    const d = (n.x - centre.x) ** 2 + (n.y - centre.y) ** 2;
    if (d < bestD && next.byId.has(n.id)) {
      best = n.id;
      bestD = d;
    }
  }
  return best;
}

/**
 * Carry the shown positions over to a new layout of the same view. Returns the shift the camera
 * takes together with the anchor; `shown` then holds a start point for every node that has to glide.
 */
export function carryOver(
  prev: MaceLayout,
  next: MaceLayout,
  shown: Map<string, Point>,
  anchorId: string | null,
): Point {
  const from = anchorId ? prev.byId.get(anchorId) : undefined;
  const to = anchorId ? next.byId.get(anchorId) : undefined;
  const shift = from && to ? { x: to.x - from.x, y: to.y - from.y } : { x: 0, y: 0 };
  for (const n of next.nodes) {
    const old = prev.byId.get(n.id);
    if (!old) continue;
    const at = shown.get(n.id);
    const x = (at?.x ?? old.x) + shift.x;
    const y = (at?.y ?? old.y) + shift.y;
    if (at || Math.abs(x - n.x) > 0.35 || Math.abs(y - n.y) > 0.35) shown.set(n.id, { x, y });
  }
  for (const id of [...shown.keys()]) if (!next.byId.has(id)) shown.delete(id);
  return shift;
}

/**
 * The unfolded branch on a re-read: who was in it keeps the place, a newcomer takes the nearest
 * free place beside its parent (a linked task outside the tree: outward on its flank).
 */
export function settleBloom(
  last: { layout: MaceLayout; bloom: FocusBloomResult },
  layout: MaceLayout,
  bloom: FocusBloomResult,
  focusId: string,
): FocusBloomResult {
  const dx = (layout.byId.get(focusId)?.x ?? 0) - (last.layout.byId.get(focusId)?.x ?? 0);
  const dy = (layout.byId.get(focusId)?.y ?? 0) - (last.layout.byId.get(focusId)?.y ?? 0);
  const focusX = bloom.targets.get(focusId)?.x ?? 0;
  const targets: FocusBloomResult["targets"] = new Map();
  const fresh: string[] = [];
  for (const [id] of bloom.targets) {
    const old = last.bloom.targets.get(id);
    const stays =
      old &&
      last.bloom.coreSet.has(id) === bloom.coreSet.has(id) &&
      last.layout.byId.get(id)?.parentId === layout.byId.get(id)?.parentId;
    if (stays) targets.set(id, { x: old.x + dx, y: old.y + dy, pulled: old.pulled });
    else fresh.push(id);
  }
  const free = (x: number, y: number) => {
    for (const t of targets.values()) if (Math.abs(t.y - y) < 22 && Math.abs(t.x - x) < 52) return false;
    return true;
  };
  // Parents first, so a new branch grows from its own new root
  fresh.sort((a, b) => (layout.byId.get(a)?.depth ?? 0) - (layout.byId.get(b)?.depth ?? 0) || (a < b ? -1 : 1));
  for (const id of fresh) {
    const t = bloom.targets.get(id)!;
    const parent = bloom.coreSet.has(id) ? targets.get(layout.byId.get(id)?.parentId ?? "") : undefined;
    const from = parent?.x ?? t.x;
    const side = t.x - (parent ? from : focusX) < 0 ? -1 : 1;
    let x = from;
    for (let k = 0; k < 400 && !free(x, t.y); k++) {
      // beside the parent on both sides in turn, on a flank only outward
      const step = parent ? Math.ceil((k + 1) / 2) * (k % 2 === 0 ? 1 : -1) : k + 1;
      x = from + side * step * 26;
    }
    targets.set(id, { x, y: t.y, pulled: t.pulled });
  }
  const all = [...targets.values()];
  return {
    ...bloom,
    targets,
    bloomBounds: {
      minX: Math.min(...all.map((t) => t.x)),
      maxX: Math.max(...all.map((t) => t.x)),
      minY: Math.min(...all.map((t) => t.y)),
      maxY: Math.max(...all.map((t) => t.y)),
    },
  };
}
