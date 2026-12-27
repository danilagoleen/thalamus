import { describe, expect, it } from "vitest";
import type { TaskNode } from "../types";
import { buildMaceLayout } from "./maceLayout";
import {
  buildFarMap, cellOf, figureLines, LINE_H, linesWidth, noCounts, ROW_MIN, stateOf, stepFor, territoryBands, totalOf,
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

  it("gives every project its own column in the order of the map", () => {
    const far = buildFarMap(layout, 28);
    expect(far.columns.map((c) => c.key)).toEqual(layout.countries.map((c) => c.project));
  });

  it("puts the strips side by side in the order of the map, every task of a project inside its own", () => {
    for (const chosen of [null, new Set(["BIG", "tiny4"])]) {
      const bands = territoryBands(layout.countries, chosen);
      expect(bands.length).toBe(chosen ? 2 : layout.countries.length);
      bands.slice(1).forEach((b, i) => expect(b.x0).toBe(bands[i].x1));
      for (const b of bands) {
        for (const ln of layout.nodes.filter((n) => n.groupKey === b.country.project)) {
          expect(ln.x).toBeGreaterThan(b.x0);
          expect(ln.x).toBeLessThan(b.x1);
        }
      }
    }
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
  const all = { hand: 2, work: 3, open: 25, waits: 4, done: 60, closed: 5 };
  const flat = (w: number, h: number, c = all) => figureLines(c, w, h).flat();

  it("shows every number in one line when there is room, under each other when it is narrow", () => {
    expect(figureLines(all, 300, 12)).toHaveLength(1);
    const narrow = figureLines(all, 26, 5 * LINE_H);
    expect(narrow).toHaveLength(5);
    expect(narrow.flat()).toEqual(figureLines(all, 300, 12).flat());
    expect(linesWidth(narrow)).toBeLessThanOrEqual(26);
  });

  it("shows one unfinished among 99 finished in a narrow column", () => {
    for (const s of ["hand", "work", "open", "waits"] as const) {
      expect(flat(18, LINE_H, { ...noCounts(), done: 99, [s]: 1 })).toContainEqual({ state: s, count: 1 });
    }
  });

  it("drops the finished first and never the mark of unfinished work", () => {
    expect(flat(300, 12).slice(-1)[0]).toEqual({ state: "done", count: 65 });
    for (const w of [4, 11, 20, 40, 60]) {
      for (const h of [8, 12, 24, 40]) {
        expect(flat(w, h).slice(0, 4).map((f) => f.state)).toEqual(["hand", "work", "open", "waits"]);
      }
    }
    expect(flat(60, 12).map((f) => f.count)).toEqual([2, null, null, null]);
  });

  it("takes weeks only when every row has room", () => {
    expect(stepFor(40, 40 * ROW_MIN)).toBe(7);
    expect(stepFor(40, 40 * ROW_MIN - 1)).toBe(28);
  });
});
