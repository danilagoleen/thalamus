import { describe, expect, it } from "vitest";
import {
  buildMaceLayout,
  collectBranchIds,
  collectBranchTimestamps,
  collectLineageTimestamps,
  computeEdgeLineage,
  computeFocusBloomTargets,
  computeLineage,
  extractScopeTag,
  getNodeAncestry,
  getNodeSiblings,
  tierOf,
} from "./maceLayout";
import { buildTimeScale, DAY_MS, parseTaskTime } from "./time";
import type { Edge, SemanticPair, TaskNode } from "../types";

const makeNode = (over: Partial<TaskNode> & { id: string }): TaskNode => ({
  title: over.id,
  status: "done_main",
  priority: 2,
  project_id: "HARNESS",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  completed_at: "",
  parent_id: null,
  ...over,
});

describe("parseTaskTime (real DB anomalies)", () => {
  it("parses ISO-8601, float Unix epoch, and tb_<epoch> fallback", () => {
    const iso = parseTaskTime("2026-12-09T08:09:00+00:00");
    expect(iso).toBe(Date.parse("2026-12-09T08:09:00Z"));

    const floatEpoch = parseTaskTime("1785889740.3505468");
    expect(floatEpoch).toBeCloseTo(1785889740.3505468 * 1000, 0);

    const fromId = parseTaskTime("", "tb_1791654032_27281_1");
    expect(fromId).toBe(1791654032 * 1000);

    expect(parseTaskTime("", "not-a-tb-id")).toBeNull();
  });
});

describe("buildTimeScale (gap-folding + Up/Down inversion)", () => {
  const t0 = Date.parse("2026-11-01T00:00:00Z");
  const t1 = t0 + 1 * DAY_MS;
  const t2 = t0 + 12 * DAY_MS; // 11-day quiet gap
  const t3 = t0 + 13 * DAY_MS;

  it("folds quiet gaps while keeping timeToY / yToTime strictly monotonic & invertible (up)", () => {
    const scale = buildTimeScale([t0, t1, t2, t3], {
      foldGaps: true,
      direction: "up",
      basePxPerDay: 40,
    });
    expect(scale.folds.length).toBe(1);
    // Direction "up": newer timestamps have SMALLER Y (higher on screen)
    expect(scale.timeToY(t3)).toBeLessThan(scale.timeToY(t2));
    expect(scale.timeToY(t2)).toBeLessThan(scale.timeToY(t1));
    expect(scale.timeToY(t1)).toBeLessThan(scale.timeToY(t0));

    // Roundtrip accuracy
    for (const t of [t0, t1, t2, t3]) {
      expect(scale.yToTime(scale.timeToY(t))).toBeCloseTo(t, -2);
    }
  });

  it("flips direction cleanly to 'down' (oldest at top, newest at bottom)", () => {
    const scale = buildTimeScale([t0, t1, t2, t3], {
      foldGaps: false,
      direction: "down",
      basePxPerDay: 40,
    });
    expect(scale.folds.length).toBe(0);
    expect(scale.timeToY(t0)).toBeLessThan(scale.timeToY(t1));
    expect(scale.timeToY(t1)).toBeLessThan(scale.timeToY(t2));
    expect(scale.timeToY(t2)).toBeLessThan(scale.timeToY(t3));
  });
});

describe("buildMaceLayout (Hybrid Sugiyama-X + Y=Time + Lineage)", () => {
  it("fans siblings horizontally around parent X while locking Y strictly to created_at", () => {
    const nodes: TaskNode[] = [
      makeNode({ id: "root", created_at: "2026-12-01T00:00:00Z" }),
      makeNode({ id: "c1", parent_id: "root", created_at: "2026-12-02T00:00:00Z" }),
      makeNode({ id: "c2", parent_id: "root", created_at: "2026-12-03T00:00:00Z" }),
      makeNode({ id: "c3", parent_id: "root", created_at: "2026-12-04T00:00:00Z" }),
      makeNode({ id: "other", project_id: "CUT", created_at: "2026-12-02T12:00:00Z" }),
    ];
    const edges: Edge[] = [{ source_id: "c2", target_id: "other", predicate: "depends_on" }];

    const layout = buildMaceLayout(nodes, edges, { direction: "up", foldGaps: false });
    const root = layout.byId.get("root")!;
    const c1 = layout.byId.get("c1")!;
    const c2 = layout.byId.get("c2")!;
    const c3 = layout.byId.get("c3")!;

    // Siblings fan horizontally on distinct X coordinates
    expect(new Set([c1.x, c2.x, c3.x]).size).toBe(3);
    expect(root.subtreeSize).toBe(4);
    expect(root.isHub).toBe(true);

    // Y strictly honours time (up: newer = smaller Y)
    expect(c3.y).toBeLessThan(c2.y);
    expect(c2.y).toBeLessThan(c1.y);
    expect(c1.y).toBeLessThan(root.y);

    // Separate Country territories without colliding X ranges
    expect(layout.countries.length).toBe(2);
    const [a, b] = layout.countries;
    expect(a.x1).toBeLessThan(b.x0);

    // Lineage X-ray captures ancestors, descendants, and cross-project edges
    const lin = computeLineage(layout, "c2");
    expect(lin.ancestors.has("root")).toBe(true);
    expect(lin.edgeNeighbors.has("other")).toBe(true);
    expect(lin.relatedEdges.length).toBe(1);
  });

  it("classifies Google Maps semantic zoom tiers cleanly", () => {
    expect(tierOf(0.25)).toBe("countries");
    expect(tierOf(0.75)).toBe("cities");
    expect(tierOf(1.6)).toBe("streets");
  });

  it("anchors each project origin root at its own earliest task (or Recon 0), never a shared bottom", () => {
    const nodes: TaskNode[] = [
      makeNode({ id: "old_a", project_id: "ALPHA", created_at: "2026-10-01T00:00:00Z" }),
      makeNode({ id: "mid_a", project_id: "ALPHA", created_at: "2026-11-10T00:00:00Z" }),
      makeNode({ id: "new_b", project_id: "BETA", created_at: "2026-12-01T00:00:00Z" }),
      makeNode({ id: "r0_c", project_id: "GAMMA", title: "Recon 0: Gamma foundation", created_at: "2026-11-15T00:00:00Z" }),
      makeNode({ id: "pre_c", project_id: "GAMMA", title: "Earlier note", created_at: "2026-11-10T00:00:00Z" }),
    ];
    const layout = buildMaceLayout(nodes, [], { direction: "up", foldGaps: false });
    const regA = layout.countryByProject.get("ALPHA")!;
    const regB = layout.countryByProject.get("BETA")!;
    const regC = layout.countryByProject.get("GAMMA")!;

    expect(regA.originTaskId).toBe("old_a");
    expect(regB.originTaskId).toBe("new_b");
    expect(regC.originTaskId).toBe("r0_c"); // Recon 0 wins as explicit project root
    // Distinct real origin Y positions (BETA started much later than ALPHA -> smaller Y in "up" mode)
    expect(regB.originY).toBeLessThan(regA.originY);
  });

  it("scales node hub ringRadius strictly by direct children count (and 0 for leaves)", () => {
    const nodes: TaskNode[] = [
      makeNode({ id: "leaf", created_at: "2026-12-01T00:00:00Z" }),
      makeNode({ id: "small_hub", created_at: "2026-12-01T00:00:00Z" }),
      makeNode({ id: "s1", parent_id: "small_hub", created_at: "2026-12-02T00:00:00Z" }),
      makeNode({ id: "big_hub", created_at: "2026-12-01T00:00:00Z" }),
      makeNode({ id: "b1", parent_id: "big_hub", created_at: "2026-12-02T00:00:00Z" }),
      makeNode({ id: "b2", parent_id: "big_hub", created_at: "2026-12-02T01:00:00Z" }),
      makeNode({ id: "b3", parent_id: "big_hub", created_at: "2026-12-02T02:00:00Z" }),
      makeNode({ id: "b4", parent_id: "big_hub", created_at: "2026-12-02T03:00:00Z" }),
      makeNode({ id: "b5", parent_id: "big_hub", created_at: "2026-12-02T04:00:00Z" }),
    ];
    const layout = buildMaceLayout(nodes, [], { direction: "up", foldGaps: false });
    const leaf = layout.byId.get("leaf")!;
    const small = layout.byId.get("small_hub")!;
    const big = layout.byId.get("big_hub")!;

    expect(leaf.directChildrenCount).toBe(0);
    expect(leaf.ringRadius).toBe(0);
    expect(small.directChildrenCount).toBe(1);
    expect(big.directChildrenCount).toBe(5);
    expect(big.ringRadius).toBeGreaterThan(small.ringRadius);
  });

  it("pulls strongly edge-linked projects adjacent along X and brings linked standalones closer", () => {
    const nodes: TaskNode[] = [
      makeNode({ id: "p1_a", project_id: "P1", created_at: "2026-12-01T00:00:00Z" }),
      makeNode({ id: "p1_b", project_id: "P1", created_at: "2026-12-02T00:00:00Z" }),
      makeNode({ id: "p1_c", project_id: "P1", created_at: "2026-12-03T00:00:00Z" }),
      makeNode({ id: "p2_a", project_id: "P2", created_at: "2026-12-01T00:00:00Z" }),
      makeNode({ id: "p3_a", project_id: "P3", created_at: "2026-12-01T00:00:00Z" }),
      makeNode({ id: "p4_a", project_id: "P4", created_at: "2026-12-01T00:00:00Z" }),
    ];
    // Strong affinity between P1 and P4 via multiple depends_on edges
    const edges: Edge[] = [
      { source_id: "p1_a", target_id: "p4_a", predicate: "depends_on" },
      { source_id: "p1_b", target_id: "p4_a", predicate: "depends_on" },
      { source_id: "p1_c", target_id: "p4_a", predicate: "next_after" },
    ];
    const layout = buildMaceLayout(nodes, edges, { direction: "up", foldGaps: false });
    const order = layout.countries.map((c) => c.project);
    const idx1 = order.indexOf("P1");
    const idx4 = order.indexOf("P4");
    expect(Math.abs(idx1 - idx4)).toBe(1);
  });

  it("Focus Gap-Fold collapses irrelevant gaps around a focused lineage while preserving Y order", () => {
    const nodes: TaskNode[] = [
      makeNode({ id: "anc", created_at: "2026-10-01T00:00:00Z" }),
      // Dense unrelated background tasks across 25 days that normally prevent global gap folding
      ...Array.from({ length: 25 }, (_, i) =>
        makeNode({
          id: `bg_${i}`,
          created_at: new Date(Date.parse("2026-10-02T00:00:00Z") + i * DAY_MS).toISOString(),
        }),
      ),
      makeNode({ id: "child", parent_id: "anc", created_at: "2026-10-28T00:00:00Z" }),
    ];
    const normal = buildMaceLayout(nodes, [], { direction: "up", foldGaps: true });
    const focusTs = collectLineageTimestamps(nodes, [], ["child"]);
    const focused = buildMaceLayout(nodes, [], {
      direction: "up",
      foldGaps: true,
      focusFoldTimestampsMs: focusTs,
    });

    const normalSpanY = Math.abs(normal.byId.get("anc")!.y - normal.byId.get("child")!.y);
    const focusedSpanY = Math.abs(focused.byId.get("anc")!.y - focused.byId.get("child")!.y);
    expect(focused.timeScale.focusMode).toBe(true);
    expect(focusedSpanY).toBeLessThan(normalSpanY * 0.35);
    expect(focused.byId.get("child")!.y).toBeLessThan(focused.byId.get("anc")!.y);
  });

  it("computeEdgeLineage combines both endpoints and marks the selected edge", () => {
    const nodes: TaskNode[] = [
      makeNode({ id: "r1", created_at: "2026-12-01T00:00:00Z" }),
      makeNode({ id: "a", parent_id: "r1", created_at: "2026-12-02T00:00:00Z" }),
      makeNode({ id: "b", project_id: "CUT", created_at: "2026-12-03T00:00:00Z" }),
    ];
    const edge: Edge = { source_id: "a", target_id: "b", predicate: "depends_on", note: "needs b" };
    const layout = buildMaceLayout(nodes, [edge], { direction: "up", foldGaps: false });
    const lin = computeEdgeLineage(layout, { kind: "edge", edge });
    expect(lin.allHighlighted.has("r1")).toBe(true);
    expect(lin.allHighlighted.has("a")).toBe(true);
    expect(lin.allHighlighted.has("b")).toBe(true);
    expect(lin.selectedEdge?.kind).toBe("edge");
  });

  it("extends Y=time into Future Horizon past NOW for Time Capsules", () => {
    const nowMs = Date.parse("2026-12-11T12:00:00Z");
    const revealIso = "2026-12-18T00:00:00Z";
    const nodes: TaskNode[] = [
      makeNode({ id: "past", created_at: "2026-12-01T00:00:00Z" }),
      makeNode({
        id: "cap",
        created_at: "2026-12-05T00:00:00Z",
        capsule: { reveal_at: revealIso, promise: "Verify invariants", owner: "Devin", verdict: null },
      }),
    ];
    const layout = buildMaceLayout(nodes, [], { direction: "up", foldGaps: false, nowMs });
    const cap = layout.byId.get("cap")!;
    expect(layout.timeScale.hasFuture).toBe(true);
    expect(layout.futureCapsuleCount).toBe(1);
    expect(cap.capsuleIsFuture).toBe(true);
    expect(cap.capsuleRevealY).not.toBeNull();
    // In "up" mode, future reveal_at sits ABOVE NOW (smaller Y than nowY)
    expect(cap.capsuleRevealY!).toBeLessThan(layout.timeScale.nowY);
    expect(layout.timeScale.nowY).toBeLessThan(cap.y);
  });

  it("regroups territories dynamically by Role and isolates pinned lineages in Pins mode", () => {
    const nodes: TaskNode[] = [
      makeNode({ id: "r1", project_id: "P1", assigned_to: "Phi", status: "claimed", created_at: "2026-12-01T00:00:00Z" }),
      makeNode({ id: "c1", parent_id: "r1", project_id: "P1", assigned_to: "Phi", has_pin: true, created_at: "2026-12-02T00:00:00Z" }),
      makeNode({ id: "r2", project_id: "P2", assigned_to: "Zeta", created_at: "2026-12-03T00:00:00Z" }),
      makeNode({ id: "noise", project_id: "P2", assigned_to: "Devin", created_at: "2026-12-04T00:00:00Z" }),
    ];

    const byRole = buildMaceLayout(nodes, [], { direction: "up", foldGaps: false, groupBy: "role" });
    expect(byRole.countries.map((c) => c.project).sort()).toEqual(["Devin", "Phi", "Zeta"]);
    expect(byRole.activeAgents.map((a) => a.id)).toEqual(["r1"]);

    const byPins = buildMaceLayout(nodes, [], { direction: "up", foldGaps: false, groupBy: "pins" });
    // Only pinned task c1 and its ancestor r1 survive in Pins mode
    expect(byPins.nodes.map((n) => n.id).sort()).toEqual(["c1", "r1"]);
    expect(byPins.countries.map((c) => c.project)).toEqual(["Phi"]);
  });

  it("extracts BranchSummary canopies, scope tags, domains, phases, and tree stepping helpers", () => {
    const nodes: TaskNode[] = [
      makeNode({
        id: "b_root",
        title: "[INDEX] Multicam timeline sync",
        domain: "media",
        phase_type: "build",
        status: "done_main",
        created_at: "2026-11-01T00:00:00Z",
      }),
      makeNode({
        id: "b_c1",
        parent_id: "b_root",
        title: "[INDEX] Audio alignment",
        domain: "media",
        phase_type: "build",
        status: "done_main",
        created_at: "2026-11-02T00:00:00Z",
      }),
      makeNode({
        id: "b_c2",
        parent_id: "b_root",
        title: "[INDEX] Frame drift fix",
        domain: "media",
        phase_type: "fix",
        status: "claimed",
        assigned_to: "Phi",
        created_at: "2026-11-03T00:00:00Z",
      }),
      makeNode({
        id: "b_gc1",
        parent_id: "b_c2",
        title: "Verify 24fps drift",
        domain: "media",
        phase_type: "test",
        status: "pending",
        created_at: "2026-11-04T00:00:00Z",
      }),
      makeNode({
        id: "single",
        title: "Isolated note",
        domain: "harness",
        phase_type: "research",
        created_at: "2026-11-05T00:00:00Z",
      }),
      makeNode({
        id: "peer",
        project_id: "CUT",
        title: "Peer edge target",
        domain: "architect",
        phase_type: "build",
        created_at: "2026-11-06T00:00:00Z",
      }),
    ];
    const edges: Edge[] = [{ source_id: "b_c2", target_id: "peer", predicate: "depends_on" }];

    expect(extractScopeTag("[INDEX] Multicam timeline sync")).toEqual({
      tag: "INDEX",
      clean: "Multicam timeline sync",
    });

    const layout = buildMaceLayout(nodes, edges, { direction: "up", foldGaps: false });
    expect(layout.branches.length).toBe(1);
    const br = layout.branches[0];
    expect(br.rootId).toBe("b_root");
    expect(br.scopeTag).toBe("INDEX");
    expect(br.cleanTitle).toBe("Multicam timeline sync");
    expect(br.dominantDomain).toBe("media");
    expect(br.subtreeSize).toBe(4);
    expect(br.doneCount).toBe(2);
    expect(br.activeCount).toBe(1);
    expect(layout.isolatedSingleCount).toBe(1);
    expect(layout.domains[0]).toEqual({ name: "media", count: 4 });

    // Ancestry breadcrumb: root -> b_c2 -> b_gc1
    const anc = getNodeAncestry(layout, "b_gc1");
    expect(anc.map((n) => n.id)).toEqual(["b_root", "b_c2", "b_gc1"]);

    // Siblings ordered by world X
    const sibs = getNodeSiblings(layout, "b_c1");
    expect(sibs.siblings.map((n) => n.id).sort()).toEqual(["b_c1", "b_c2"]);
    expect(sibs.index).toBeGreaterThanOrEqual(0);

    // Isolate Branch collects tree + 1-hop edge neighbor ("peer"), excluding unrelated "single"
    const isolated = collectBranchIds(layout, "b_root", true);
    expect(isolated.has("b_root")).toBe(true);
    expect(isolated.has("b_gc1")).toBe(true);
    expect(isolated.has("peer")).toBe(true);
    expect(isolated.has("single")).toBe(false);

    const bTs = collectBranchTimestamps(nodes, edges, "b_root");
    expect(bTs.length).toBe(4); // core 4 tree nodes (keeps Focus Fold tight without distant edge seams)
  });

  it("clusters semantically related epics adjacent along X via Gemma pairs and offline title fallback", () => {
    // 4 epics interleaved chronologically: INDEX #1, OTHER #1, INDEX #2, OTHER #2
    const nodes: TaskNode[] = [
      makeNode({ id: "idx1", title: "[INDEX] Camera motion phases", created_at: "2026-11-01T00:00:00Z" }),
      makeNode({ id: "idx1_c", parent_id: "idx1", title: "Phase parser", created_at: "2026-11-01T02:00:00Z" }),
      makeNode({ id: "oth1", title: "[BILLING] Invoice PDF export", created_at: "2026-11-02T00:00:00Z" }),
      makeNode({ id: "oth1_c", parent_id: "oth1", title: "Tax totals", created_at: "2026-11-02T02:00:00Z" }),
      makeNode({ id: "idx2", title: "[INDEX] Camera moves phrases", created_at: "2026-11-03T00:00:00Z" }),
      makeNode({ id: "idx2_c", parent_id: "idx2", title: "Motion cuts", created_at: "2026-11-03T02:00:00Z" }),
      makeNode({ id: "oth2", title: "[AUTH] OAuth token refresh", created_at: "2026-11-04T00:00:00Z" }),
      makeNode({ id: "oth2_c", parent_id: "oth2", title: "Refresh key", created_at: "2026-11-04T02:00:00Z" }),
    ];

    // 1. With explicit Gemma semantic pairs
    const gemmaPairs: SemanticPair[] = [{ a: "idx1", b: "idx2", sim: 0.68 }];
    const withGemma = buildMaceLayout(nodes, [], {
      direction: "up",
      foldGaps: false,
      semanticPairs: gemmaPairs,
    });
    expect(withGemma.semanticSource).toBe("gemma");
    const orderGemma = withGemma.countries[0].epicIds;
    expect(Math.abs(orderGemma.indexOf("idx1") - orderGemma.indexOf("idx2"))).toBe(1);

    // 2. Offline title-token fallback (no Gemma file) still clusters [INDEX] epics adjacent
    const fallback = buildMaceLayout(nodes, [], {
      direction: "up",
      foldGaps: false,
    });
    expect(fallback.semanticSource).toBe("title-fallback");
    const orderFallback = fallback.countries[0].epicIds;
    expect(Math.abs(orderFallback.indexOf("idx1") - orderFallback.indexOf("idx2"))).toBe(1);
  });

  it("computeFocusBloomTargets widens focused tree horizontally and pulls distant edge relatives while preserving Y=time", () => {
    const nodes: TaskNode[] = [
      makeNode({ id: "r", project_id: "P1", created_at: "2026-11-01T00:00:00Z" }),
      makeNode({ id: "c1", parent_id: "r", project_id: "P1", created_at: "2026-11-02T00:00:00Z" }),
      makeNode({ id: "c2", parent_id: "r", project_id: "P1", created_at: "2026-11-02T01:00:00Z" }),
      makeNode({ id: "c3", parent_id: "r", project_id: "P1", created_at: "2026-11-02T02:00:00Z" }),
      // Distant cross-project relative far along X
      ...Array.from({ length: 12 }, (_, i) =>
        makeNode({ id: `pad_${i}`, project_id: "MIDDLE", created_at: "2026-11-03T00:00:00Z" }),
      ),
      makeNode({ id: "far_rel", project_id: "FAR", created_at: "2026-11-02T12:00:00Z" }),
    ];
    const edges: Edge[] = [{ source_id: "c2", target_id: "far_rel", predicate: "depends_on" }];
    const layout = buildMaceLayout(nodes, edges, { direction: "up", foldGaps: false });

    const origSpan = Math.abs(layout.byId.get("c3")!.x - layout.byId.get("c1")!.x);
    const origDist = Math.abs(layout.byId.get("far_rel")!.x - layout.byId.get("r")!.x);

    const bloom = computeFocusBloomTargets(layout, ["c2"]);
    expect(bloom).not.toBeNull();
    const bC1 = bloom!.targets.get("c1")!;
    const bC3 = bloom!.targets.get("c3")!;
    const bRel = bloom!.targets.get("far_rel")!;
    const bR = bloom!.targets.get("r")!;

    // Tree bloomed wider along X while keeping the exact clicked node anchored at its true map X!
    expect(Math.abs(bC3.x - bC1.x)).toBeGreaterThan(origSpan);
    expect(bloom!.targets.get("c2")!.x).toBeCloseTo(layout.byId.get("c2")!.x, 4);
    // Distant relative pulled significantly closer to the focused tree's flank
    expect(Math.abs(bRel.x - bR.x)).toBeLessThan(origDist);
    expect(bRel.pulled).toBe(true);
    // Y = time strictly preserved for every node
    for (const [id, pos] of bloom!.targets.entries()) {
      expect(pos.y).toBe(layout.byId.get(id)!.y);
    }
  });

  it("Option A X-axis: distance from central Project Trunk strictly increases with hierarchy depth (1->2->3->GOAL, zero vertical sticks)", () => {
    const nodes: TaskNode[] = [
      makeNode({ id: "e1", title: "[INDEX] Recon base", created_at: "2026-11-01T00:00:00Z" }),
      makeNode({ id: "e2", parent_id: "e1", title: "[INDEX] Architecture", created_at: "2026-11-02T00:00:00Z" }),
      makeNode({ id: "e3", parent_id: "e2", title: "[INDEX] Implementation", created_at: "2026-11-03T00:00:00Z" }),
      makeNode({ id: "e4", parent_id: "e3", title: "[INDEX] QA Verification", created_at: "2026-11-04T00:00:00Z" }),
      makeNode({ id: "other_r", title: "[EP-01] Other topic root", created_at: "2026-11-01T06:00:00Z" }),
      makeNode({ id: "other_c", parent_id: "other_r", title: "[EP-01] Child", created_at: "2026-11-02T06:00:00Z" }),
    ];
    const layout = buildMaceLayout(nodes, [], { direction: "up", foldGaps: false });
    const reg = layout.countries[0];
    const trunkX = reg.trunkX;
    const dist = (id: string) => Math.abs(layout.byId.get(id)!.x - trunkX);

    // Every step deeper grows strictly outward away from the Project Trunk!
    expect(dist("e2")).toBeGreaterThan(dist("e1") + 20);
    expect(dist("e3")).toBeGreaterThan(dist("e2") + 20);
    expect(dist("e4")).toBeGreaterThan(dist("e3") + 20);

    // Whole chain stays cleanly on its own hemisphere (side = -1 or +1)
    const s = layout.byId.get("e1")!.side;
    expect(s === -1 || s === 1).toBe(true);
    expect(layout.byId.get("e2")!.side).toBe(s);
    expect(layout.byId.get("e3")!.side).toBe(s);
    expect(layout.byId.get("e4")!.side).toBe(s);

    // Balanced tree: second unrelated topic bough balances onto the opposite hemisphere
    expect(layout.byId.get("other_r")!.side).toBe(-s);
  });

  it("v0.10 per-gap direct unfold expands ONLY the selected gap while preserving chronology", () => {
    const nodes: TaskNode[] = [
      makeNode({ id: "t1", title: "Sprint 1", created_at: "2026-10-01T00:00:00Z" }),
      makeNode({ id: "t2", title: "Sprint 2", created_at: "2026-10-12T00:00:00Z" }), // 11d gap
      makeNode({ id: "t3", title: "Sprint 3", created_at: "2026-10-25T00:00:00Z" }), // 13d gap
    ];
    const allFolded = buildMaceLayout(nodes, [], { direction: "up", foldGaps: true });
    expect(allFolded.timeScale.gaps.length).toBe(2);
    expect(allFolded.timeScale.folds.length).toBe(2);

    const firstGap = allFolded.timeScale.gaps[0];
    const secondGap = allFolded.timeScale.gaps[1];
    const span1Folded = Math.abs(firstGap.yEnd - firstGap.yStart);
    const span2Folded = Math.abs(secondGap.yEnd - secondGap.yStart);

    // Unfold ONLY the first gap
    const oneExpanded = buildMaceLayout(nodes, [], {
      direction: "up",
      foldGaps: true,
      unfoldedGapKeys: new Set([firstGap.key]),
    });
    expect(oneExpanded.timeScale.gaps.length).toBe(2);
    expect(oneExpanded.timeScale.folds.length).toBe(1);
    expect(oneExpanded.timeScale.gaps[0].expanded).toBe(true);
    expect(oneExpanded.timeScale.gaps[1].expanded).toBe(false);

    const span1Exp = Math.abs(oneExpanded.timeScale.gaps[0].yEnd - oneExpanded.timeScale.gaps[0].yStart);
    const span2Exp = Math.abs(oneExpanded.timeScale.gaps[1].yEnd - oneExpanded.timeScale.gaps[1].yStart);
    expect(span1Exp).toBeGreaterThan(span1Folded * 8);
    expect(span2Exp).toBeCloseTo(span2Folded, 4);

    // Strict chronological Y ordering preserved (t3 newest at top < t2 < t1 oldest at bottom)
    expect(oneExpanded.byId.get("t3")!.y).toBeLessThan(oneExpanded.byId.get("t2")!.y);
    expect(oneExpanded.byId.get("t2")!.y).toBeLessThan(oneExpanded.byId.get("t1")!.y);
  });

  it("computeFocusBloomTargets decompresses dense same-day bursts strictly monotonically in both directions", () => {
    const nodes: TaskNode[] = [
      makeNode({ id: "root", created_at: "2026-12-14T00:12:58Z" }),
      makeNode({ id: "d16_a", parent_id: "root", created_at: "2026-12-16T11:44:45Z" }),
      makeNode({ id: "d16_b", parent_id: "root", created_at: "2026-12-16T11:46:02Z" }),
    ];
    for (let i = 0; i < 12; i++) {
      const pid = `d25_p${i}`;
      const minP = String(i * 10).padStart(2, "0");
      const minC = String(i * 10 + 4).padStart(2, "0");
      const hour = 11 + Math.floor((i * 10) / 60);
      const hourC = 11 + Math.floor((i * 10 + 4) / 60);
      const mP = String((i * 10) % 60).padStart(2, "0");
      const mC = String((i * 10 + 4) % 60).padStart(2, "0");
      void minP;
      void minC;
      nodes.push(makeNode({ id: pid, parent_id: "root", created_at: `2026-12-25T${String(hour).padStart(2, "0")}:${mP}:00Z` }));
      nodes.push(makeNode({ id: `d25_c${i}`, parent_id: pid, created_at: `2026-12-25T${String(hourC).padStart(2, "0")}:${mC}:00Z` }));
    }
    nodes.push(makeNode({ id: "d26_late", parent_id: "d16_a", created_at: "2026-12-26T10:04:39Z" }));

    for (const direction of ["up", "down"] as const) {
      const layout = buildMaceLayout(nodes, [], { direction, foldGaps: true });
      const bloom = computeFocusBloomTargets(layout, ["root"])!;
      expect(bloom.yDecompressed).toBe(true);
      expect(bloom.localTimeTicks?.length).toBeGreaterThanOrEqual(4);
      // Clicked root remains pinned to its exact map Y
      expect(bloom.targets.get("root")!.y).toBeCloseTo(layout.byId.get("root")!.y, 6);
      // Every strictly later timestamp stands strictly further in the time direction by >= 5.5px
      const ordered = [...bloom.coreSet]
        .map((id) => ({ id, ms: layout.byId.get(id)!.createdMs, y: bloom.targets.get(id)!.y }))
        .sort((a, b) => a.ms - b.ms);
      for (let i = 1; i < ordered.length; i++) {
        if (ordered[i].ms <= ordered[i - 1].ms) continue;
        const delta = direction === "up" ? ordered[i - 1].y - ordered[i].y : ordered[i].y - ordered[i - 1].y;
        expect(delta).toBeGreaterThanOrEqual(5.5);
      }
    }
  });
});

it("groups Omega Producer projects for display without changing routing or role keys", () => {
  const keys = ["DOC", "OMEGA-PRODUCER", "press", "press_builder", "press_other"];
  const nodes = keys.map((project_id, i) =>
    makeNode({ id: String(i), project_id, assigned_to: i === 2 ? "Scout" : "Omega" }),
  );
  const opts = { direction: "up", foldGaps: false } as const;
  const layout = buildMaceLayout(nodes, [], opts);
  expect(layout.countries.map(c => c.project).sort()).toEqual(["Omega Producer", "press_other"]);
  expect(layout.countryByProject.get("Omega Producer")?.count).toBe(4);
  for (const ln of layout.nodes) {
    expect(ln.node.project_id).toBe(keys[Number(ln.id)]);
    expect(ln.project).toBe(ln.node.project_id);
  }
  const roles = buildMaceLayout(nodes, [], { ...opts, groupBy: "role" });
  expect(roles.countries.map(c => c.project).sort()).toEqual(["Omega", "Scout"]);
});
