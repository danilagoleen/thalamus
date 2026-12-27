import { metaOf } from "../status";
import type { LayoutNode, MaceLayout } from "./maceLayout";

/**
 * The far view: a group is a project over a stretch of time. It is worked out from the tasks on
 * every reading and stored nowhere. Unfinished work is counted apart from the finished.
 */

const DAY_MS = 86_400_000;
/** A Monday. Every cell is cut from it, so a week lies wholly inside its four weeks. */
const FIRST_MONDAY = Date.UTC(2026, 0, 5);

export type StepDays = 28 | 7;
export type State = "hand" | "work" | "open" | "waits" | "done" | "closed";
export const UNFINISHED: State[] = ["hand", "work", "open", "waits"];
export type Counts = Record<State, number>;

export const noCounts = (): Counts => ({ hand: 0, work: 0, open: 0, waits: 0, done: 0, closed: 0 });
export const totalOf = (c: Counts): number => c.hand + c.work + c.open + c.waits + c.done + c.closed;

export function stateOf(status: string): State {
  const { group, mark } = metaOf(status);
  if (mark === "waits") return "waits";
  return ({ alert: "hand", active: "work", pending: "open", done: "done", closed: "closed" } as const)[group];
}

export const cellOf = (ms: number, step: StepDays): number => Math.floor((ms - FIRST_MONDAY) / (step * DAY_MS));
export const cellStart = (cell: number, step: StepDays): number => FIRST_MONDAY + cell * step * DAY_MS;

export type Group = { cell: number; ids: string[]; counts: Counts };
export type Column = {
  key: string;
  /** more than one only in the shared column of small projects */
  projects: string[];
  counts: Counts;
  groups: Map<number, Group>;
};
export type FarMap = { step: StepDays; columns: Column[]; cells: number[] };

/** Smaller projects share one column */
export const SMALL_PROJECT = 10;
export const SMALL_KEY = "\u0000small";

function put(col: Column, cell: number, ln: LayoutNode) {
  let g = col.groups.get(cell);
  if (!g) col.groups.set(cell, (g = { cell, ids: [], counts: noCounts() }));
  const s = stateOf(ln.node.status);
  g.ids.push(ln.id);
  g.counts[s]++;
  col.counts[s]++;
}

/** Projects keep the order they have on the map. `only`: the small projects, each in its own column. */
export function buildFarMap(
  layout: MaceLayout,
  step: StepDays,
  shown: (ln: LayoutNode) => boolean = () => true,
  only: "all" | "small" = "all",
): FarMap {
  // Small by all its tasks: a filter must not move a project to another column
  const isSmall = new Map(layout.countries.map((c) => [c.project, c.count < SMALL_PROJECT]));
  const smallCount = [...isSmall.values()].filter(Boolean).length;
  const byKey = new Map<string, Column>();
  const add = (key: string, projects: string[]) => byKey.set(key, { key, projects, counts: noCounts(), groups: new Map() });
  const share = only === "all" && smallCount > 1;
  for (const c of layout.countries) {
    if (only === "small" && !isSmall.get(c.project)) continue;
    if (!(share && isSmall.get(c.project))) add(c.project, [c.project]);
  }
  if (share) add(SMALL_KEY, layout.countries.filter((c) => isSmall.get(c.project)).map((c) => c.project));

  const cells = new Set<number>();
  for (const ln of layout.nodes) {
    if (!shown(ln)) continue;
    const col = byKey.get(share && isSmall.get(ln.groupKey) ? SMALL_KEY : ln.groupKey);
    if (!col) continue;
    const cell = cellOf(ln.createdMs, step);
    cells.add(cell);
    put(col, cell, ln);
  }
  return {
    step,
    columns: [...byKey.values()].filter((c) => c.groups.size > 0),
    cells: [...cells].sort((a, b) => a - b),
  };
}

/** Below this a row has no room for its figures */
export const ROW_MIN = 19;
/** Weeks when every week with tasks gets a row high enough, otherwise four weeks. */
export const stepFor = (weeks: number, height: number): StepDays => (weeks * ROW_MIN <= height ? 7 : 28);

export const COLUMN_MIN = 44;

/** By the square root of the tasks, but every column has room for its figures. */
export function columnWidths(sizes: number[], width: number): number[] {
  const min = Math.min(COLUMN_MIN, width / Math.max(1, sizes.length));
  const roots = sizes.map((n) => Math.sqrt(n));
  const narrow = new Set<number>();
  for (;;) {
    const sum = roots.reduce((a, r, i) => (narrow.has(i) ? a : a + r), 0) || 1;
    const perRoot = (width - min * narrow.size) / sum;
    const more = roots.findIndex((r, i) => !narrow.has(i) && r * perRoot < min - 1e-9);
    if (more < 0) return roots.map((r, i) => (narrow.has(i) ? min : r * perRoot));
    narrow.add(more);
  }
}

/** `count` null: only the mark is drawn, the number is in the hint */
export type Figure = { state: State; count: number | null };
export const MARK_W = 9;
const DIGIT_W = 6.2;
const FIGURE_GAP = 3;
export const figureWidth = (f: Figure): number =>
  MARK_W + (f.count === null ? 0 : 2 + String(f.count).length * DIGIT_W) + FIGURE_GAP;

/**
 * What a group says in the given room. The number of the finished goes first, then numbers of the
 * lesser states; the mark of a state with unfinished work never goes.
 */
export function figuresFor(c: Counts, room: number): Figure[] {
  const open: Figure[] = UNFINISHED.filter((s) => c[s] > 0).map((state) => ({ state, count: c[state] }));
  const finished = c.done + c.closed;
  const all: Figure[] = finished ? [...open, { state: "done", count: finished }] : open;
  const fits = (fs: Figure[]) => fs.reduce((a, f) => a + figureWidth(f), -FIGURE_GAP) <= room;
  if (fits(all) || !open.length) return all;
  const out = open.map((f) => ({ ...f }));
  for (let i = out.length - 1; i >= 0 && !fits(out); i--) out[i].count = null;
  return out;
}
