import { describe, expect, it } from "vitest";
import demo from "../dev/mock-board.json";
import { colorOf, haloOf, metaOf, shapeOf, STATUS_META } from "../status";
import type { Edge, TaskNode, TreeAnswer } from "../types";
import { computeFocusOrderTargets, orderOf, stepsOf, titleInView, viewProjectOf } from "./focusOrder";
import { buildMaceLayout, computeFocusBloomTargets } from "./maceLayout";

/** Short fingerprint of a long text (FNV-1a). */
const print = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16);
};

const NOW = Date.parse("2026-12-26T12:00:00Z");
const node = (id: string, over: Partial<TaskNode> = {}): TaskNode => ({
  id,
  title: id,
  status: "pending",
  priority: 3,
  project_id: "HARNESS",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  completed_at: "",
  parent_id: null,
  ...over,
});
const dep = (source_id: string, target_id: string): Edge => ({ source_id, target_id, predicate: "depends_on" });
const next = (source_id: string, target_id: string): Edge => ({ source_id, target_id, predicate: "next_after" });
const rel = (source_id: string, target_id: string, predicate = "related_to"): Edge => ({ source_id, target_id, predicate });
const lay = (nodes: TaskNode[], edges: Edge[], direction: "up" | "down" = "up") =>
  buildMaceLayout(nodes, edges, { direction, foldGaps: true, nowMs: NOW });

type Order = NonNullable<ReturnType<typeof computeFocusOrderTargets>>;
const isBelow = (o: Order, a: string, b: string) => o.targets.get(a)!.y > o.targets.get(b)!.y;
const expectOrdered = (o: Order) => {
  for (const e of o.orderEdges) {
    if (!e.inCycle) expect(isBelow(o, e.before, e.after), `${e.before} below ${e.after}`).toBe(true);
  }
};

describe("switch off: the map is the same as before the order view", () => {
  const tree = (demo as unknown as { tree: TreeAnswer }).tree;
  const round = (n: number) => n.toFixed(3);

  it("keeps every coordinate of the demo board and of its plain focus bloom", () => {
    const layout = lay(tree.nodes, tree.edges);
    const lines = layout.nodes.map((n) => `${n.id} ${round(n.x)} ${round(n.y)}`);
    for (const n of layout.nodes) {
      const bloom = computeFocusBloomTargets(layout, [n.id])!;
      for (const [id, p] of bloom.targets) lines.push(`${n.id}>${id} ${round(p.x)} ${round(p.y)}`);
    }
    // Taken from the code of 4c01ca0, before this view existed.
    expect(print(lines.join("\n"))).toBe("599a1798");
  });

  it("computing the order view does not move the map", () => {
    const layout = lay(tree.nodes, tree.edges);
    const before = JSON.stringify(layout.nodes.map((n) => [n.id, n.x, n.y]));
    for (const n of layout.nodes) computeFocusOrderTargets(layout, [n.id]);
    expect(JSON.stringify(layout.nodes.map((n) => [n.id, n.x, n.y]))).toBe(before);
  });
});

describe("order view: what comes first stands below", () => {
  it("reads the two predicates in the direction the board writes them", () => {
    expect(orderOf(dep("a", "b"))).toEqual({ before: "b", after: "a" });
    expect(orderOf(next("a", "b"))).toEqual({ before: "a", after: "b" });
    for (const p of ["related_to", "regression_of", "supersedes", "duplicate_of"]) {
      expect(orderOf(rel("a", "b", p))).toBeNull();
    }
    expect(orderOf(dep("a", "a"))).toBeNull();
  });

  it("holds for any statuses, dates and time direction", () => {
    const statuses = Object.keys(STATUS_META);
    for (const direction of ["up", "down"] as const) {
      for (let s = 0; s < statuses.length; s++) {
        const at = (i: number) => ({
          status: statuses[(s + i * 5) % statuses.length],
          created_at: `2026-12-${String(20 - i * 3).padStart(2, "0")}T10:00:00Z`,
        });
        const nodes = [
          node("root", at(0)),
          ...["a", "b", "c", "d"].map((id, i) => node(id, { parent_id: "root", ...at(i + 1) })),
          node("far", { project_id: "CUT", ...at(5) }),
        ];
        const o = computeFocusOrderTargets(
          lay(nodes, [dep("b", "a"), next("b", "c"), dep("d", "c"), dep("a", "far")], direction),
          ["root"],
        )!;
        expect(o.orderEdges).toHaveLength(4);
        expectOrdered(o);
        expect(isBelow(o, "far", "d")).toBe(true);
      }
    }
  });

  it("an open parent with a finished child: the tree does not turn an order edge round", () => {
    const nodes = [
      node("epic", { status: "claimed" }),
      node("done", { parent_id: "epic", status: "done_main" }),
      node("open", { parent_id: "epic" }),
    ];
    // no order edge: containment only, the children grow from the parent
    const plain = computeFocusOrderTargets(lay(nodes, []), ["epic"])!;
    expect(isBelow(plain, "epic", "done")).toBe(true);
    // the parent waits for its child: the edge wins over the tree
    const waits = computeFocusOrderTargets(lay(nodes, [dep("epic", "done")]), ["epic"])!;
    expectOrdered(waits);
    expect(isBelow(waits, "done", "epic")).toBe(true);
    expect(isBelow(waits, "epic", "open")).toBe(true);
  });

  it("an edge into the depth of the tree wins over all the parents above it", () => {
    const nodes = [
      node("r"),
      node("m", { parent_id: "r" }),
      node("leaf", { parent_id: "m" }),
      node("other", { parent_id: "r" }),
    ];
    const o = computeFocusOrderTargets(lay(nodes, [dep("r", "leaf"), next("other", "leaf")]), ["r"])!;
    expectOrdered(o);
  });

  it("keeps the order in crowded rows that take several lines", () => {
    const kids = Array.from({ length: 48 }, (_, i) => node(`k${i}`, { parent_id: "root" }));
    const edges = Array.from({ length: 24 }, (_, i) => dep(`k${i + 24}`, `k${i}`));
    const o = computeFocusOrderTargets(lay([node("root"), ...kids], edges), ["root"])!;
    expectOrdered(o);
    const pts = [...o.targets.values()];
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        expect(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y)).toBeGreaterThan(24);
      }
    }
  });

  it("shows a cycle instead of breaking it", () => {
    const nodes = [node("r"), ...["a", "b", "c", "d"].map((id) => node(id, { parent_id: "r" }))];
    const o = computeFocusOrderTargets(lay(nodes, [dep("a", "b"), dep("b", "c"), dep("c", "a"), dep("d", "a")]), ["r"])!;
    expect(o.cycles.map((c) => [...c].sort())).toEqual([["a", "b", "c"]]);
    expect(o.orderEdges.filter((e) => e.inCycle)).toHaveLength(3);
    expect(new Set(["a", "b", "c"].map((id) => o.rankOf.get(id))).size).toBe(1);
    expect(isBelow(o, "a", "d")).toBe(true);
  });

  it("puts the relations of the picked task beside its row, level with it", () => {
    const nodes = [node("r"), node("a", { parent_id: "r" }), node("s1"), node("s2"), node("p")];
    const o = computeFocusOrderTargets(lay(nodes, [rel("a", "s1"), rel("s2", "a", "supersedes"), dep("a", "p")]), ["a"])!;
    expect(o.sideEdges).toHaveLength(2);
    for (const s of ["s1", "s2"]) {
      const p = o.targets.get(s)!;
      expect(p.y).toBe(o.targets.get("a")!.y);
      expect(Math.abs(p.x - o.targets.get("a")!.x)).toBeGreaterThan(200);
    }
  });

  it("leaves the clicked task in its place on the map", () => {
    const layout = lay([node("r"), node("a", { parent_id: "r" }), node("b", { parent_id: "r" })], [dep("b", "a")]);
    for (const id of ["r", "a", "b"]) {
      const p = computeFocusOrderTargets(layout, [id])!.targets.get(id)!;
      expect(p.x).toBeCloseTo(layout.byId.get(id)!.x, 6);
      expect(p.y).toBeCloseTo(layout.byId.get(id)!.y, 6);
    }
  });
});

describe("order view: X is belonging, solved from the weights of the map", () => {
  const pos = (o: Order, id: string) => o.targets.get(id)!;
  /** Do the straight links of two pairs cross? */
  const cross = (o: Order, [a, b]: string[], [c, d]: string[]) =>
    (pos(o, a).x - pos(o, c).x) * (pos(o, b).x - pos(o, d).x) < 0;

  it("a tree comes out where the links are a tree: branches side by side, no crossing", () => {
    const nodes = [node("r")];
    for (const b of ["a", "b", "c"]) {
      nodes.push(node(b, { parent_id: "r" }));
      for (let i = 0; i < 4; i++) {
        nodes.push(node(`${b}${i}`, { parent_id: b }), node(`${b}${i}x`, { parent_id: `${b}${i}` }));
      }
    }
    const o = computeFocusOrderTargets(lay(nodes, []), ["r"])!;
    const span = (b: string) => {
      const xs = [0, 1, 2, 3].flatMap((i) => [pos(o, `${b}${i}`).x, pos(o, `${b}${i}x`).x]);
      return [Math.min(...xs), Math.max(...xs)];
    };
    const spans = ["a", "b", "c"].map(span).sort((p, q) => p[0] - q[0]);
    expect(spans[0][1]).toBeLessThan(spans[1][0]);
    expect(spans[1][1]).toBeLessThan(spans[2][0]);
    for (const b of ["a", "b", "c"]) {
      expect(pos(o, b).x).toBeGreaterThan(span(b)[0]);
      expect(pos(o, b).x).toBeLessThan(span(b)[1]);
    }
  });

  it("keeps several sources and a meeting: nobody is made the main parent", () => {
    const nodes = [
      node("r"),
      ...["s1", "s2", "s3"].map((id) => node(id, { project_id: "CUT" })),
      node("join", { parent_id: "r" }),
    ];
    const edges = [dep("join", "s1"), dep("join", "s2"), dep("join", "s3")];
    const o = computeFocusOrderTargets(lay(nodes, edges), ["r"])!;
    expectOrdered(o);
    expect(o.orderEdges).toHaveLength(3);
    const xs = ["s1", "s2", "s3", "r"].map((id) => pos(o, id).x);
    expect(new Set(xs.map(Math.round)).size).toBe(4);
    expect(pos(o, "join").x).toBeGreaterThan(Math.min(...xs));
    expect(pos(o, "join").x).toBeLessThan(Math.max(...xs));
  });

  it("untangles order edges between two branches", () => {
    const nodes = [node("r")];
    for (let i = 0; i < 5; i++) nodes.push(node(`a${i}`, { parent_id: "r" }), node(`b${i}`));
    const pairs = [0, 1, 2, 3, 4].map((i) => [`a${i}`, `b${(i * 2) % 5}`]);
    const o = computeFocusOrderTargets(lay(nodes, pairs.map(([a, b]) => dep(b, a))), ["r"])!;
    for (const p of pairs) for (const q of pairs) if (p !== q) expect(cross(o, p, q)).toBe(false);
  });

  it("keeps tangled graphs readable: links drawn along their bends cross no more than now", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let crossings = 0;
    for (let g = 0; g < 20; g++) {
      const nodes = [node("n0")];
      for (let i = 1; i < 32; i++) nodes.push(node(`n${i}`, { parent_id: `n${rnd(Math.min(i, 12))}` }));
      const edges = Array.from({ length: 12 }, () => [rnd(32), rnd(32)].sort((x, y) => x - y))
        .filter(([x, y]) => x !== y)
        .map(([x, y]) => dep(`n${y}`, `n${x}`));
      const o = computeFocusOrderTargets(lay(nodes, edges), ["n0"])!;
      expectOrdered(o);
      const lines = [
        ...o.orderEdges.map((e) => [e.before, e.after]),
        ...o.nesting.map((n) => [n.parentId, n.childId]),
      ].map(([p, q]) => {
        const [lo, hi] = pos(o, p).y > pos(o, q).y ? [p, q] : [q, p];
        return { ends: [p, q], pts: [pos(o, lo), ...(o.routes.get(`${lo}|${hi}`) ?? []), pos(o, hi)] };
      });
      type P = { x: number; y: number };
      const turn = (p: P, q: P, r: P) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
      const meet = (p: P, q: P, r: P, t: P) => turn(p, q, r) * turn(p, q, t) < 0 && turn(r, t, p) * turn(r, t, q) < 0;
      lines.forEach((k, i) => {
        for (const m of lines.slice(i + 1)) {
          if (k.ends.some((e) => m.ends.includes(e))) continue;
          for (let u = 1; u < k.pts.length; u++) {
            for (let v = 1; v < m.pts.length; v++) if (meet(k.pts[u - 1], k.pts[u], m.pts[v - 1], m.pts[v])) crossings++;
          }
        }
      });
    }
    expect(crossings).toBeLessThanOrEqual(176); // 197 and more without the two starts or the swaps
  });

  it("a semantic pair stands closer than the same tasks without it", () => {
    const nodes = [node("r"), ...["a", "b", "c", "d", "e"].map((id) => node(id, { parent_id: "r" }))];
    for (const id of ["a", "b", "c", "d", "e"]) nodes.push(node(`${id}1`, { parent_id: id }));
    const far = (pairs: { a: string; b: string; sim: number }[]) => {
      const l = buildMaceLayout(nodes, [], { direction: "up", foldGaps: true, nowMs: NOW, semanticPairs: pairs });
      const o = computeFocusOrderTargets(l, ["r"])!;
      return Math.abs(pos(o, "a").x - pos(o, "e").x);
    };
    const other = { a: "b", b: "c", sim: 0.5 };
    expect(far([{ a: "a", b: "e", sim: 0.95 }, other])).toBeLessThan(far([other]));
  });

  it("picking another task of the group does not reshuffle it", () => {
    const nodes = [
      node("r"),
      ...["a", "b", "c"].map((id) => node(id, { parent_id: "r" })),
      node("a1", { parent_id: "a" }),
      node("s"),
    ];
    const layout = lay(nodes, [dep("c", "a"), rel("b", "s"), rel("a1", "s")]);
    const shape = (id: string) => {
      const o = computeFocusOrderTargets(layout, [id])!;
      return ["r", "a", "b", "c", "a1"].map((n) => [
        Math.round(pos(o, n).x - pos(o, "r").x),
        Math.round(pos(o, n).y - pos(o, "r").y),
      ]);
    };
    for (const id of ["a", "b", "c", "a1"]) expect(shape(id)).toEqual(shape("r"));
  });

  it("statuses do not move anybody", () => {
    const build = (status: string) => {
      const kids = Array.from({ length: 9 }, (_, i) => node(`k${i}`, { parent_id: "r", status }));
      return [...computeFocusOrderTargets(lay([node("r"), ...kids], [dep("k3", "k1")]), ["r"])!.targets];
    };
    expect(build("done_main")).toEqual(build("claimed"));
  });

  it("a link over several rows bends through the free place between its ends", () => {
    const nodes = [node("r"), ...["a", "b", "c", "d"].map((id) => node(id, { parent_id: "r" }))];
    const o = computeFocusOrderTargets(lay(nodes, [dep("b", "a"), dep("c", "b"), dep("d", "c")]), ["r"])!;
    const bends = o.routes.get("r|d")!;
    expect(bends).toHaveLength(3);
    for (const b of bends) {
      expect(b.y).toBeLessThan(pos(o, "r").y);
      expect(b.y).toBeGreaterThan(pos(o, "d").y);
      for (const id of ["a", "b", "c"]) expect(Math.hypot(b.x - pos(o, id).x, b.y - pos(o, id).y)).toBeGreaterThan(24);
    }
  });
});

describe("order view: other relations are folded until a task is picked", () => {
  const nodes = [node("r"), node("a", { parent_id: "r" }), node("b", { parent_id: "r" }), node("s"), node("must")];
  const layout = lay(nodes, [rel("a", "s"), rel("a", "b", "regression_of"), dep("b", "must")]);

  it("counts them and does not summon their tasks", () => {
    const o = computeFocusOrderTargets(layout, ["r"])!;
    expect(o.sideEdges).toHaveLength(0);
    expect(o.targets.has("s")).toBe(false);
    expect([...o.foldedSides]).toEqual([["a", 2], ["b", 1]]);
  });

  it("opens the ones of the picked task", () => {
    const o = computeFocusOrderTargets(layout, ["a"])!;
    expect(o.sideEdges).toHaveLength(2);
    expect(o.targets.has("s")).toBe(true);
    expect(o.foldedSides.size).toBe(0);
  });

  it("never folds a blocker, whoever is picked", () => {
    for (const id of ["r", "a", "b"]) {
      const o = computeFocusOrderTargets(layout, [id])!;
      expect(o.orderEdges).toHaveLength(1);
      expect(isBelow(o, "must", "b")).toBe(true);
    }
  });

  it("nesting is given apart from the order, and is silent where an order edge speaks", () => {
    const o = computeFocusOrderTargets(lay([node("r"), node("a", { parent_id: "r" }), node("b", { parent_id: "r" })], [dep("r", "a")]), ["r"])!;
    expect(o.nesting).toEqual([{ parentId: "r", childId: "b" }]);
  });
});

describe("order view: now and next", () => {
  const steps = (status: Record<string, string>, edges: Edge[]) => {
    const nodes = [node("r"), ...["a", "b", "c", "d"].map((id) => node(id, { parent_id: "r", status: status[id] ?? "pending" }))];
    const layout = lay(nodes, edges);
    return stepsOf(layout, computeFocusOrderTargets(layout, ["r"])!);
  };
  const chain = [dep("b", "a"), dep("c", "b")];

  it("next is what waits for the current step", () => {
    const s = steps({ a: "done_main", b: "claimed" }, chain);
    expect([...s.now]).toEqual(["b"]);
    expect([...s.next]).toEqual(["c"]);
    expect(s.waitsFor.get("c")).toEqual(["b"]);
  });

  it("with nothing in work it is the lowest task that waits for nothing", () => {
    expect([...steps({ a: "done_main" }, chain).next]).toEqual(["b"]);
    expect([...steps({}, chain).next]).toEqual(["a"]);
  });

  it("work that is finished but not in main does not open the next step", () => {
    const s = steps({ a: "done_worktree" }, chain);
    expect(s.waitsFor.get("b")).toEqual(["a"]);
    expect(s.next.size).toBe(0);
  });

  it("without an order nothing is called next", () => {
    const s = steps({ a: "claimed" }, [rel("a", "b")]);
    expect([...s.now]).toEqual(["a"]);
    expect(s.next.size + s.ahead.size + s.waitsFor.size).toBe(0);
  });

  it("a blocked or deferred task is not offered as next", () => {
    expect(steps({ a: "blocked" }, [dep("b", "a")]).next.size).toBe(0);
    expect(steps({ a: "hold" }, [dep("b", "a")]).next.size).toBe(0);
  });
});

describe("order view: brightness is status", () => {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const group = (g: string) => Object.keys(STATUS_META).filter((s) => metaOf(s).group === g);
  const tones = (g: string) => group(g).map((s) => lum(colorOf(s, true)));

  it("finished < waiting < active", () => {
    expect(Math.max(...tones("done"), ...tones("closed"))).toBeLessThan(Math.min(...tones("pending")));
    expect(Math.max(...tones("pending"))).toBeLessThan(Math.min(...tones("active")));
  });

  it("finished text keeps a contrast of 4.5:1 on the hover panel, light or dark spot behind it", () => {
    for (const s of [...group("done"), ...group("closed")]) {
      expect((lum(colorOf(s, true)) + 0.05) / (lum("#16171c") + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("a finished task is quiet as a whole, and the switch off keeps every ring", () => {
    const halo = (g: string) => group(g).map((s) => haloOf(s, true));
    expect(Math.max(...halo("done"), ...halo("closed"))).toBeLessThan(Math.min(...halo("pending")));
    expect(Math.max(...halo("pending"))).toBeLessThan(Math.min(...halo("active")));
    for (const s of Object.keys(STATUS_META)) expect(haloOf(s)).toBe(1);
  });

  it("finished outside main differs in shape from accepted, only in the order view", () => {
    for (const s of ["done_worktree", "verified"]) {
      expect(shapeOf(s, true)).toBe("half");
      expect(shapeOf(s)).toBe("solid");
    }
    for (const s of ["done_main", "done"]) expect(shapeOf(s, true)).toBe("solid");
  });

  it("the alert keeps its diamond and color, and the switch off keeps every color", () => {
    for (const s of ["blocked", "needs_fix", "failed"]) {
      expect(metaOf(s).shape).toBe("diamond");
      expect(colorOf(s, true)).toBe("#c87478");
    }
    for (const s of Object.keys(STATUS_META)) expect(colorOf(s)).toBe(STATUS_META[s].color);
  });
});

describe("order view: the project tag in a title", () => {
  it("is hidden only when it repeats the project of the tree and of the task", () => {
    expect(titleInView("[HARNESS] Fix the gate", "HARNESS", "HARNESS")).toBe("Fix the gate");
    expect(titleInView("[harness] Fix the gate", "HARNESS", "HARNESS")).toBe("Fix the gate");
    expect(titleInView("[THALAMUS BETA] Dock", "THALAMUS-BETA", "THALAMUS-BETA")).toBe("Dock");
    expect(titleInView("[BOARD] Fix the gate", "HARNESS", "HARNESS")).toBe("[BOARD] Fix the gate");
    expect(titleInView("[HARNESS]", "HARNESS", "HARNESS")).toBe("[HARNESS]");
    expect(titleInView("Fix the gate", "HARNESS", "HARNESS")).toBe("Fix the gate");
    expect(titleInView("[HARNESS] Fix", "HARNESS", "CUT")).toBe("[HARNESS] Fix");
    expect(titleInView("[HARNESS] Fix", "CUT", "HARNESS")).toBe("[HARNESS] Fix");
  });

  it("follows the focused tree, and without a focus the task's own tree", () => {
    const layout = lay(
      [node("h"), node("c", { project_id: "CUT" }), node("k", { project_id: "CUT", parent_id: "h" })],
      [rel("h", "c")],
    );
    const at = (id: string, focus: string | null) => viewProjectOf(layout, layout.byId.get(id)!, focus);
    expect(at("c", null)).toBe("CUT");
    expect(at("c", "h")).toBe("HARNESS");
    expect(at("k", null)).toBe("HARNESS");
  });
});
