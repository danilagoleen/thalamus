import { afterEach, describe, expect, it, vi } from "vitest";
import mapSource from "../components/MaceCanvas.tsx?raw";
import { ALERT, STATUS_META } from "../status";
import type { TaskNode } from "../types";
import { drawArrow, drawContour, formPath, kindAndWhy, kindOf, kindWords, markLayers, markRadius, nodeLight, PIN_TIP, pinPath, pointBefore, RINGS_FROM, roomAround, searchIsOpen, wearsPin, type Kind, type LightInput } from "./nodeMark";

const base: LightInput = {
  isPicked: false, isHovered: false, hasFocus: false, inGroup: false,
  hasSearch: false, isHit: false, over: false, outOfScope: false, focusDim: 1, rest: 0.07,
};
const light = (o: Partial<LightInput>) => nodeLight({ ...base, ...o });

describe("light of a task", () => {
  it("a search in an open group keeps open work fully lit and lets finished work step back", () => {
    const group = { hasFocus: true, inGroup: true, hasSearch: true };
    expect(light(group)).toEqual({ dim: false, alpha: 1 });
    expect(light({ ...group, over: true })).toEqual({ dim: false, alpha: 0.55 });
    expect(light({ ...group, over: true, isHit: true })).toEqual({ dim: false, alpha: 1 });
    expect(light({ ...group, over: true, isPicked: true }).alpha).toBe(1);
    expect(light({ hasFocus: true, hasSearch: true, isHit: true })).toEqual({ dim: true, alpha: 0.07 });
  });

  it("without an open group a search dims what it did not find, open work stays readable", () => {
    expect(light({ hasSearch: true, over: true })).toEqual({ dim: true, alpha: 0.16 });
    expect(light({ hasSearch: true })).toEqual({ dim: true, alpha: 0.5 });
    expect(light({ hasSearch: true, isHit: true, over: true })).toEqual({ dim: false, alpha: 1 });
    expect(light({})).toEqual({ dim: false, alpha: 1 });
  });

  it("a search that found only the picked task is over", () => {
    expect(searchIsOpen(new Set(["a"]), "a")).toBe(false);
    expect(searchIsOpen(new Set(["a"]), "b")).toBe(true);
    expect(searchIsOpen(new Set(["a"]), null)).toBe(true);
    expect(searchIsOpen(new Set(["a", "b"]), "a")).toBe(true);
    expect(searchIsOpen(new Set(), "a")).toBe(false);
    expect(searchIsOpen(null, null)).toBe(false);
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

  it("takes the kind only from the board: tag life, the media profile, domain media with its files, then the common form", () => {
    expect(kindOf({ domain: "media", tags: ["Life"] })).toBe("life");
    expect(kindOf({ domain: " Media ", tags: ["lifetime"] })).toBe("media");
    expect(kindOf({ domain: "harness", tags: [] })).toBe("code");
    expect(kindOf({ domain: null })).toBe("code");
    // In the domain media the files decide: program source is a tool
    expect(kindAndWhy({ domain: "media", source_files: "changed" })).toEqual({ kind: "code", why: "by the files changed" });
    expect(kindAndWhy({ domain: "media", source_files: "named" })).toEqual({ kind: "code", why: "by the files named" });
    expect(kindAndWhy({ domain: "media", source_files: null })).toEqual({ kind: "media", why: "by the board's subject" });
    // The profile of a delivery outranks the files, a tag outranks both
    expect(kindOf({ domain: "media", task_origin: "media_profile", source_files: "changed" })).toBe("media");
    expect(kindOf({ domain: "", task_origin: "media_profile" })).toBe("media");
    expect(kindOf({ domain: "media", tags: ["life"], task_origin: "media_profile", source_files: "changed" })).toBe("life");
    // An edit kept in a commit is still media
    const edit: TaskNode = { id: "e", title: "", status: "done_main", priority: 2, project_id: "p", created_at: "", updated_at: "", completed_at: "", parent_id: null, domain: "media", result_class: "commit" };
    expect(kindOf(edit)).toBe("media");
    expect(kindAndWhy({ domain: "harness", source_files: "changed" })).toEqual({ kind: "code", why: null });
    expect(new Set(kinds.map((k) => formPath(k, 6))).size).toBe(3);
  });

  it("the author's choice outranks every sign, a guess the board stored does not count", () => {
    const signs = { domain: "media", tags: ["life"], task_origin: "media_profile", source_files: "changed" as const };
    for (const kind of kinds) {
      const chosen = { ...signs, work_kind: kind, work_kind_source: "explicit" };
      expect(kindAndWhy(chosen)).toEqual({ kind, why: "chosen by the author" });
      expect(kindWords(chosen)).toBe(`${kind}, chosen by the author`);
    }
    const old = { domain: "media", source_files: null };
    for (const work_kind_source of ["evidence", "parent", null, undefined])
      expect(kindAndWhy({ ...old, work_kind: "code", work_kind_source })).toEqual(kindAndWhy(old));
    expect(kindAndWhy({ ...old, work_kind: "music", work_kind_source: "explicit" })).toEqual(kindAndWhy(old));
    expect(kindWords(old)).toBe("media, derived by the board's subject");
    expect(kindWords({ domain: "harness" })).toBe("code, derived by default, the board says nothing");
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

  it("a pin draws the outline itself out into a point below and leaves the inside alone", () => {
    const lowest = (d: string) => {
      const v = d.match(/-?[\d.]+/g)!.map(Number);
      return Math.max(...v.filter((_, i) => i % 2 === 1));
    };
    for (const kind of kinds)
      for (const r of [3, 7, 20])
        for (const s of ["pending", "claimed", "done_worktree", "done_main", "needs_fix", "hold"]) {
          const plain = markLayers(kind, s, false, r);
          const pinned = markLayers(kind, s, true, r);
          // As many layers as without a pin: no separate triangle, only other outlines
          expect(pinned.map(({ d: _, ...look }) => look)).toEqual(plain.map(({ d: _, ...look }) => look));
          expect(pinned[0].d).not.toBe(plain[0].d);
          expect(pinned[0].d.match(/M/g)).toHaveLength(1);
          const shared = r < RINGS_FROM ? 1 : 2;
          expect(pinned.slice(shared)).toEqual(plain.slice(shared));
        }
    // The point is exactly under the task, long from afar, and never reaches the arrow of an order line
    for (const kind of kinds) {
      expect(pinPath(kind, 10, false)).toContain("0 21");
      expect(pinPath(kind, 10, true)).toContain("0 25");
    }
    expect(lowest(pinPath("code", 6.5, false))).toBeLessThan(17);
    expect(new Set(kinds.map((k) => pinPath(k, 10, false))).size).toBe(3);
  });

  it("an arrowhead is a line and not a filled triangle", () => {
    const calls: string[] = [];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (_, k) => (...a: number[]) => calls.push(`${String(k)} ${a.map((v) => (typeof v === "number" ? Math.round(v) : v))}`),
      set: () => true,
    });
    drawArrow(ctx as unknown as CanvasRenderingContext2D, [100, 50], -Math.PI / 2, 10, "#fff");
    expect(calls.some((c) => /^(fill|closePath)/.test(c))).toBe(false);
    expect(calls).toContain("lineTo 100,50");
    expect(calls.filter((c) => /^(moveTo|lineTo) \d+,59$/.test(c))).toHaveLength(2);
    // Turned to the right its ends lie on the left
    calls.length = 0;
    drawArrow(ctx as unknown as CanvasRenderingContext2D, [100, 50], 0, 10, "#fff");
    expect(calls.filter((c) => /^(moveTo|lineTo) 91,\d+$/.test(c))).toHaveLength(2);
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

describe("lines around a task", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("have the form of the kind at any radius, with the line and the dash as thick as asked", () => {
    const made: string[] = [];
    vi.stubGlobal("Path2D", class { constructor(public d: string) { made.push(d); } });
    for (const pinned of [false, true])
      for (const kind of ["media", "code", "life"] as Kind[])
      for (const r of [7, 12.34, 40]) {
        const seen: Record<string, unknown> = {};
        const ctx = {
          save() {}, restore() {},
          translate: (x: number, y: number) => (seen.at = [x, y]),
          scale: (x: number, y: number) => (seen.scale = [x, y]),
          setLineDash: (d: number[]) => (seen.dash = d),
          stroke: (p: { d: string }) => (seen.d = p.d),
          lineWidth: 0,
          strokeStyle: "",
        };
        drawContour(ctx as unknown as CanvasRenderingContext2D, 3, 4, kind, r, "#abc", 0.9, [2, 3], pinned);
        expect(seen).toMatchObject({ at: [3, 4], scale: [r, r], d: pinned ? pinPath(kind, 1, false) : formPath(kind, 1) });
        expect(ctx.strokeStyle).toBe("#abc");
        expect(ctx.lineWidth * r).toBeCloseTo(0.9);
        expect((seen.dash as number[]).map((v) => v * r)).toEqual([expect.closeTo(2), expect.closeTo(3)]);
      }
    // A breathing line has a new radius in every frame: it must not leave a new path behind each time
    expect(made).toHaveLength(6);
  });

  it("the point of an outer line lies below the point of the mark, a cross wears no pin", () => {
    expect(pinPath("media", 10.5, false)).toContain(`0 ${10.5 * PIN_TIP}`);
    expect(10.5 * PIN_TIP).toBeGreaterThan(6.5 * PIN_TIP + 5);
    expect(wearsPin({ has_pin: true, status: "done_main" })).toBe(true);
    expect(wearsPin({ has_pin: false, status: "done_main" })).toBe(false);
    expect(wearsPin({ has_pin: true, status: "cancelled" })).toBe(false);
  });

  it("on the map no circle is stroked around a task", () => {
    const from = mapSource.indexOf("const contour = ");
    const body = mapSource.slice(from, mapSource.indexOf("const hitR = ", from));
    expect(body.match(/\bcontour\(/g)).toHaveLength(5);
    // Every one of them knows about the pin, or a closed line swallows its point
    expect(body).toContain("drawContour(ctx, sx, sy, kind, r, stroke, width, dash, pinned);");
    expect(body).toMatch(/if \(pinned\) ctx\.globalAlpha = coreAlpha;\s*contour\(ringR, ringLight, pinned \? 1\.7 : 0\.95\);/);
    expect(body).not.toMatch(/ctx\.arc\([^;]*;\s*ctx\.stroke\(/);
  });
});
