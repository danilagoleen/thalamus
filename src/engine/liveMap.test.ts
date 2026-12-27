import { describe, expect, it } from "vitest";
import type { Edge, TaskNode } from "../types";
import { anchorOf, BoardReads, carryOver, edgeKey, mergeRows, needsPairs, nodeKey, sameMap, settleBloom, type Point } from "./liveMap";
import { buildMaceLayout, computeFocusBloomTargets, type MaceLayout } from "./maceLayout";

const T0 = Date.parse("2026-11-01T00:00:00Z");
const NOW = Date.parse("2026-12-26T12:00:00Z");
const at = (ms: number) => new Date(ms).toISOString();

function rng(seed: number) {
  let s = seed;
  return () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
}

const WORDS = ["index", "bridge", "palette", "wake", "merge", "letter", "montage", "camera", "ruler", "gate"];

/** Nine projects of very different size, trees, singles, cross-project parents and links. */
function board(seed = 7): { nodes: TaskNode[]; edges: Edge[] } {
  const r = rng(seed);
  const nodes: TaskNode[] = [];
  const edges: Edge[] = [];
  [120, 70, 40, 25, 12, 6, 3, 2, 1].forEach((size, p) => {
    const own: string[] = [];
    for (let i = 0; i < size; i++) {
      const id = `tb_${p}_${String(i).padStart(3, "0")}`;
      const far = nodes.length > 0 && r() < 0.03;
      const parent = far ? nodes[Math.floor(r() * nodes.length)].id : own.length && r() < 0.7 ? own[Math.floor(r() * own.length)] : null;
      nodes.push({
        id,
        title: `${WORDS[Math.floor(r() * 10)]} ${WORDS[Math.floor(r() * 10)]} ${WORDS[Math.floor(r() * 10)]}`,
        status: r() < 0.7 ? "done_main" : "pending",
        priority: 3,
        project_id: `P${p}`,
        created_at: at(T0 + r() * 50 * 864e5),
        updated_at: at(T0),
        completed_at: "",
        parent_id: parent,
        tags: [],
      });
      if (nodes.length > 3 && r() < 0.2) {
        edges.push({ source_id: id, target_id: nodes[Math.floor(r() * (nodes.length - 1))].id, predicate: r() < 0.5 ? "related_to" : "depends_on" });
      }
      own.push(id);
    }
  });
  return { nodes: mergeRows([], nodes, nodeKey), edges: mergeRows([], edges, edgeKey) };
}

const lay = (nodes: TaskNode[], edges: Edge[], previous?: MaceLayout, nowMs = NOW) =>
  buildMaceLayout(nodes, edges, { direction: "up", foldGaps: true, nowMs, previous, sameView: Boolean(previous) });

const moved = (a: MaceLayout, b: MaceLayout) =>
  a.nodes.filter((n) => {
    const m = b.byId.get(n.id);
    return m && (Math.abs(m.x - n.x) > 0.01 || Math.abs(m.y - n.y) > 0.01);
  });

const child = (over: Partial<TaskNode>): TaskNode => ({
  id: "tb_new",
  title: "a new task",
  status: "pending",
  priority: 3,
  project_id: "P0",
  created_at: at(NOW),
  updated_at: at(NOW),
  completed_at: "",
  parent_id: null,
  tags: [],
  ...over,
});

describe("re-read of the same facts", () => {
  const { nodes, edges } = board();

  it("gives back the same arrays, also when the board has written the rows in another order", () => {
    const copy = JSON.parse(JSON.stringify([...nodes].reverse())) as TaskNode[];
    expect(mergeRows(nodes, copy, nodeKey)).toBe(nodes);
    expect(mergeRows(edges, JSON.parse(JSON.stringify([...edges].reverse())) as Edge[], edgeKey)).toBe(edges);
  });

  it("a changed, added or removed row is seen, the others keep their object", () => {
    const next = nodes.map((n, i) => (i === 4 ? { ...n, status: "claimed", tags: ["x"] } : { ...n }));
    const out = mergeRows(nodes, next, nodeKey);
    expect(out).not.toBe(nodes);
    expect(out.filter((n, i) => n !== nodes[i]).map((n) => n.id)).toEqual([nodes[4].id]);
    expect(mergeRows(nodes, nodes.slice(1), nodeKey)).toHaveLength(nodes.length - 1);
    expect(mergeRows(nodes, [...nodes, child({})], nodeKey)).toHaveLength(nodes.length + 1);
  });

  it("moves no node, no trunk and no bloom, also hours later", () => {
    const a = lay(nodes, edges);
    const b = lay(nodes, edges, a, NOW + 5 * 36e5);
    expect(moved(a, b)).toEqual([]);
    expect(b.countries.map((c) => [c.project, c.trunkX])).toEqual(a.countries.map((c) => [c.project, c.trunkX]));
    const pick = a.branches[0].rootId;
    expect(computeFocusBloomTargets(b, [pick])!.targets).toEqual(computeFocusBloomTargets(a, [pick])!.targets);
  });

  it("asks for semantic pairs only when a task appeared or changed its project", () => {
    expect(needsPairs(nodes, nodes.map((n) => ({ ...n, status: "claimed" })))).toBe(false);
    expect(needsPairs(nodes, nodes.slice(1))).toBe(false);
    expect(needsPairs(nodes, [...nodes, child({})])).toBe(true);
    expect(needsPairs(nodes, [{ ...nodes[0], project_id: "P5" }, ...nodes.slice(1)])).toBe(true);
  });
});

describe("a real change moves only what it concerns", () => {
  const { nodes, edges } = board();
  const a = lay(nodes, edges);
  const put = (next: TaskNode[], e = edges) => lay(mergeRows(nodes, next, nodeKey), mergeRows(edges, e, edgeKey), a);

  it("status, dates, title and priority move nothing", () => {
    for (const over of [{ status: "claimed" }, { updated_at: at(NOW) }, { title: "gate gate gate" }, { priority: 1 }]) {
      expect(moved(a, put(nodes.map((n, i) => (i % 9 === 0 ? { ...n, ...over } : n))))).toEqual([]);
    }
  });

  it("a new link moves nothing", () => {
    expect(moved(a, put(nodes, [...edges, { source_id: "tb_0_001", target_id: "tb_6_001", predicate: "depends_on" }]))).toEqual([]);
  });

  it("a new task moves nothing, in a big, a tiny and a new project, with and without a parent", () => {
    for (const p of [...Array(9).keys(), 99]) {
      const b = put([...nodes, child({ project_id: `P${p}` })]);
      expect(moved(a, b)).toEqual([]);
      expect(b.byId.get("tb_new")).toBeDefined();
    }
    for (const n of nodes) {
      expect(moved(a, put([...nodes, child({ project_id: n.project_id, parent_id: n.id })]))).toEqual([]);
    }
  });

  it("a new child stands farther from the trunk than its parent, on the same side, on nobody's place", () => {
    for (const n of nodes) {
      const b = put([...nodes, child({ project_id: n.project_id, parent_id: n.id, created_at: at(Date.parse(n.created_at) + 36e5) })]);
      const trunk = b.countryByProject.get(n.project_id)!.trunkX;
      const kid = b.byId.get("tb_new")!;
      const dad = b.byId.get(n.id)!;
      const reach = Math.abs(dad.x - trunk);
      expect(Math.abs(kid.x - trunk)).toBeGreaterThan(reach);
      if (reach > 1) expect(Math.sign(kid.x - trunk)).toBe(Math.sign(dad.x - trunk));
      for (const o of b.nodes) {
        if (o.id === kid.id || o.groupKey !== kid.groupKey) continue;
        expect(Math.abs(o.y - kid.y) < 16 && Math.abs(o.x - kid.x) < 18.9).toBe(false);
      }
    }
  });

  it("a task with another parent moves together with its own children only", () => {
    const root = a.branches.find((b) => b.subtreeSize > 6 && b.project === "P0")!;
    const mover = a.byId.get(root.rootId)!.childrenIds.map((id) => a.byId.get(id)!).find((n) => n.childrenIds.length > 0)!;
    const own = new Set<string>();
    const walk = (id: string) => {
      own.add(id);
      a.byId.get(id)!.childrenIds.forEach(walk);
    };
    walk(mover.id);
    const other = a.branches.find((b) => b.project === "P0" && b.rootId !== root.rootId)!;
    const b = put(nodes.map((n) => (n.id === mover.id ? { ...n, parent_id: other.rootId } : n)));
    expect(moved(a, b).filter((n) => !own.has(n.id))).toEqual([]);
    expect(b.byId.get(mover.id)!.parentId).toBe(other.rootId);
    // it stands off its new parent, outward
    const trunk = b.countryByProject.get("P0")!.trunkX;
    const [kid, dad] = [b.byId.get(mover.id)!.x - trunk, b.byId.get(other.rootId)!.x - trunk];
    expect(Math.abs(kid)).toBeGreaterThan(Math.abs(dad));
    expect(Math.abs(kid - dad)).toBeLessThan(260);
    expect(b.byId.get(mover.id)!.x).not.toBeCloseTo(a.byId.get(mover.id)!.x, 0);
  });

  it("a long day of new tasks never lets two territories run into each other", () => {
    let cur = a;
    let list = nodes;
    const r = rng(3);
    for (let i = 0; i < 60; i++) {
      const dad = list[Math.floor(r() * list.length)];
      list = mergeRows(list, [...list, child({ id: `tb_z${i}`, project_id: dad.project_id, parent_id: dad.id, created_at: at(NOW + i * 6e5) })], nodeKey);
      cur = lay(list, edges, cur, NOW + i * 6e5);
      for (let k = 1; k < cur.countries.length; k++) {
        expect(cur.countries[k].x0).toBeGreaterThan(cur.countries[k - 1].x1);
      }
    }
    expect(cur.nodes).toHaveLength(nodes.length + 60);
  });

  it("a territory that grows into its neighbour pushes it aside, the order stays", () => {
    let cur = a;
    let list = nodes;
    let dad = a.nodes.filter((n) => n.project === a.countries[2].project).sort((m, n) => n.x - m.x)[0].id;
    for (let i = 0; i < 12; i++) {
      list = mergeRows(list, [...list, child({ id: `tb_y${i}`, project_id: a.countries[2].project, parent_id: dad, created_at: at(NOW + i * 6e5) })], nodeKey);
      dad = `tb_y${i}`;
      cur = lay(list, edges, cur, NOW + i * 6e5);
      for (let k = 1; k < cur.countries.length; k++) expect(cur.countries[k].x0).toBeGreaterThan(cur.countries[k - 1].x1);
    }
    expect(cur.countries.map((c) => c.project)).toEqual(a.countries.map((c) => c.project));
    expect(cur.countries[1].trunkX).toBe(a.countries[1].trunkX);
    expect(cur.countries[3].trunkX).toBeGreaterThan(a.countries[3].trunkX);
  });

  it("another view of the same board keeps the order of the territories", () => {
    const list = [...nodes, child({ project_id: "P7" })];
    const b = buildMaceLayout(list, edges, { direction: "up", foldGaps: false, nowMs: NOW, previous: a, sameView: false });
    expect(b.countries.map((c) => c.project)).toEqual(a.countries.map((c) => c.project));
  });

  it("a wide view leaves no gaps behind: closed again, the map is as compact as before", () => {
    const view = (previous: MaceLayout, focusFoldTimestampsMs?: number[]) =>
      buildMaceLayout(nodes, edges, { direction: "up", foldGaps: true, nowMs: NOW, previous, sameView: false, focusFoldTimestampsMs });
    const born = a.nodes.slice(0, 2).map((n) => n.createdMs);
    const open = view(a, born);
    const width = (l: MaceLayout) => l.countries[l.countries.length - 1].x1 - l.countries[0].x0;
    expect(width(open)).toBeGreaterThan(width(a) + 200);
    const closed = view(open);
    expect(closed.countries.map((c) => [c.project, c.trunkX])).toEqual(a.countries.map((c) => [c.project, c.trunkX]));
  });
});

it("folds keep the map, another board, grouping or time direction does not", () => {
  const key = (seq: number, by: string, dir: string, fold: boolean) => JSON.stringify([seq, by, dir, fold, [], null, null]);
  const k = key(1, "project", "up", true);
  expect(sameMap(k, key(1, "project", "up", false))).toBe(true);
  for (const other of [key(2, "project", "up", true), key(1, "role", "up", true), key(1, "project", "down", true)]) {
    expect(sameMap(k, other)).toBe(false);
  }
});

describe("the picture stays under the eye", () => {
  const { nodes, edges } = board();
  const a = lay(nodes, edges);

  it("equal places: the camera does not move and an unfolded branch stays unfolded", () => {
    const pick = a.branches[0].rootId;
    const shown = new Map<string, Point>([...computeFocusBloomTargets(a, [pick])!.targets].map(([id, p]) => [id, { x: p.x, y: p.y }]));
    const before = new Map([...shown].map(([id, p]) => [id, { ...p }]));
    const b = lay(nodes, edges, a);
    expect(carryOver(a, b, shown, anchorOf(a, b, pick, { x: 0, y: 0 }))).toEqual({ x: 0, y: 0 });
    expect(shown).toEqual(before);
  });

  it("a pushed territory: the camera goes with the anchor, only the others glide", () => {
    const b = lay(nodes, edges, a);
    const cut = b.countries[4].trunkX - 1;
    for (const n of b.nodes) if (n.groupKey === b.countries[4].project) n.x += 200;
    const pick = b.nodes.find((n) => n.groupKey === b.countries[4].project)!.id;
    const shown = new Map<string, Point>();
    const shift = carryOver(a, b, shown, anchorOf(a, b, pick, { x: 0, y: 0 }));
    expect(shift).toEqual({ x: 200, y: 0 });
    expect(shown.has(pick)).toBe(false);
    for (const [id, p] of shown) expect(p.x - 200).toBeCloseTo(a.byId.get(id)!.x, 6);
    expect(cut).toBeGreaterThan(0);
  });

  it("nothing picked: the task nearest to the centre is the anchor; a removed task is forgotten", () => {
    const n = a.nodes[30];
    expect(anchorOf(a, a, null, { x: n.x + 0.1, y: n.y })).toBe(n.id);
    const b = lay(nodes.filter((m) => m.id !== n.id && m.parent_id !== n.id), edges, a);
    expect(anchorOf(a, b, n.id, { x: n.x, y: n.y })).not.toBe(n.id);
    const shown = new Map<string, Point>([[n.id, { x: 1, y: 1 }]]);
    carryOver(a, b, shown, null);
    expect(shown.has(n.id)).toBe(false);
  });
});

describe("an unfolded branch on a re-read", () => {
  const { nodes, edges } = board();
  const a = lay(nodes, edges);
  const pick = a.branches[0].rootId;
  const open = computeFocusBloomTargets(a, [pick])!;
  const again = (list: TaskNode[], links = edges) => {
    const b = lay(mergeRows(nodes, list, nodeKey), mergeRows(edges, links, edgeKey), a);
    return settleBloom({ layout: a, bloom: open }, b, computeFocusBloomTargets(b, [pick])!, pick);
  };
  const xy = (t: { x: number; y: number }) => [t.x, t.y];

  it("the same facts give the same places", () => {
    expect(again(nodes).targets).toEqual(open.targets);
  });

  it("a new child, a new grandchild and a new linked task take free places, nobody else moves", () => {
    const deep = [...open.coreSet].find((id) => a.byId.get(id)!.depth === 2)!;
    const when = Date.parse(a.byId.get(pick)!.node.created_at);
    const cases: [TaskNode[], Edge[]][] = [pick, deep].map((dad) => [
      [...nodes, child({ parent_id: dad, created_at: at(when) }), child({ id: "tb_new2", parent_id: "tb_new", created_at: at(when) })],
      edges,
    ]);
    cases.push([[...nodes, child({ project_id: "P5" })], [...edges, { source_id: "tb_new", target_id: pick, predicate: "depends_on" }]]);
    for (const [list, links] of cases) {
      const b = again(list, links);
      for (const [id, t] of open.targets) {
        expect(b.targets.get(id)!.x).toBeCloseTo(t.x, 9);
        expect(b.targets.get(id)!.y).toBeCloseTo(t.y, 9);
      }
      const kid = b.targets.get("tb_new")!;
      for (const [id, t] of b.targets) {
        if (id !== "tb_new") expect(Math.abs(t.y - kid.y) < 22 && Math.abs(t.x - kid.x) < 52).toBe(false);
      }
      expect(b.bloomBounds.maxX).toBeGreaterThanOrEqual(kid.x);
    }
  });

  it("a task that left the branch is gone, the rest stay", () => {
    const leaf = [...open.coreSet].find((id) => id !== pick && a.byId.get(id)!.childrenIds.length === 0)!;
    const b = again(nodes.map((n) => (n.id === leaf ? { ...n, parent_id: null } : n)), edges.filter((e) => e.source_id !== leaf && e.target_id !== leaf));
    expect(b.targets.has(leaf)).toBe(false);
    for (const [id, t] of b.targets) if (open.coreSet.has(id)) expect(xy(t)).toEqual(xy(open.targets.get(id)!));
  });
});

describe("answers of the board in time", () => {
  const later = () => {
    let done!: () => void;
    const gate = new Promise<void>((r) => (done = r));
    return { gate, done };
  };

  it("a second re-read does not start while the first is under way, and starts after it, also after an error", async () => {
    const reads = new BoardReads();
    const seen: string[] = [];
    const slow = later();
    const first = reads.reread(async () => {
      await slow.gate;
      seen.push("first");
    });
    await reads.reread(async () => void seen.push("overlap"));
    slow.done();
    await first;
    await reads.reread(() => Promise.reject(new Error("busy file"))).catch(() => seen.push("error"));
    await reads.reread(async () => void seen.push("next"));
    expect(seen).toEqual(["first", "error", "next"]);
  });

  it("the answer of a re-read is void once another board was opened, the last opened board wins", async () => {
    const reads = new BoardReads();
    const a1 = reads.open();
    const slow = later();
    let shown = "a";
    const reread = reads.reread(async (ticket) => {
      await slow.gate;
      if (reads.isCurrent(ticket)) shown = "a, read again";
    });
    const b1 = reads.open();
    if (reads.isCurrent(b1)) shown = "b";
    slow.done();
    await reread;
    expect(shown).toBe("b");
    expect(reads.isCurrent(a1)).toBe(false);
  });
});
