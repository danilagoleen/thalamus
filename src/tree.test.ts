import { describe, expect, it } from "vitest";
import type { TaskNode } from "./types";
import { buildForest, visibleRows } from "./tree";

const node = (id: string, parent: string | null, created: string): TaskNode => ({
  id,
  title: `task ${id}`,
  status: "pending",
  priority: 3,
  project_id: "P",
  created_at: created,
  updated_at: created,
  completed_at: "",
  parent_id: parent,
});

describe("buildForest", () => {
  it("keeps time order inside a parent and makes orphans roots", () => {
    const forest = buildForest([
      node("b", "a", "2026-01-02"),
      node("a", null, "2026-01-01"),
      node("c", "a", "2026-01-01"),
      node("orphan", "missing", "2026-01-03"),
      node("self", "self", "2026-01-04"),
    ]);
    expect(forest.get(null)!.map((n) => n.id)).toEqual(["a", "orphan", "self"]);
    expect(forest.get("a")!.map((n) => n.id)).toEqual(["c", "b"]);
  });
});

describe("visibleRows", () => {
  const nodes = [
    node("root", null, "2026-01-01"),
    node("child", "root", "2026-01-02"),
    node("grand", "child", "2026-01-03"),
    node("other", null, "2026-01-04"),
  ];

  it("walks depth-first with increasing depth", () => {
    const rows = visibleRows(nodes, new Set());
    expect(rows.map((r) => [r.node.id, r.depth])).toEqual([
      ["root", 0],
      ["child", 1],
      ["grand", 2],
      ["other", 0],
    ]);
  });

  it("hides the subtree of a collapsed node", () => {
    const rows = visibleRows(nodes, new Set(["child"]));
    expect(rows.map((r) => r.node.id)).toEqual(["root", "child", "other"]);
  });

  it("flattens the answer when filtering", () => {
    const rows = visibleRows(nodes, new Set(), "grand");
    expect(rows.map((r) => r.node.id)).toEqual(["grand"]);
    expect(rows[0].depth).toBe(0);
  });

  it("never loses a node in a cycle", () => {
    const cyclic = [node("x", "y", "2026-01-01"), node("y", "x", "2026-01-02")];
    const ids = visibleRows(cyclic, new Set()).map((r) => r.node.id);
    expect(ids.sort()).toEqual(["x", "y"]);
  });
});
