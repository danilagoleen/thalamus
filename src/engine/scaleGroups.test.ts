import { describe, expect, it } from "vitest";
import type { TaskNode } from "../types";
import { buildMaceLayout } from "./maceLayout";
import {
  buildFarMap, cellOf, COLUMN_MIN, columnWidths, figuresFor, figureWidth, noCounts, ROW_MIN, SMALL_KEY, stateOf, stepFor, totalOf,
} from "./scaleGroups";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 1, 3, 9);
const STATUSES = ["pending", "claimed", "needs_fix", "hold", "done_main", "done_worktree", "cancelled"];
const task = (i: number, project: string, day: number, status: string): TaskNode => ({
  id: `t${i}`, title: `Task ${i}`, status, priority: 3, project_id: project,
  created_at: new Date(T0 + day * DAY).toISOString(), updated_at: "", completed_at: "", parent_id: null,
});
const nodes: TaskNode[] = [];
for (let i = 0; i < 260; i++) {
  const project = i % 5 < 3 ? "BIG" : i % 5 === 3 ? "MID" : `tiny${i % 9}`;
  nodes.push(task(i, project, (i * 37) % 190, STATUSES[(i * 5) % STATUSES.length]));
}
const layout = buildMaceLayout(nodes, [], { direction: "up", foldGaps: true, nowMs: T0 + 200 * DAY });

describe("far view: groups of a project over a stretch of time", () => {
  it("puts every task into exactly one group and keeps the sums of the board at both steps", () => {
    const board = noCounts();
    for (const n of nodes) board[stateOf(n.status)]++;
    for (const step of [28, 7] as const) {
      const far = buildFarMap(layout, step);
      const ids = far.columns.flatMap((c) => [...c.groups.values()].flatMap((g) => g.ids));
      expect(ids.length).toBe(nodes.length);
      expect(new Set(ids).size).toBe(nodes.length);
      const sum = noCounts();
      for (const c of far.columns) {
        for (const g of c.groups.values()) {
          expect(g.ids.length).toBeGreaterThan(0);
          expect(totalOf(g.counts)).toBe(g.ids.length);
          for (const s of Object.keys(sum) as (keyof typeof sum)[]) sum[s] += g.counts[s];
        }
      }
      expect(sum).toEqual(board);
    }
  });

  it("keeps a week wholly inside its four weeks, before the first Monday too", () => {
    for (let d = -400; d < 400; d++) {
      const ms = T0 + d * DAY;
      expect(Math.floor(cellOf(ms, 7) / 4)).toBe(cellOf(ms, 28));
    }
  });

  it("keeps the order of the projects, shares one column among small ones and opens it", () => {
    const far = buildFarMap(layout, 28);
    const small = far.columns.find((c) => c.key === SMALL_KEY)!;
    expect(small.projects.length).toBeGreaterThan(1);
    const big = far.columns.filter((c) => c.key !== SMALL_KEY).map((c) => c.key);
    expect(big).toEqual(layout.countries.map((c) => c.project).filter((p) => big.includes(p)));
    const opened = buildFarMap(layout, 28, undefined, "small");
    expect(opened.columns.map((c) => c.key).sort()).toEqual([...small.projects].sort());
    expect(opened.columns.reduce((a, c) => a + totalOf(c.counts), 0)).toBe(totalOf(small.counts));
  });

  it("leaves out empty columns under a filter and does not move a project to another column", () => {
    const far = buildFarMap(layout, 28, (ln) => ln.groupKey === "BIG" && ln.node.status === "hold");
    expect(far.columns.map((c) => c.key)).toEqual(["BIG"]);
    expect(far.columns[0].counts.waits).toBe(totalOf(far.columns[0].counts));
  });

  it("the same facts give the same picture", () => {
    expect(buildFarMap(layout, 7)).toEqual(buildFarMap(layout, 7));
  });
});

describe("far view: figures", () => {
  const width = (fs: ReturnType<typeof figuresFor>) => fs.reduce((a, f) => a + figureWidth(f), -3);

  it("shows one unfinished among 99 finished in the narrowest column", () => {
    for (const s of ["hand", "work", "open", "waits"] as const) {
      const fs = figuresFor({ ...noCounts(), done: 99, [s]: 1 }, COLUMN_MIN - 6);
      expect(fs).toContainEqual({ state: s, count: 1 });
    }
  });

  it("drops the finished first and never the mark of unfinished work", () => {
    const c = { hand: 2, work: 3, open: 25, waits: 4, done: 60, closed: 5 };
    expect(figuresFor(c, 300).slice(-1)[0]).toEqual({ state: "done", count: 65 });
    const tight = figuresFor(c, 34);
    expect(tight.map((f) => f.state)).toEqual(["hand", "work", "open", "waits"]);
    expect(figuresFor(c, 60).map((f) => f.count)).toEqual([2, null, null, null]);
  });

  it("keeps up to two states inside the narrowest body", () => {
    expect(width(figuresFor({ ...noCounts(), open: 24, waits: 1, done: 9 }, COLUMN_MIN - 6))).toBeLessThanOrEqual(COLUMN_MIN - 6);
  });

  it("gives every column its least width and fills the screen", () => {
    const w = columnWidths([1933, 1596, 12, 10, 124], 1200);
    expect(Math.min(...w)).toBeGreaterThanOrEqual(COLUMN_MIN);
    expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1200);
    expect(w[0]).toBeGreaterThan(w[1]);
    expect(columnWidths(Array(100).fill(5), 1000).reduce((a, b) => a + b, 0)).toBeCloseTo(1000);
  });

  it("takes weeks only when every row has room", () => {
    expect(stepFor(40, 40 * ROW_MIN)).toBe(7);
    expect(stepFor(40, 40 * ROW_MIN - 1)).toBe(28);
  });
});
