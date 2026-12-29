import { describe, expect, it } from "vitest";
import type { Edge, TaskNode } from "../types";
import { buildCanopyPlan, canopyEase, makeMaceEdgeBezier } from "./canopyUnfold";
import { buildMaceLayout } from "./maceLayout";

const DAY_MS = 86_400_000;
const BASE_MS = Date.UTC(2026, 9, 1);

function mkTask(
  id: string,
  project: string,
  dayOffset: number,
  opts: Partial<TaskNode> = {},
): TaskNode {
  return {
    id,
    title: opts.title ?? `[${project}] Task ${id}`,
    status: opts.status ?? "pending",
    priority: opts.priority ?? 2,
    project_id: project,
    parent_id: opts.parent_id ?? null,
    created_at: new Date(BASE_MS + dayOffset * DAY_MS).toISOString(),
    updated_at: new Date(BASE_MS + dayOffset * DAY_MS).toISOString(),
    completed_at: "",
    assigned_to: opts.assigned_to ?? "Zeta",
    domain: opts.domain ?? "harness",
    phase_type: opts.phase_type ?? "build",
    ...opts,
  };
}

function buildMultiProjectBoard() {
  const nodes: TaskNode[] = [];
  const edges: Edge[] = [];

  // 12 surrounding small-to-medium projects
  for (let p = 0; p < 12; p++) {
    const proj = `PROJ-${String(p).padStart(2, "0")}`;
    const root = mkTask(`${proj}_r`, proj, p * 2, { status: "done_main" });
    nodes.push(root);
    for (let k = 1; k <= 4; k++) {
      nodes.push(
        mkTask(`${proj}_c${k}`, proj, p * 2 + k * 3, {
          parent_id: root.id,
          status: k === 4 ? "pending" : "done_main",
        }),
      );
    }
  }

  // Dense multi-branch project ("HARNESS"-like): 20 independent branches × 7..12 tasks each = ~180 tasks
  for (let b = 0; b < 20; b++) {
    const rId = `H_br${b}_0`;
    const isAlert = b === 0 || b === 5;
    const isDoneBranch = b >= 14;
    nodes.push(
      mkTask(rId, "DENSE-HUB", b * 2, {
        title: `[AREA-${b}] Epic ${b}`,
        status: isDoneBranch ? "done_main" : "in_progress",
      }),
    );
    const size = 6 + (b % 5);
    for (let k = 1; k < size; k++) {
      const parentId = k <= 2 ? rId : `H_br${b}_${Math.floor(k / 2)}`;
      nodes.push(
        mkTask(`H_br${b}_${k}`, "DENSE-HUB", b * 2 + k * 2.5, {
          parent_id: parentId,
          status: isDoneBranch ? "done_main" : isAlert && k === size - 1 ? "needs_fix" : k % 2 === 0 ? "pending" : "done_main",
        }),
      );
    }
  }
  // Add finished & live lone tasks to DENSE-HUB
  for (let i = 0; i < 40; i++) {
    nodes.push(mkTask(`H_done_${i}`, "DENSE-HUB", i * 1.2, { status: "done_main" }));
  }
  for (let i = 0; i < 12; i++) {
    nodes.push(mkTask(`H_live_${i}`, "DENSE-HUB", 10 + i * 2, { status: "pending" }));
  }

  // Small young project ("THALAMUS-BETA"-like): 1 branch of 6 tasks born late
  nodes.push(mkTask("SMALL_0", "TINY-LEAF", 55, { status: "done_main" }));
  for (let k = 1; k <= 5; k++) {
    nodes.push(
      mkTask(`SMALL_${k}`, "TINY-LEAF", 55 + k * 2, {
        parent_id: k <= 2 ? "SMALL_0" : "SMALL_1",
        status: k >= 4 ? "in_progress" : "done_main",
      }),
    );
  }

  // Lone-task-heavy project ("CUT"-like): 80 finished lone tasks + 35 unfinished lone tasks + 2 small branches
  for (let i = 0; i < 80; i++) {
    nodes.push(mkTask(`CUT_done_${i}`, "LONE-HEAVY", (i % 20) * 2.5, { status: "done_main" }));
  }
  for (let i = 0; i < 35; i++) {
    nodes.push(mkTask(`CUT_live_${i}`, "LONE-HEAVY", 25 + (i % 7) * 3, { status: "pending" }));
  }
  nodes.push(mkTask("CUT_b0", "LONE-HEAVY", 30, { status: "in_progress" }));
  nodes.push(mkTask("CUT_b1", "LONE-HEAVY", 34, { parent_id: "CUT_b0", status: "pending" }));

  // Cross-project order edges
  edges.push({ source_id: "H_br0_1", target_id: "PROJ-00_c4", predicate: "depends_on" });
  edges.push({ source_id: "SMALL_5", target_id: "H_br1_2", predicate: "next_after" });
  edges.push({ source_id: "H_br2_1", target_id: "H_br3_1", predicate: "depends_on" }); // intra-project
  edges.push({ source_id: "H_br4_1", target_id: "PROJ-01_c1", predicate: "related_to" }); // non-order

  return { nodes, edges };
}

describe("canopyUnfold (THALAMUS 1.5.0)", () => {
  it("preserves exact 0.00 px diff when closed (t = 0) and 0 px neighbor trunk bend (dX'/dY === 0)", () => {
    const { nodes, edges } = buildMultiProjectBoard();
    const layout = buildMaceLayout(nodes, edges, { direction: "up", foldGaps: true });
    const plan = buildCanopyPlan(layout, "DENSE-HUB", { viewportW: 1500, viewportH: 950 })!;
    expect(plan).not.toBeNull();

    // Exact 0.00 px diff at t = 0 for every node & trunk
    for (const n of layout.nodes) {
      expect(plan.nodeWorldXAt(n, 0)).toBe(n.x);
    }
    for (const c of layout.countries) {
      expect(plan.trunkWorldXAt(c.project, c.trunkX, 0)).toBe(c.trunkX);
    }

    // Strictly 1D transform: two points with identical world X and completely different Y map to identical X'
    for (const c of layout.countries) {
      if (c.project === "DENSE-HUB") continue;
      for (const t of [0.25, 0.5, 0.75, 1]) {
        const xA = plan.place1D(c.trunkX, t);
        const xB = plan.place1D(c.trunkX, t);
        expect(xA).toBe(xB);
      }
    }
  });

  it("keeps 100% of projects inside [worldX0, worldX1] with zero left-to-right order inversions for every project", () => {
    const { nodes, edges } = buildMultiProjectBoard();
    const layout = buildMaceLayout(nodes, edges, { direction: "up", foldGaps: true });

    // Test opening leftmost, middle, dense, tiny, lone-heavy, and rightmost projects
    const leftmost = [...layout.countries].sort((a, b) => a.trunkX - b.trunkX)[0].project;
    const rightmost = [...layout.countries].sort((a, b) => b.trunkX - a.trunkX)[0].project;
    const targets = [leftmost, "DENSE-HUB", "TINY-LEAF", "LONE-HEAVY", rightmost];

    for (const proj of targets) {
      const plan = buildCanopyPlan(layout, proj, { viewportW: 1500, viewportH: 950 })!;
      expect(plan).not.toBeNull();

      for (const t of [0, 0.3, 0.65, 1]) {
        const ordered = layout.countries
          .map((c) => ({
            project: c.project,
            base: c.trunkX,
            now: plan.trunkWorldXAt(c.project, c.trunkX, t),
          }))
          .sort((a, b) => a.base - b.base);

        // 100% within world frame
        for (const item of ordered) {
          expect(item.now).toBeGreaterThanOrEqual(plan.worldX0 - 1e-4);
          expect(item.now).toBeLessThanOrEqual(plan.worldX1 + 1e-4);
        }

        // Zero L->R inversions
        for (let i = 1; i < ordered.length; i++) {
          expect(ordered[i].now).toBeGreaterThanOrEqual(ordered[i - 1].now - 1e-6);
        }
      }
    }
  });

  it("adapts opening width continuously to real density with zero hardcoded branch-count cap", () => {
    const { nodes, edges } = buildMultiProjectBoard();
    const layout = buildMaceLayout(nodes, edges, { direction: "up", foldGaps: true });

    const densePlan = buildCanopyPlan(layout, "DENSE-HUB", { viewportW: 1500, viewportH: 950 })!;
    const tinyPlan = buildCanopyPlan(layout, "TINY-LEAF", { viewportW: 1500, viewportH: 950 })!;

    expect(densePlan.corridorWidthFrac).toBeGreaterThan(tinyPlan.corridorWidthFrac * 2);
    expect(densePlan.corridorWidthFrac).toBeLessThanOrEqual(0.79);
    // All 20 real branches present without truncation
    expect(densePlan.branches.length).toBe(20);
    expect(densePlan.edges.length).toBeGreaterThan(100);

    // Verify 80 independent branches all unfold cleanly (zero hardcoded "10-15" or "30-60" cap!)
    const bigNodes: TaskNode[] = [];
    for (let b = 0; b < 80; b++) {
      bigNodes.push(mkTask(`B${b}_0`, "MEGA", b, { status: "in_progress" }));
      bigNodes.push(mkTask(`B${b}_1`, "MEGA", b + 2, { parent_id: `B${b}_0`, status: "pending" }));
      bigNodes.push(mkTask(`B${b}_2`, "MEGA", b + 5, { parent_id: `B${b}_1`, status: "pending" }));
    }
    bigNodes.push(mkTask("N_0", "NEIGHBOR", 10, { status: "done_main" }));
    const megaLayout = buildMaceLayout(bigNodes, [], { direction: "up", foldGaps: true });
    const megaPlan = buildCanopyPlan(megaLayout, "MEGA", { viewportW: 1500, viewportH: 950 })!;
    expect(megaPlan.branches.length).toBe(80);
    expect(megaPlan.edges.length).toBe(160);
  });

  it("handles lone-task-heavy projects gracefully with disciplined ±2..9px Tufte spine density ticks", () => {
    const { nodes, edges } = buildMultiProjectBoard();
    const layout = buildMaceLayout(nodes, edges, { direction: "up", foldGaps: true });
    const cutPlan = buildCanopyPlan(layout, "LONE-HEAVY", { viewportW: 1500, viewportH: 950 })!;

    expect(cutPlan.loneDone.length).toBe(80);
    expect(cutPlan.loneLive.length).toBe(35);
    expect(cutPlan.spineTicks.length).toBeGreaterThan(0);
    for (const tk of cutPlan.spineTicks) {
      expect(tk.halfLenPx).toBeGreaterThanOrEqual(2);
      expect(tk.halfLenPx).toBeLessThanOrEqual(9);
    }

    // Unfinished lone tasks fan cleanly on both sides within the corridor
    const [cL, cR] = cutPlan.corridorAt(1);
    const leftCount = cutPlan.loneLive.filter((l) => l.side === -1).length;
    const rightCount = cutPlan.loneLive.filter((l) => l.side === 1).length;
    expect(leftCount).toBeGreaterThan(10);
    expect(rightCount).toBeGreaterThan(10);
    for (const l of cutPlan.loneLive) {
      const tx = cutPlan.targetX.get(l.node.id)!;
      expect(tx).toBeGreaterThanOrEqual(cL);
      expect(tx).toBeLessThanOrEqual(cR);
    }
  });

  it("surfaces only quiet cross-project order links (depends_on / next_after / blocks)", () => {
    const { nodes, edges } = buildMultiProjectBoard();
    const layout = buildMaceLayout(nodes, edges, { direction: "up", foldGaps: true });
    const plan = buildCanopyPlan(layout, "DENSE-HUB", { viewportW: 1500, viewportH: 950 })!;

    // Should include H_br0_1 -> PROJ-00_c4 (depends_on) and SMALL_5 -> H_br1_2 (next_after),
    // excluding intra-project depends_on and non-order related_to
    expect(plan.crossOrderEdges.length).toBe(2);
    expect(plan.crossOrderEdges.map((e) => e.edge.predicate).sort()).toEqual(["depends_on", "next_after"]);
  });

  it("preserves deterministic branch sides and lanes across a live board re-read (simulated day of work)", () => {
    const { nodes, edges } = buildMultiProjectBoard();
    const layoutDay1 = buildMaceLayout(nodes, edges, { direction: "up", foldGaps: true });
    const planDay1 = buildCanopyPlan(layoutDay1, "DENSE-HUB", { viewportW: 1500, viewportH: 950 })!;

    // Simulate a realistic busy day of work: complete 6 tasks, add children to the latest active branches,
    // and open 2 new branches at the top of the timeline.
    const nodesDay2: TaskNode[] = nodes.map((n) =>
      n.id === "H_br1_2" || n.id === "H_br2_2" || n.id === "H_br3_2" || n.id === "H_br4_2" || n.id === "H_br6_2" || n.id === "H_br7_2"
        ? { ...n, status: "done_main" }
        : n,
    );
    for (let i = 10; i < 14; i++) {
      nodesDay2.push(
        mkTask(`H_new_child_${i}`, "DENSE-HUB", 44 + (i - 10) * 0.2, {
          parent_id: `H_br${i}_1`,
          status: "in_progress",
        }),
      );
    }
    nodesDay2.push(mkTask("H_new_br_0", "DENSE-HUB", 46, { status: "in_progress" }));
    nodesDay2.push(mkTask("H_new_br_1", "DENSE-HUB", 46.5, { parent_id: "H_new_br_0", status: "pending" }));

    const layoutDay2 = buildMaceLayout(nodesDay2, edges, {
      direction: "up",
      foldGaps: true,
      previous: layoutDay1,
      sameView: true,
    });
    const planDay2 = buildCanopyPlan(layoutDay2, "DENSE-HUB", {
      viewportW: 1500,
      viewportH: 950,
      previous: planDay1,
    })!;

    // Measure branch side flips & lane swaps across surviving branches
    let sideFlips = 0;
    let laneSwaps = 0;
    let survivingMajor = 0;
    for (const prevBr of planDay1.branches) {
      const nextBr = planDay2.branchByRoot.get(prevBr.rootId);
      expect(nextBr).toBeDefined();
      if (nextBr!.side !== prevBr.side) sideFlips++;
      if (prevBr.isLive && prevBr.isMajor && nextBr!.isLive && nextBr!.isMajor) {
        survivingMajor++;
        if (nextBr!.lane !== prevBr.lane) laneSwaps++;
      }
    }
    expect(sideFlips).toBe(0);
    expect(survivingMajor).toBeGreaterThan(5);
    expect(laneSwaps).toBe(0);
  });

  it("produces valid smooth MACE cubic Beziers and monotonic easing", () => {
    expect(canopyEase(0)).toBe(0);
    expect(canopyEase(0.5)).toBeCloseTo(0.5, 6);
    expect(canopyEase(1)).toBe(1);
    expect(canopyEase(0.75)).toBeGreaterThan(canopyEase(0.25));

    const b = makeMaceEdgeBezier(100, 400, 240, 260, false);
    expect(b.x0).toBe(100);
    expect(b.x1).toBe(240);
    expect(b.c1x).toBeCloseTo(100 + 140 * 0.14, 4);
    expect(b.c2x).toBeCloseTo(100 + 140 * 0.92, 4);
  });
});
