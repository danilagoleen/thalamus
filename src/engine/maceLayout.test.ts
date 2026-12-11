import { describe, expect, it } from "vitest";
import { buildMaceLayout, computeLineage, tierOf } from "./maceLayout";
import { buildTimeScale, DAY_MS, parseTaskTime } from "./time";
import type { Edge, TaskNode } from "../types";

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
});
