import { describe, expect, it } from "vitest";
import { ALERT, STATUS_META } from "../status";
import { formPath, kindOf, markLayers, markRadius, nodeLight, pointBefore, RINGS_FROM, roomAround, type Kind, type LightInput } from "./nodeMark";

const base: LightInput = {
  isPicked: false, isHovered: false, hasFocus: false, inGroup: false,
  hasSearch: false, isHit: false, outOfScope: false, focusDim: 1, rest: 0.07,
};
const light = (o: Partial<LightInput>) => nodeLight({ ...base, ...o });

describe("light of a task", () => {
  it("a search changes nothing while a group is open, inside it and around it", () => {
    for (const inGroup of [true, false])
      for (const focusDim of [0.6, 1])
        for (const isPicked of [true, false])
          expect(light({ hasFocus: true, inGroup, focusDim, isPicked, hasSearch: true }).dim).toBe(
            light({ hasFocus: true, inGroup, focusDim, isPicked }).dim,
          );
    expect(light({ hasFocus: true, inGroup: true, hasSearch: true })).toEqual({ dim: false, alpha: 1 });
    expect(light({ hasFocus: true, inGroup: true, hasSearch: true, focusDim: 0 }).alpha).toBe(1);
    expect(light({ hasFocus: true, hasSearch: true })).toEqual({ dim: true, alpha: 0.07 });
  });

  it("without an open group a search dims what it did not find", () => {
    expect(light({ hasSearch: true })).toEqual({ dim: true, alpha: 0.16 });
    expect(light({ hasSearch: true, isHit: true })).toEqual({ dim: false, alpha: 1 });
    expect(light({})).toEqual({ dim: false, alpha: 1 });
  });

  it("the scope filter still holds inside an open group, a picked task stays bright", () => {
    expect(light({ hasFocus: true, inGroup: true, outOfScope: true })).toEqual({ dim: true, alpha: 0.16 });
    expect(light({ hasSearch: true, isPicked: true })).toEqual({ dim: false, alpha: 1 });
  });
});

describe("mark of a task", () => {
  const kinds: Kind[] = ["media", "code", "life"];
  const GROUND = "#08090c";
  const lit = (status: string, r = 12, kind: Kind = "code") =>
    markLayers(kind, status, false, r).filter((l) => l.fill && l.fill !== GROUND);

  it("takes the kind only from the board: tag life, then domain media, then the common form", () => {
    expect(kindOf({ domain: "media", tags: ["Life"] })).toBe("life");
    expect(kindOf({ domain: " Media ", tags: ["lifetime"] })).toBe("media");
    expect(kindOf({ domain: "harness", tags: [] })).toBe("code");
    expect(kindOf({ domain: null })).toBe("code");
    expect(new Set(kinds.map((k) => formPath(k, 6))).size).toBe(3);
  });

  it("every step adds a ring and main is filled, in every form and at the size of the map", () => {
    for (const kind of kinds)
      for (const r of [6.5, 12, 24]) {
        const open = markLayers(kind, "pending", false, r);
        expect(open).toHaveLength(1);
        expect(open[0]).toMatchObject({ fill: GROUND });
        expect(open[0].stroke).toBeTruthy();
        expect(lit("claimed", r, kind)).toHaveLength(2);
        expect(lit("done_worktree", r, kind)).toHaveLength(3);
        const main = markLayers(kind, "done_main", false, r);
        expect(main).toHaveLength(1);
        expect(main[0].stroke).toBeUndefined();
        expect(main[0].fill).not.toBe(open[0].stroke);
      }
  });

  it("a needed fix is the second ring in colour inside a white outline", () => {
    const [outer, second] = lit("needs_fix");
    expect(lit("needs_fix")).toHaveLength(2);
    expect(outer.fill).toBe(lit("claimed")[0].fill);
    expect(second.fill).toBe(ALERT);
    expect(second.d).toBe(lit("claimed")[1].d);
    for (const s of Object.keys(STATUS_META).filter((x) => x !== "needs_fix" && x !== "failed"))
      expect(markLayers("code", s, true, 12).some((l) => l.fill === ALERT || l.stroke === ALERT)).toBe(false);
  });

  it("a small mark has no room for rings but keeps every state apart", () => {
    const states = ["pending", "claimed", "done_worktree", "done_main", "needs_fix", "hold", "cancelled"];
    const small = states.map((s) => JSON.stringify(markLayers("code", s, false, RINGS_FROM - 1)));
    expect(new Set(small).size).toBe(states.length);
  });

  it("waiting for a condition is a dashed outline, closed without work a cross in every kind", () => {
    for (const s of ["hold", "blocked"]) expect(markLayers("life", s, false, 7)[0].dash).toBeTruthy();
    expect(new Set(kinds.map((k) => JSON.stringify(markLayers(k, "cancelled", true, 7)))).size).toBe(1);
  });

  it("a pin puts a wedge under the form and changes nothing in the form", () => {
    for (const kind of kinds)
      for (const s of ["pending", "claimed", "done_worktree", "done_main", "needs_fix", "hold"]) {
        const [wedge, ...form] = markLayers(kind, s, true, 7);
        expect(form).toEqual(markLayers(kind, s, false, 7));
        expect(wedge.fill).toBe(s === "done_main" ? form[0].fill : markLayers(kind, "pending", false, 7)[0].stroke);
      }
  });

  it("an opened group gets marks with rings, the far view stays small and finished work smaller still", () => {
    const at = (o: Partial<Parameters<typeof markRadius>[0]>) =>
      markRadius({ children: 0, priority: 3, over: false, opened: false, zoom: 0.3, room: 100, ...o });
    expect(at({})).toBeLessThan(RINGS_FROM);
    expect(at({ over: true })).toBeLessThan(at({}));
    expect(at({ opened: true })).toBeGreaterThanOrEqual(RINGS_FROM);
    expect(at({ opened: true, over: true })).toBe(at({ opened: true }));
    expect(at({ zoom: 1 })).toBe(at({ opened: true }));
  });

  it("neighbours never cover each other while there is room for the smallest mark", () => {
    const points = [
      { id: "a", x: 0, y: 0 }, { id: "b", x: 1, y: 10.6 }, { id: "c", x: 0, y: 21 }, { id: "d", x: 60, y: 10 },
    ];
    const room = roomAround(points);
    const r = (id: string) => markRadius({ children: 0, priority: 3, over: false, opened: true, zoom: 0.4, room: room.get(id)! });
    expect(room.get("b")).toBeCloseTo(10.4);
    expect(r("a") + r("b")).toBeLessThan(10.6);
    expect(r("b") + r("c")).toBeLessThan(10.4);
    expect(r("d")).toBe(6.5);
  });

  it("an arrow that keeps off the wedge stays on its line, round a bend too", () => {
    const line: [number, number][] = [[0, 0], [0, 10], [10, 10]];
    expect(pointBefore(line, 4)).toEqual({ at: [6, 10], angle: 0 });
    const round = pointBefore(line, 13);
    expect(round.at[0]).toBeCloseTo(0);
    expect(round.at[1]).toBeCloseTo(7);
    expect(round.angle).toBeCloseTo(Math.PI / 2);
    expect(pointBefore(line, 99).at).toEqual([0, 0]);
  });
});
