import { describe, expect, it } from "vitest";
import type { Edge, SemanticPair, TaskNode } from "../types";
import { buildMaceLayout } from "./maceLayout";
import {
  buildVascularPath,
  computeFiedlerBisection,
  computeHoltenTrunkBeta,
  deriveHemispherePoleLabels,
  sampleVascularPath,
} from "./spectral";

function addSym(m: Map<string, Map<string, number>>, a: string, b: string, w: number) {
  if (!m.has(a)) m.set(a, new Map());
  if (!m.has(b)) m.set(b, new Map());
  m.get(a)!.set(b, w);
  m.get(b)!.set(a, w);
}

function makeTask(id: string, title: string, createdAt: string, extra: Partial<TaskNode> = {}): TaskNode {
  return {
    id,
    title,
    status: "done_main",
    priority: 2,
    project_id: "PROJ",
    parent_id: null,
    assigned_to: "Zeta",
    created_by: "Zeta",
    created_at: createdAt,
    updated_at: createdAt,
    completed_at: "",
    closed_at: "",
    domain: "harness",
    phase_type: "build",
    has_pin: false,
    preview: "",
    tags: [],
    capsule: null,
    ...extra,
  };
}

describe("Fiedler 1D Spectral Bisection (Miroslav Fiedler, 1973)", () => {
  it("cleanly separates a weakly-bridged 2-cluster similarity graph into opposing hemispheres", () => {
    const ids = ["a1", "a2", "a3", "b1", "b2", "b3"];
    const aff = new Map<string, Map<string, number>>();
    // Dense cluster A (e.g. INDEX)
    addSym(aff, "a1", "a2", 4.0);
    addSym(aff, "a2", "a3", 3.8);
    addSym(aff, "a1", "a3", 3.6);
    // Dense cluster B (e.g. 261002)
    addSym(aff, "b1", "b2", 4.1);
    addSym(aff, "b2", "b3", 3.9);
    addSym(aff, "b1", "b3", 3.5);
    // Single weak cross-cluster bridge
    addSym(aff, "a3", "b1", 0.25);

    const res = computeFiedlerBisection(ids, aff, {
      timestamps: new Map([
        ["a1", 100],
        ["a2", 200],
        ["a3", 300],
        ["b1", 400],
        ["b2", 500],
        ["b3", 600],
      ]),
    });

    expect(res.isOneSided).toBe(false);
    expect(res.algebraicConnectivity).toBeGreaterThan(0);
    expect(res.algebraicConnectivity).toBeLessThan(0.3);
    // All of cluster A on one side, all of cluster B on the opposite side
    expect(res.sides.get("a1")).toBe(res.sides.get("a2"));
    expect(res.sides.get("a2")).toBe(res.sides.get("a3"));
    expect(res.sides.get("b1")).toBe(res.sides.get("b2"));
    expect(res.sides.get("b2")).toBe(res.sides.get("b3"));
    expect(res.sides.get("a1")).toBe(-1); // earliest anchor a1 canonically on left
    expect(res.sides.get("b1")).toBe(1);
  });

  it("keeps a single cohesive small topic project honestly one-sided (zero artificial split)", () => {
    // 1 epic
    const one = computeFiedlerBisection(["solo"], new Map());
    expect(one.isOneSided).toBe(true);
    expect(one.sides.get("solo")).toBe(1);

    // 3 tightly unified epics sharing one tag with uniform similarity (complete clique)
    const ids = ["t1", "t2", "t3"];
    const aff = new Map<string, Map<string, number>>();
    addSym(aff, "t1", "t2", 3.5);
    addSym(aff, "t2", "t3", 3.4);
    addSym(aff, "t1", "t3", 3.6);
    const tags = new Map([
      ["t1", "THALAMUS"],
      ["t2", "THALAMUS"],
      ["t3", "THALAMUS"],
    ]);

    const res = computeFiedlerBisection(ids, aff, { tags });
    expect(res.isOneSided).toBe(true);
    expect(res.sides.get("t1")).toBe(1);
    expect(res.sides.get("t2")).toBe(1);
    expect(res.sides.get("t3")).toBe(1);
  });

  it("separates disconnected semantic components cleanly without scrambling", () => {
    const ids = ["x1", "x2", "y1", "y2"];
    const aff = new Map<string, Map<string, number>>();
    addSym(aff, "x1", "x2", 3.0);
    addSym(aff, "y1", "y2", 3.0);

    const res = computeFiedlerBisection(ids, aff, {
      timestamps: new Map([
        ["x1", 10],
        ["x2", 20],
        ["y1", 30],
        ["y2", 40],
      ]),
    });

    expect(res.isOneSided).toBe(false);
    expect(res.componentCount).toBe(2);
    expect(res.sides.get("x1")).toBe(res.sides.get("x2"));
    expect(res.sides.get("y1")).toBe(res.sides.get("y2"));
    expect(res.sides.get("x1")).not.toBe(res.sides.get("y1"));
  });
});

describe("Semantic Pole Label Extraction", () => {
  it("extracts distinct [TAG] poles when hemispheres have distinct tags", () => {
    const res = deriveHemispherePoleLabels(
      "cut-player-mcp",
      [
        { tag: "INDEX", title: "[INDEX] build video index", weight: 12 },
        { tag: "INDEX", title: "[INDEX] orientation check", weight: 8 },
      ],
      [
        { tag: "261002", title: "[261002] rough cut reel02", weight: 14 },
        { tag: "261002", title: "[261002] color grade pass", weight: 6 },
      ],
    );
    expect(res.leftPoleLabel).toBe("INDEX");
    expect(res.rightPoleLabel).toBe("261002");
  });

  it("falls back to contrastive TF-IDF keywords when both hemispheres share the project mega-tag", () => {
    const res = deriveHemispherePoleLabels(
      "HARNESS",
      [
        { tag: "HARNESS", title: "[HARNESS] merge gate worktree rebase", weight: 10 },
        { tag: "HARNESS", title: "[HARNESS] merge station conflict guard", weight: 8 },
      ],
      [
        { tag: "HARNESS", title: "[HARNESS] recall embeddings vector", weight: 10 },
        { tag: "HARNESS", title: "[HARNESS] recall proactive score", weight: 9 },
      ],
    );
    expect(res.leftPoleLabel).toBe("MERGE");
    expect(res.rightPoleLabel).toBe("RECALL");
  });
});

describe("v0.9 Pure Outward-Swelling MACE Bezier (Zero Bernstein Conflict)", () => {
  it("keeps beta strictly at 0 across all time spans so no inward/outward curvature conflict can occur", () => {
    expect(computeHoltenTrunkBeta(0.5, 200, false)).toBe(0);
    expect(computeHoltenTrunkBeta(9.0, 200, false)).toBe(0);
    expect(computeHoltenTrunkBeta(20, 220, false)).toBe(0);
    expect(computeHoltenTrunkBeta(20, 220, true, 1.0)).toBe(0);
  });

  it("renders unified pure outward-swelling MACE cubic Beziers regardless of span or trunk position", () => {
    const geom = buildVascularPath({
      x0: 320,
      y0: 500,
      x1: 380,
      y1: 200,
      beta: 0.68, // ignored in v0.9 — always pure outward MACE!
      spineX0: 500,
      spineX1: 500,
      strandOffset: 4,
      crossProject: false,
    });

    expect(geom.kind).toBe("direct");
    expect(geom.c1x).toBeCloseTo(320 + 60 * 0.14, 5);
    expect(geom.c1y).toBeCloseTo(500 - 300 * 0.34, 5);
    expect(geom.c2x).toBe(380); // classic MACE outward-swelling control point
    expect(geom.c2y).toBeCloseTo(200 + 300 * 0.56, 5);

    const pts = sampleVascularPath(geom, 8);
    expect(pts.length).toBe(9);
    expect(pts[0]).toEqual([320, 500]);
    expect(pts[pts.length - 1]).toEqual([380, 200]);
  });
});

describe("buildMaceLayout v0.9 Per-Project Timeline Spine Rug-Plot & Honest Spectral Poles", () => {
  it("builds project-scoped Tufte rug-plot eventTicks strictly from each project's own timestamps", () => {
    const nodes: TaskNode[] = [
      // Quiet early start in PROJ (Oct 01)
      makeTask("r1", "[INDEX] Root 1", "2026-10-01T00:00:00Z"),
      makeTask("r1_c1", "[INDEX] Early child", "2026-10-02T00:00:00Z", { parent_id: "r1" }),
      // Long-span descendant reaching Oct 25
      makeTask("r1_c2", "[INDEX] Late descendant", "2026-10-25T00:00:00Z", { parent_id: "r1" }),
      // Busy peak around Oct 20-26 with multiple concurrent branches
      makeTask("r2", "[EDIT] Peak Branch A", "2026-10-20T00:00:00Z"),
      makeTask("r2_c1", "[EDIT] Peak A1", "2026-10-22T00:00:00Z", { parent_id: "r2" }),
      makeTask("r2_c2", "[EDIT] Peak A2", "2026-10-26T00:00:00Z", { parent_id: "r2" }),
      makeTask("r3", "[EDIT] Peak Branch B", "2026-10-21T00:00:00Z"),
      makeTask("r3_c1", "[EDIT] Peak B1", "2026-10-24T00:00:00Z", { parent_id: "r3" }),
      makeTask("r3_c2", "[EDIT] Peak B2", "2026-10-27T00:00:00Z", { parent_id: "r3" }),
      makeTask("r4", "[INDEX] Peak Branch C", "2026-10-21T12:00:00Z"),
      makeTask("r4_c1", "[INDEX] Peak C1", "2026-10-25T12:00:00Z", { parent_id: "r4" }),
      // Separate project OTHER occurring right inside PROJ's quiet gap (Oct 10 & Oct 12)
      makeTask("o1", "[OPS] Other root", "2026-10-10T00:00:00Z", { project_id: "OTHER" }),
      makeTask("o1_c1", "[OPS] Other child", "2026-10-12T00:00:00Z", { project_id: "OTHER", parent_id: "o1" }),
    ];

    const edges: Edge[] = [
      { source_id: "r2", target_id: "r3_c2", predicate: "depends_on", note: "" },
      { source_id: "r2_c1", target_id: "r4_c1", predicate: "related_to", note: "" },
    ];

    const semPairs: SemanticPair[] = [
      { a: "r1", b: "r4", sim: 0.9 },
      { a: "r2", b: "r3", sim: 0.92 },
    ];

    const layout = buildMaceLayout(nodes, edges, {
      direction: "up",
      foldGaps: false,
      semanticPairs: semPairs,
    });

    const reg = layout.countryByProject.get("PROJ")!;
    const otherReg = layout.countryByProject.get("OTHER")!;
    expect(reg).toBeDefined();
    expect(otherReg).toBeDefined();
    expect(reg.trunkProfile.length).toBe(24);
    expect(layout.longSpanParentCount).toBeGreaterThanOrEqual(2);

    // Tufte Rug-Plot strict project isolation:
    // PROJ's eventTicks sum strictly to PROJ's 11 tasks and have ZERO ticks inside Oct 05..Oct 15 (where OTHER lives!)
    const projTickTaskSum = reg.eventTicks.reduce((acc, t) => acc + t.count, 0);
    expect(projTickTaskSum).toBe(11);
    const oct05 = Date.parse("2026-10-05T00:00:00Z");
    const oct15 = Date.parse("2026-10-15T00:00:00Z");
    expect(reg.eventTicks.some((t) => t.ms >= oct05 && t.ms <= oct15)).toBe(false);
    // Epic births on PROJ's timeline sum strictly to 4 (r1, r2, r3, r4)
    expect(reg.eventTicks.reduce((acc, t) => acc + t.epicBirthCount, 0)).toBe(4);

    // OTHER's eventTicks contain ONLY OTHER's 2 tasks in Oct 10..Oct 12
    expect(otherReg.eventTicks.reduce((acc, t) => acc + t.count, 0)).toBe(2);
    expect(otherReg.eventTicks.every((t) => t.ms >= oct05 && t.ms <= oct15)).toBe(true);

    // Semantic Fiedler poles cleanly separate INDEX vs EDIT
    expect(reg.isOneSided).toBe(false);
    expect(new Set([reg.leftPoleLabel, reg.rightPoleLabel])).toEqual(new Set(["INDEX", "EDIT"]));
  });
});
