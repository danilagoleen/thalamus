import { metaOf } from "../status";
import type { CountryRegion, LayoutNode, MaceLayout } from "./maceLayout";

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
export type Column = { key: string; counts: Counts; groups: Map<number, Group> };
export type FarMap = { step: StepDays; columns: Column[]; cells: number[] };

function put(col: Column, cell: number, ln: LayoutNode) {
  let g = col.groups.get(cell);
  if (!g) col.groups.set(cell, (g = { cell, ids: [], counts: noCounts() }));
  const s = stateOf(ln.node.status);
  g.ids.push(ln.id);
  g.counts[s]++;
  col.counts[s]++;
}

/** One column to a project, in the order of the map. */
export function buildFarMap(
  layout: MaceLayout,
  step: StepDays,
  shown: (ln: LayoutNode) => boolean = () => true,
): FarMap {
  const byKey = new Map<string, Column>(
    layout.countries.map((c) => [c.project, { key: c.project, counts: noCounts(), groups: new Map() }]),
  );
  const cells = new Set<number>();
  for (const ln of layout.nodes) {
    const col = shown(ln) ? byKey.get(ln.groupKey) : undefined;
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

export type Band = { country: CountryRegion; x0: number; x1: number };

/** The strips of the projects in world X, each up to the middle of the gap to its neighbour. The map and the far view share them. */
export function territoryBands(countries: CountryRegion[], chosen: Set<string> | null): Band[] {
  const seen = countries.filter((c) => (!chosen || chosen.size === 0 || chosen.has(c.project)) && c.count > 0);
  return seen.map((country, i) => ({
    country,
    x0: i > 0 ? (seen[i - 1].x1 + country.x0) * 0.5 : country.x0 - 68,
    x1: i < seen.length - 1 ? (country.x1 + seen[i + 1].x0) * 0.5 : country.x1 + 68,
  }));
}

/** Below this a row has no room for three lines of figures */
export const ROW_MIN = 42;
/** Weeks when every week with tasks gets a row high enough, otherwise four weeks. */
export const stepFor = (weeks: number, height: number): StepDays => (weeks * ROW_MIN <= height ? 7 : 28);

/** `count` null: only the mark is drawn, the number is in the hint */
export type Figure = { state: State; count: number | null };
export const MARK_W = 9;
const DIGIT_W = 6.2;
const FIGURE_GAP = 3;
export const figureWidth = (f: Figure): number =>
  MARK_W + (f.count === null ? 0 : 2 + String(f.count).length * DIGIT_W) + FIGURE_GAP;

export const LINE_H = 12;
const widthOf = (fs: Figure[]): number => fs.reduce((a, f) => a + figureWidth(f), -FIGURE_GAP);

/** Figures in lines no wider than `width`; a figure wider than that stands alone. */
function wrap(fs: Figure[], width: number): Figure[][] {
  const lines: Figure[][] = [];
  for (const f of fs) {
    const last = lines[lines.length - 1];
    if (last && widthOf([...last, f]) <= width) last.push(f);
    else lines.push([f]);
  }
  return lines;
}

/**
 * What a group says in the given room, line under line where the column is narrow. The number of the
 * finished goes first, then its mark, then numbers of the lesser states; the mark of a state with
 * unfinished work never goes.
 */
export function figureLines(c: Counts, width: number, height: number): Figure[][] {
  const open: Figure[] = UNFINISHED.filter((s) => c[s] > 0).map((state) => ({ state, count: c[state] }));
  const finished = c.done + c.closed;
  const tries: Figure[][] = [];
  if (finished) {
    tries.push([...open, { state: "done", count: finished }]);
    if (open.length) tries.push([...open, { state: "done", count: null }]);
  }
  for (let keep = open.length; keep >= 0; keep--) {
    if (open.length) tries.push(open.map((f, i) => (i < keep ? f : { ...f, count: null })));
  }
  if (!open.length && finished) tries.push([{ state: "done", count: null }]);
  let lines: Figure[][] = [];
  for (const t of tries) {
    lines = wrap(t, width);
    if (lines.length * LINE_H <= height && lines.every((l) => widthOf(l) <= width)) return lines;
  }
  return lines;
}
export const linesWidth = (lines: Figure[][]): number => Math.max(0, ...lines.map(widthOf));
