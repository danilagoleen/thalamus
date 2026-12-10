import { describe, expect, it } from "vitest";
import { contentSize, layoutRows, SIZES } from "./layout";
import type { Row } from "./tree";

const row = (id: string, depth: number, created: string): Row => ({
  node: {
    id,
    title: id,
    status: "pending",
    priority: 3,
    project_id: "P",
    created_at: created,
    updated_at: created,
    completed_at: "",
    parent_id: null,
  },
  depth,
  hasChildren: false,
});

describe("layoutRows", () => {
  it("links each row to the nearest row one level above", () => {
    const placed = layoutRows(
      [row("a", 0, "2026-01-01"), row("b", 1, "2026-01-02"), row("c", 2, "2026-01-03"), row("d", 1, "2026-01-04")],
      "tree",
      4,
    );
    expect(placed.map((p) => [p.id, p.parentId])).toEqual([
      ["a", null],
      ["b", "a"],
      ["c", "b"],
      ["d", "a"],
    ]);
  });

  it("tree mode is the row index, so the hierarchy never inverts", () => {
    const placed = layoutRows(
      [row("a", 0, "2026-01-01"), row("late-child", 1, "2026-12-01"), row("other-root", 0, "2026-02-01")],
      "tree",
      4,
    );
    expect(placed[1].y - placed[0].y).toBe(SIZES.CARD_H + SIZES.Y_GAP);
    expect(placed[2].y).toBeGreaterThan(placed[1].y);
  });

  it("never overlaps rows in time mode", () => {
    const placed = layoutRows(
      [row("a", 0, "2026-01-01"), row("b", 0, "2026-01-01"), row("c", 0, "2026-01-01")],
      "time",
      4,
    );
    for (let i = 1; i < placed.length; i++) {
      expect(placed[i].y).toBeGreaterThanOrEqual(placed[i - 1].y + SIZES.CARD_H + SIZES.Y_GAP);
    }
  });

  it("gives time its space when the board is sparse", () => {
    const placed = layoutRows(
      [row("a", 0, "2026-01-01T00:00:00"), row("b", 0, "2026-01-11T00:00:00")],
      "time",
      10,
    );
    expect(placed[1].y - placed[0].y).toBe(10 * 10);
  });

  it("keeps X as the depth column in both modes", () => {
    for (const mode of ["tree", "time"] as const) {
      const placed = layoutRows([row("a", 0, "2026-01-01"), row("b", 3, "2026-01-02")], mode, 4);
      expect(placed[1].x - placed[0].x).toBe(3 * (SIZES.CARD_W + SIZES.X_GAP));
    }
  });

  it("reports a content size that contains every card", () => {
    const placed = layoutRows([row("a", 0, "2026-01-01"), row("b", 2, "2026-01-02")], "tree", 4);
    const size = contentSize(placed);
    const last = placed[1];
    expect(size.width).toBeGreaterThan(last.x + SIZES.CARD_W);
    expect(size.height).toBeGreaterThan(last.y + SIZES.CARD_H);
  });
});
