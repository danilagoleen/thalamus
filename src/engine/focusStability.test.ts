import { describe, expect, it } from "vitest";
import type { Edge, TaskNode } from "../types";
import { buildCanopyPlan } from "./canopyUnfold";
import { computeFocusOrderTargets, type FocusOrderResult } from "./focusOrder";
import {
  anchorFocusBloomToCanopy,
  computeCanopyBloomShiftX,
  sameFocusComposition,
  stabilizeFocusBloom,
} from "./focusStability";
import { buildMaceLayout, computeFocusBloomTargets } from "./maceLayout";

function makeNode(
  id: string,
  createdAt: string,
  opts: Partial<TaskNode> = {},
): TaskNode {
  return {
    id,
    title: opts.title ?? id,
    status: opts.status ?? "pending",
    priority: opts.priority ?? 2,
    project_id: opts.project_id ?? "HARNESS",
    parent_id: opts.parent_id ?? null,
    assigned_to: opts.assigned_to ?? null,
    created_by: opts.created_by ?? null,
    created_at: createdAt,
    updated_at: opts.updated_at ?? createdAt,
    started_at: opts.started_at ?? null,
    completed_at: opts.completed_at ?? "",
    domain: opts.domain ?? "core",
    phase_type: opts.phase_type ?? "build",
    has_pin: opts.has_pin ?? false,
    preview: opts.preview ?? "",
  };
}

function makeEdge(source: string, target: string, predicate = "depends_on"): Edge {
  return { source_id: source, target_id: target, predicate };
}

describe("focusStability — zero-jitter same-branch child selection", () => {
  const nodes: TaskNode[] = [
    // Branch A: root + 3 children + 1 grandchild
    makeNode("a_root", "2026-12-20T10:00:00Z"),
    makeNode("a_c1", "2026-12-21T10:00:00Z", { parent_id: "a_root" }),
    makeNode("a_c2", "2026-12-22T10:00:00Z", { parent_id: "a_root" }),
    makeNode("a_c3", "2026-12-23T10:00:00Z", { parent_id: "a_root" }),
    makeNode("a_gc1", "2026-12-24T10:00:00Z", { parent_id: "a_c1" }),
    // Branch B: separate tree in same project
    makeNode("b_root", "2026-12-20T12:00:00Z"),
    makeNode("b_c1", "2026-12-22T12:00:00Z", { parent_id: "b_root" }),
    // Standalone node linked by a non-order `related_to` edge ONLY to a_c3
    makeNode("ext_side", "2026-12-23T14:00:00Z", { project_id: "CUT" }),
  ];

  const edges: Edge[] = [
    makeEdge("a_c2", "a_c1", "depends_on"),
    makeEdge("a_c3", "ext_side", "related_to"),
  ];

  const layout = buildMaceLayout(nodes, edges, { direction: "up", foldGaps: true });

  it("Temporal: clicking child or sibling inside the same focused branch preserves exact coordinates", () => {
    const prev = computeFocusBloomTargets(layout, ["a_root"])!;
    const freshChild = computeFocusBloomTargets(layout, ["a_c1"])!;
    const freshGrandchild = computeFocusBloomTargets(layout, ["a_gc1"])!;

    // Raw fresh blooms translate to re-anchor the clicked node; stabilizer must keep prev bit-for-bit.
    expect(sameFocusComposition(prev, freshChild, false)).toBe(true);
    const res1 = stabilizeFocusBloom(prev, freshChild, false);
    expect(res1.unchanged).toBe(true);
    expect(res1.bloom).toBe(prev);

    const res2 = stabilizeFocusBloom(res1.bloom, freshGrandchild, false);
    expect(res2.unchanged).toBe(true);
    expect(res2.bloom).toBe(prev);
  });

  it("Temporal: clicking a node in a different branch triggers fresh bloom & re-frame", () => {
    const prev = computeFocusBloomTargets(layout, ["a_root"])!;
    const freshOther = computeFocusBloomTargets(layout, ["b_root"])!;

    expect(sameFocusComposition(prev, freshOther, false)).toBe(false);
    const res = stabilizeFocusBloom(prev, freshOther, false);
    expect(res.unchanged).toBe(false);
    expect(res.bloom).toBe(freshOther);
  });

  it("Order: clicking child/sibling without changing external side-node membership keeps exact positions", () => {
    const prev = computeFocusOrderTargets(layout, ["a_root"])!;
    const freshC1 = computeFocusOrderTargets(layout, ["a_c1"])!;
    const freshC2 = computeFocusOrderTargets(layout, ["a_c2"])!;

    // Neither a_root, a_c1, nor a_c2 has external `related_to` side nodes.
    expect(sameFocusComposition(prev, freshC1, true)).toBe(true);
    const res1 = stabilizeFocusBloom(prev, freshC1, true);
    expect(res1.unchanged).toBe(true);
    expect(res1.bloom!.targets).toBe(prev.targets);
    expect(res1.bloom!.bloomBounds).toBe(prev.bloomBounds);

    const res2 = stabilizeFocusBloom(res1.bloom, freshC2, true);
    expect(res2.unchanged).toBe(true);
    expect(res2.bloom!.targets).toBe(prev.targets);
  });

  it("Order: clicking a child that pulls a NEW external side relation triggers fresh re-layout & re-frame", () => {
    const prev = computeFocusOrderTargets(layout, ["a_root"])!;
    const freshWithSide = computeFocusOrderTargets(layout, ["a_c3"])!;

    expect(prev.sides.has("ext_side")).toBe(false);
    expect(freshWithSide.sides.has("ext_side")).toBe(true);
    expect(sameFocusComposition(prev, freshWithSide, true)).toBe(false);

    const res = stabilizeFocusBloom(prev, freshWithSide, true);
    expect(res.unchanged).toBe(false);
    expect(res.bloom).toBe(freshWithSide);
  });

  it("Order: intra-branch non-order sideEdges refresh without moving any node or route", () => {
    const intraLayout = buildMaceLayout(
      [
        makeNode("r", "2026-12-20T10:00:00Z"),
        makeNode("c1", "2026-12-21T10:00:00Z", { parent_id: "r" }),
        makeNode("c2", "2026-12-22T10:00:00Z", { parent_id: "r" }),
      ],
      [makeEdge("c1", "c2", "related_to")],
      { direction: "up", foldGaps: true },
    );
    const prev = computeFocusOrderTargets(intraLayout, ["r"])!;
    const freshC1 = computeFocusOrderTargets(intraLayout, ["c1"])!;

    expect(prev.sideEdges).toHaveLength(0);
    expect(freshC1.sideEdges).toHaveLength(1);
    expect(sameFocusComposition(prev, freshC1, true)).toBe(true);

    const res = stabilizeFocusBloom(prev, freshC1, true);
    expect(res.unchanged).toBe(true);
    const merged = res.bloom as FocusOrderResult;
    expect(merged.targets).toBe(prev.targets);
    expect(merged.routes).toBe(prev.routes);
    expect(merged.bloomBounds).toBe(prev.bloomBounds);
    expect(merged.sideEdges).toEqual(freshC1.sideEdges);
  });

  it("Temporal compressed burst: switching between parent and child preserves yDecompressed anchor", () => {
    const burstNodes: TaskNode[] = [
      makeNode("p", "2026-12-25T10:00:00Z"),
      makeNode("k1", "2026-12-25T10:01:00Z", { parent_id: "p" }),
      makeNode("k2", "2026-12-25T10:02:00Z", { parent_id: "p" }),
      makeNode("k3", "2026-12-25T10:03:00Z", { parent_id: "p" }),
      makeNode("k4", "2026-12-25T10:04:00Z", { parent_id: "p" }),
      makeNode("k5", "2026-12-25T10:05:00Z", { parent_id: "p" }),
      makeNode("old", "2026-12-01T10:00:00Z", { project_id: "OTHER" }),
    ];
    const burstLayout = buildMaceLayout(burstNodes, [], { direction: "up", foldGaps: true });
    const prev = computeFocusBloomTargets(burstLayout, ["p"])!;
    const freshK3 = computeFocusBloomTargets(burstLayout, ["k3"])!;

    expect(prev.yDecompressed).toBe(true);
    expect(freshK3.yDecompressed).toBe(true);
    const res = stabilizeFocusBloom(prev, freshK3, false);
    expect(res.unchanged).toBe(true);
    expect(res.bloom).toBe(prev);
  });

  it("Canopy anchoring: collapsed canopy is exact identity, open canopy shifts targets/bounds/routes and stays invariant across children", () => {
    const plan = buildCanopyPlan(layout, "HARNESS", { viewportW: 1440, viewportH: 900 })!;
    expect(plan).not.toBeNull();

    // Collapsed canopy -> zero shift & reference identity
    expect(computeCanopyBloomShiftX(layout, ["a_root"], null, null)).toBe(0);
    const rawTemporal = computeFocusBloomTargets(layout, ["a_root"])!;
    expect(anchorFocusBloomToCanopy(rawTemporal, 0, false)).toBe(rawTemporal);

    // Open canopy -> shift pins the exact clicked node to its unfolded canopy X
    const dxRoot = computeCanopyBloomShiftX(layout, ["a_root"], null, plan);
    const dxChild = computeCanopyBloomShiftX(layout, ["a_c1"], null, plan);
    const rootNode = layout.byId.get("a_root")!;
    const childNode = layout.byId.get("a_c1")!;
    expect(dxRoot).toBeCloseTo(plan.nodeWorldXAt(rootNode, 1) - rootNode.x, 6);
    expect(dxChild).toBeCloseTo(plan.nodeWorldXAt(childNode, 1) - childNode.x, 6);

    // Clicked child lands at exact open-canopy X (0.000 px sideways jump!)
    const shiftedChildEntry = anchorFocusBloomToCanopy(computeFocusBloomTargets(layout, ["a_c1"])!, dxChild, false)!;
    expect(shiftedChildEntry.targets.get("a_c1")!.x).toBeCloseTo(plan.nodeWorldXAt(childNode, 1), 6);

    // Shift preserves relative distances and shifts bloomBounds identically
    const shiftedTemporal = anchorFocusBloomToCanopy(rawTemporal, 125.5, false)!;
    for (const [id, rawPt] of rawTemporal.targets) {
      const shPt = shiftedTemporal.targets.get(id)!;
      expect(shPt.x).toBeCloseTo(rawPt.x + 125.5, 6);
      expect(shPt.y).toBe(rawPt.y);
      expect(shPt.pulled).toBe(rawPt.pulled);
    }
    expect(shiftedTemporal.bloomBounds.minX).toBeCloseTo(rawTemporal.bloomBounds.minX + 125.5, 6);
    expect(shiftedTemporal.bloomBounds.maxX).toBeCloseTo(rawTemporal.bloomBounds.maxX + 125.5, 6);
    expect(shiftedTemporal.bloomBounds.minY).toBe(rawTemporal.bloomBounds.minY);
    expect(shiftedTemporal.bloomBounds.maxY).toBe(rawTemporal.bloomBounds.maxY);

    // Same-branch child selection inside an open canopy still stabilizes with 0.000 px jitter
    const shiftedRoot = anchorFocusBloomToCanopy(rawTemporal, dxRoot, false)!;
    const shiftedChild = anchorFocusBloomToCanopy(computeFocusBloomTargets(layout, ["a_c1"])!, dxChild, false)!;
    const stab = stabilizeFocusBloom(shiftedRoot, shiftedChild, false);
    expect(stab.unchanged).toBe(true);
    expect(stab.bloom).toBe(shiftedRoot);

    // Order View shift also translates route bends consistently
    const rawOrder = computeFocusOrderTargets(layout, ["a_root"])!;
    const shiftedOrder = anchorFocusBloomToCanopy(rawOrder, -84.25, true)!;
    expect(shiftedOrder.bloomBounds.minX).toBeCloseTo(rawOrder.bloomBounds.minX - 84.25, 6);
    expect(shiftedOrder.bloomBounds.maxX).toBeCloseTo(rawOrder.bloomBounds.maxX - 84.25, 6);
    for (const [k, rawBends] of rawOrder.routes) {
      const shBends = shiftedOrder.routes.get(k)!;
      expect(shBends).toHaveLength(rawBends.length);
      rawBends.forEach((p, idx) => {
        expect(shBends[idx].x).toBeCloseTo(p.x - 84.25, 6);
        expect(shBends[idx].y).toBe(p.y);
      });
    }
  });
});
