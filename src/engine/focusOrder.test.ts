import { describe, expect, it } from "vitest";
import demo from "../dev/mock-board.json";
import { ALERT, colorOf, haloOf, isGoingOn, metaOf, STATUS_META, WORK_SILENCE_MS } from "../status";
import type { Edge, TaskNode, TreeAnswer } from "../types";
import { computeFocusOrderTargets, orderOf, settleOrder, stepsOf, titleInView, viewProjectOf } from "./focusOrder";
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

/** Crossings between the links of a group, drawn along their bends; links with a common end do not count. */
const crossingsOf = (o: Order) => {
  let crossings = 0;
  const lines = [
    ...o.orderEdges.map((e) => [e.before, e.after]),
    ...o.nesting.map((n) => [n.parentId, n.childId]),
  ].map(([p, q]) => {
    const [lo, hi] = o.targets.get(p)!.y > o.targets.get(q)!.y ? [p, q] : [q, p];
    return { ends: [p, q], pts: [o.targets.get(lo)!, ...(o.routes.get(`${lo}|${hi}`) ?? []), o.targets.get(hi)!] };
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
  return crossings;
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
    // Taken from the code of cd3e7398 (main 1.0.1), which has no order view.
    expect(print(lines.join("\n"))).toBe("6c9902dc");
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
      crossings += crossingsOf(o);
    }
    expect(crossings).toBeLessThanOrEqual(177); // 197 and more without the two starts or the swaps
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

  it("a picked task with many relations shows the ones to open work and counts the rest", () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      node(`s${String(i).padStart(2, "0")}`, { status: i % 10 === 0 ? "pending" : "done_main" }),
    );
    const l = lay([...nodes, ...many], [...many.map((n) => rel("r", n.id)), dep("r", "must")]);
    const o = computeFocusOrderTargets(l, ["r"])!;
    expect(o.sideEdges.map((e) => e.target_id).sort()).toEqual(["s00", "s10", "s20"]);
    expect([...o.sides].sort()).toEqual(["s00", "s10", "s20"]);
    expect(o.foldedSides.get("r")).toBe(27);
    expect(isBelow(o, "must", "r")).toBe(true); // what holds a task is never folded
    const allOpen = lay([...nodes, ...many.map((n) => ({ ...n, status: "pending" }))], many.map((n) => rel("r", n.id)));
    expect(computeFocusOrderTargets(allOpen, ["r"])!.sideEdges).toHaveLength(6);
  });

  it("a relation picked by itself is drawn although it is one of the folded", () => {
    const many = Array.from({ length: 9 }, (_, i) => node(`s${i}`, { status: "done_main" }));
    const edges = many.map((n) => rel("r", n.id));
    const l = lay([node("r"), ...many], edges);
    const o = computeFocusOrderTargets(l, ["r", "s3"], { kind: "edge", edge: edges[3] })!;
    expect(o.sideEdges).toEqual([edges[3]]);
    expect(o.targets.has("s3")).toBe(true);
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

describe("status is form and tone, the same in every view", () => {
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const group = (g: string) => Object.keys(STATUS_META).filter((s) => metaOf(s).group === g);
  const tones = (g: string) => group(g).map((s) => lum(colorOf(s)));

  it("finished < waiting < active", () => {
    expect(Math.max(...tones("done"), ...tones("closed"))).toBeLessThan(Math.min(...tones("pending")));
    expect(Math.max(...tones("pending"))).toBeLessThan(Math.min(...tones("active")));
  });

  it("finished text keeps a contrast of 4.5:1 on the hover panel, light or dark spot behind it", () => {
    for (const s of [...group("done"), ...group("closed")]) {
      expect((lum(colorOf(s)) + 0.05) / (lum("#16171c") + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("a finished task is quiet as a whole: rings and title", () => {
    const halo = (g: string) => group(g).map((s) => haloOf(s));
    expect(Math.max(...halo("done"), ...halo("closed"))).toBeLessThan(Math.min(...halo("pending")));
    expect(Math.max(...halo("pending"))).toBeLessThan(Math.min(...halo("active")));
  });

  it("every state has its own mark, and colour is only for work that needs a hand", () => {
    const of = (m: string) => Object.keys(STATUS_META).filter((s) => metaOf(s).mark === m).sort();
    expect(of("open")).toEqual(["pending", "queued", "recon_done", "scout_recon"]);
    expect(metaOf("a status of tomorrow").mark).toBe("open");
    expect(of("second")).toEqual(["claimed", "failed", "in_progress", "needs_fix", "running"]);
    expect(of("third")).toEqual(["done_worktree", "verified"]);
    expect(of("main")).toEqual(["done", "done_main"]);
    expect(of("waits")).toEqual(["blocked", "hold"]);
    expect(of("cross")).toEqual(["cancelled", "superseded"]);
    expect(Object.keys(STATUS_META).filter((s) => colorOf(s) === ALERT).sort()).toEqual(["failed", "needs_fix"]);
  });

  it("only work that goes on breathes: not waiting work, and not a claim the board has not heard of for long", () => {
    const ago = (ms: number) => new Date(NOW - ms).toISOString();
    expect(isGoingOn("claimed", ago(60_000), NOW)).toBe(true);
    expect(isGoingOn("claimed", ago(WORK_SILENCE_MS + 1), NOW)).toBe(false);
    expect(isGoingOn("claimed", "", NOW)).toBe(true);
    for (const s of ["pending", "done_main", "blocked", "hold"]) expect(isGoingOn(s, ago(0), NOW)).toBe(false);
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

/** A tree with order edges, leaves in groups, a blocker from outside and dates that contradict the order. */
const grove = (seed: number, size = 40) => {
  let s = seed;
  const rnd = () => ((s = Math.imul(s ^ (s >>> 13), 0x5bd1e995) + 0x6d2b79f5) >>> 0) / 4294967296;
  const at = () => new Date(Date.parse("2026-10-01T00:00:00Z") + Math.floor(rnd() * 80) * 86_400_000).toISOString();
  const statuses = Object.keys(STATUS_META);
  const nodes = [node("n00", { created_at: at() })];
  const edges: Edge[] = [];
  const name = (i: number) => `n${String(i).padStart(2, "0")}`;
  for (let i = 1; i < size; i++) {
    const parent = name(Math.floor(rnd() * Math.min(i, 8)));
    nodes.push(node(name(i), { parent_id: parent, created_at: at(), status: statuses[Math.floor(rnd() * statuses.length)] }));
    if (rnd() < 0.3) edges.push(dep(name(i), name(Math.floor(rnd() * i))));
  }
  nodes.push(node("outside", { project_id: "CUT", created_at: at() }));
  edges.push(dep(name(3), "outside"), rel("n00", "outside"));
  return { nodes, edges };
};
const rowsOf = (o: Order) => {
  const rows = new Map<number, string[]>();
  for (const [id, r] of o.rankOf) if (!o.sides.has(id)) rows.set(r, [...(rows.get(r) ?? []), id]);
  return [...rows].sort((a, b) => a[0] - b[0]).map(([, ids]) => ids);
};
const expectNoTouch = (o: Order) => {
  const all = [...o.targets];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const [[a, p], [b, q]] = [all[i], all[j]];
      expect(Math.abs(p.y - q.y) >= 22 || Math.abs(p.x - q.x) >= 40, `${a} and ${b} touch`).toBe(true);
    }
  }
};
const expectElderLower = (o: Order, layout: ReturnType<typeof lay>) => {
  const born = (id: string) => layout.byId.get(id)!.createdMs;
  const mates = (a: string, b: string) => layout.byId.get(a)!.parentId !== null && layout.byId.get(a)!.parentId === layout.byId.get(b)!.parentId;
  for (const row of rowsOf(o)) {
    for (const a of row) for (const b of row) {
      if (mates(a, b) && born(a) < born(b)) expect(o.targets.get(a)!.y, `${a} not above ${b}`).toBeGreaterThanOrEqual(o.targets.get(b)!.y);
    }
  }
};
const expectRowsApart = (o: Order) => {
  const ys = rowsOf(o).map((row) => row.map((id) => o.targets.get(id)!.y));
  for (let i = 1; i < ys.length; i++) expect(Math.min(...ys[i - 1]) - Math.max(...ys[i])).toBeGreaterThanOrEqual(39);
};

describe("order view: inside one cluster the earlier task stands a little lower", () => {
  it("in both cases, with an order and with nesting only; rows never meet and nobody is covered", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const { nodes, edges } = grove(seed);
      for (const some of [edges, []]) {
        const layout = lay(nodes, some);
        const o = computeFocusOrderTargets(layout, ["n00"])!;
        expectOrdered(o);
        expectElderLower(o, layout);
        expectRowsApart(o);
        expectNoTouch(o);
      }
    }
  });

  it("the lift is small: a row of single tasks is no higher than half the way to the next one", () => {
    const nodes = [node("r"), ...["a", "b", "c"].map((id, i) => node(id, { parent_id: "r", created_at: `202${i + 4}-01-01T00:00:00Z` }))];
    const o = computeFocusOrderTargets(lay(nodes, []), ["r"])!;
    const y = (id: string) => o.targets.get(id)!.y;
    expect(y("a")).toBeGreaterThan(y("b"));
    expect(y("b")).toBeGreaterThan(y("c"));
    expect(y("a") - y("c")).toBeLessThanOrEqual((y("r") - y("a")) / 2);
  });

  it("heights of different clusters say nothing about time: each has its own full shift, a single task the middle", () => {
    const day = (d: number) => new Date(Date.parse("2026-10-01T00:00:00Z") + d * 86_400_000).toISOString();
    const kid = (id: string, parent_id: string, d: number) => node(id, { parent_id, created_at: day(d) });
    const nodes = [node("r"), kid("p", "r", 1), kid("q", "r", 2), kid("s", "r", 3)];
    // the whole cluster of p is older than the whole cluster of q
    nodes.push(kid("p1", "p", 4), kid("p2", "p", 5), kid("q1", "q", 40), kid("q2", "q", 41), kid("s1", "s", 60));
    const o = computeFocusOrderTargets(lay(nodes, []), ["r"])!;
    const y = (id: string) => o.targets.get(id)!.y;
    expect(y("p1")).toBeGreaterThan(y("p2"));
    expect(y("q1")).toBeCloseTo(y("p1"), 6);
    expect(y("q2")).toBeCloseTo(y("p2"), 6);
    expect(y("s1")).toBeCloseTo((y("p1") + y("p2")) / 2, 6);
  });

  it("a small cluster stands in the middle of a row that a big one makes high", () => {
    const born = (i: number) => `2026-10-${String(i + 10)}T00:00:00Z`;
    const nodes = [node("r"), node("p", { parent_id: "r" }), node("q", { parent_id: "r" })];
    for (let i = 0; i < 12; i++) nodes.push(node(`p${i}`, { parent_id: "p", created_at: born(i) }));
    nodes.push(node("q0", { parent_id: "q", created_at: born(0) }), node("q1", { parent_id: "q", created_at: born(1) }));
    const o = computeFocusOrderTargets(lay(nodes, []), ["r"])!;
    const middle = (a: string, b: string) => (o.targets.get(a)!.y + o.targets.get(b)!.y) / 2;
    expect(middle("q0", "q1")).toBeCloseTo(middle("p0", "p11"), 6);
  });

  it("an all-singleton unordered row (e.g. parallel debriefs under distinct parents) lifts chronologically earlier -> later", () => {
    const nodes = [node("root", { created_at: "2026-12-14T00:00:00Z" })];
    // 18 direct children (8 leaves + 10 non-leaves with 1 grandchild each, zero order edges)
    for (let i = 0; i < 18; i++) {
      const h = String(10 + Math.floor(i / 2)).padStart(2, "0");
      const m = i % 2 === 0 ? "05" : "35";
      nodes.push(node(`c${i}`, { parent_id: "root", created_at: `2026-12-25T${h}:${m}:00Z` }));
      if (i < 10) {
        const gDate = i === 9 ? "2026-12-26T10:04:00Z" : `2026-12-25T${h}:${i % 2 === 0 ? "12" : "42"}:00Z`;
        nodes.push(node(`g${i}`, { parent_id: `c${i}`, created_at: gDate }));
      }
    }
    const o = computeFocusOrderTargets(lay(nodes, []), ["root"])!;
    // Wide mixed row-1 cluster uses full 18-child height (> 45px)
    const cSpan = o.targets.get("c0")!.y - o.targets.get("c17")!.y;
    expect(cSpan).toBeGreaterThan(75);
    // All-singleton row-2 debriefs rise monotonically earlier -> later (not a flat 0px shelf!)
    for (let i = 1; i < 10; i++) {
      expect(o.targets.get(`g${i - 1}`)!.y).toBeGreaterThan(o.targets.get(`g${i}`)!.y);
    }
    expect(o.targets.get("g0")!.y - o.targets.get("g9")!.y).toBeGreaterThan(50);
    expectRowsApart(o);
    expectNoTouch(o);
  });
});

describe("order view: a link goes around a foreign cluster", () => {
  const tangled = (size: number, seed: number) => {
    let s = seed * 7919 + size;
    const rnd = (n: number) => (s = (s * 48271) % 2147483647) % n;
    const born = () => new Date(Date.parse("2026-10-01T00:00:00Z") + rnd(60) * 86_400_000).toISOString();
    const nodes = [node("n0", { created_at: "2026-10-01T00:00:00Z" })];
    for (let i = 1; i < size; i++) {
      const parent_id = `n${rnd(Math.min(i, 5))}`;
      nodes.push(node(`n${i}`, { parent_id, created_at: born() }));
    }
    const edges = Array.from({ length: Math.ceil(size / 7) }, () => [rnd(size), rnd(size)].sort((a, b) => a - b))
      .filter(([a, b]) => a !== b)
      .map(([a, b]) => dep(`n${b}`, `n${a}`));
    const layout = lay(nodes, edges);
    return { layout, o: computeFocusOrderTargets(layout, ["n0"])! };
  };
  /** Links that go up between three or more children of a parent they do not belong to. */
  const passesOf = ({ layout, o }: ReturnType<typeof tangled>) => {
    const found: string[] = [];
    const rows = rowsOf(o);
    rows.forEach((row, r) => {
      for (const parent of new Set(row.map((id) => layout.byId.get(id)!.parentId))) {
        const xs = row.filter((id) => parent && layout.byId.get(id)!.parentId === parent).map((id) => o.targets.get(id)!.x);
        if (xs.length < 3) continue;
        for (const [key, bends] of o.routes) {
          const [from, to] = key.split("|");
          const bend = bends[r - rows.findIndex((ids) => ids.includes(from)) - 1];
          if (!bend || from === parent || to === parent) continue;
          if (bend.x > Math.min(...xs) && bend.x < Math.max(...xs)) found.push(`${key} through ${parent}`);
        }
      }
    });
    return found;
  };

  it("in a small tree like the live one, where it went straight through before", () => {
    const small = tangled(14, 22);
    expect(small.o.routes.has("n2|n7")).toBe(true); // the long link itself is still there
    expect(passesOf(small)).toEqual([]); // 1.1.2: "n2|n7 through n1"
    expectOrdered(small.o);
  });

  it("but goes freely between the children of its own parent: keeping out would only tangle it", () => {
    let crossings = 0;
    for (let seed = 1; seed <= 200; seed++) crossings += crossingsOf(tangled(20, seed).o);
    expect(crossings).toBeLessThanOrEqual(50); // 95 when they count as foreign too
  });

  it("in many tangled trees passes are rare, and the order stays right", () => {
    let passes = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const t = tangled(40, seed);
      passes += passesOf(t).length;
      expectOrdered(t.o);
    }
    expect(passes).toBeLessThanOrEqual(8); // 1.1.2: 16
  });
});

describe("order view: the open group stands still while the live board is re-read", () => {
  type Row = { nodes: TaskNode[]; edges: Edge[] };
  /** Open the group, then re-read the changed board the way the app does it. */
  const reread = (was: Row, now: Row, picked = "n00") => {
    const opts = { direction: "up" as const, foldGaps: true, nowMs: NOW };
    const before = buildMaceLayout(was.nodes, was.edges, opts);
    const open = computeFocusOrderTargets(before, [picked])!;
    const after = buildMaceLayout(now.nodes, now.edges, { ...opts, previous: before, sameView: true });
    const fresh = computeFocusOrderTargets(after, [picked])!;
    const settled = settleOrder({ layout: before, order: open }, after, fresh, picked);
    const seen = (l: typeof before, o: Order, id: string) => {
      const c = l.byId.get(picked)!;
      const t = o.targets.get(id)!;
      return { x: t.x - c.x, y: t.y - c.y };
    };
    const moved = [...open.targets.keys()].filter((id) => {
      if (!settled.targets.has(id)) return true;
      const [a, b] = [seen(before, open, id), seen(after, settled, id)];
      return Math.abs(a.x - b.x) > 1e-6 || Math.abs(a.y - b.y) > 1e-6;
    });
    const zero = (l: typeof before) => l.byId.get(picked)!;
    const bent = [...open.routes].filter(([k, bends]) => {
      const now = settled.routes.get(k);
      return !now || bends.some((p, i) => Math.hypot(p.x - zero(before).x - now[i].x + zero(after).x, p.y - zero(before).y - now[i].y + zero(after).y) > 1e-6);
    });
    return { before, open, after, fresh, settled, moved, bent: bent.map(([k]) => k) };
  };
  const seeds = Array.from({ length: 15 }, (_, i) => i + 1);

  it("nothing changed, or statuses, titles and another project did: nobody moves, the bends neither", () => {
    for (const seed of seeds) {
      const was = grove(seed);
      const now = {
        nodes: [
          ...was.nodes.map((n, i) => ({ ...n, title: `${n.title}!`, status: i % 2 ? "claimed" : "done_main" })),
          node("new", { project_id: "PRESS", created_at: "2026-12-26T11:00:00Z" }),
        ],
        edges: was.edges,
      };
      for (const next of [was, now]) {
        const r = reread(was, next);
        expect(r.moved).toEqual([]);
        expect(r.bent).toEqual([]);
      }
    }
  });

  it("a new task in the group: only it appears, in its row, above its elders, on a free place", () => {
    for (const seed of seeds) {
      const was = grove(seed);
      for (const parent of ["n00", "n05", "n39"]) {
        for (const created_at of ["2026-12-26T11:00:00Z", "2026-10-20T00:00:00Z"]) {
          const r = reread(was, { ...was, nodes: [...was.nodes, node("new", { parent_id: parent, created_at })] });
          expect(r.moved, `seed ${seed} under ${parent}`).toEqual([]);
          expect(r.bent).toEqual([]);
          expect(r.settled.targets.has("new")).toBe(true);
          expectOrdered(r.settled);
          expectElderLower(r.settled, r.after);
          expectRowsApart(r.settled);
          expectNoTouch(r.settled);
        }
      }
    }
  });

  it("many new tasks one after another stay in their rows", () => {
    let was: Row = grove(3);
    const opts = { direction: "up" as const, foldGaps: true, nowMs: NOW };
    let layout = buildMaceLayout(was.nodes, was.edges, opts);
    let order = computeFocusOrderTargets(layout, ["n00"])!;
    for (let i = 0; i < 12; i++) {
      was = { ...was, nodes: [...was.nodes, node(`new${i}`, { parent_id: i % 3 ? "n01" : "n00", created_at: `2026-12-26T0${i % 9}:00:00Z` })] };
      const after = buildMaceLayout(was.nodes, was.edges, { ...opts, previous: layout, sameView: true });
      order = settleOrder({ layout, order }, after, computeFocusOrderTargets(after, ["n00"])!, "n00");
      layout = after;
    }
    expectOrdered(order);
    expectElderLower(order, layout);
    expectRowsApart(order);
    expectNoTouch(order);
  });

  it("an order edge that changes the rows is shown at once: the order is right, whatever has to move", () => {
    for (const seed of seeds) {
      const was = grove(seed);
      const r = reread(was, { ...was, edges: [...was.edges, dep("n02", "n30"), dep("n30", "n31")] });
      expectOrdered(r.settled);
      expectRowsApart(r.settled);
    }
  });

  it("an order edge written the other way round turns the two tasks over", () => {
    const nodes = [node("n00"), node("a", { parent_id: "n00" }), node("b", { parent_id: "n00" })];
    const r = reread({ nodes, edges: [dep("b", "a")] }, { nodes, edges: [dep("a", "b")] });
    expect(isBelow(r.open, "a", "b")).toBe(true);
    expect(isBelow(r.settled, "b", "a")).toBe(true);
  });

  it("a side relation that comes or goes moves nobody in the rows", () => {
    const was = grove(5);
    const now = { nodes: [...was.nodes, node("side", { project_id: "CUT" })], edges: [...was.edges, rel("n00", "side")] };
    const r = reread(was, now);
    expect(r.moved).toEqual([]);
    expect(r.settled.sides.has("side")).toBe(true);
    expectNoTouch(r.settled);
    const gone = reread(now, was);
    expect(gone.moved).toEqual(["side"]);
  });
});
