import type { TaskNode } from "../types";

const named = (v: unknown): string => {
  const s = String(v ?? "").trim();
  return s.toLowerCase() === "unknown" ? "" : s;
};

/**
 * Who put a task on the board and who does it, as the board stores them. Neither is ever guessed from
 * the other: a missing author is unknown, a missing executor is nobody.
 */
export function peopleOf(node: Pick<TaskNode, "created_by" | "assigned_to">): { author: string; executor: string } {
  return { author: named(node.created_by) || "unknown", executor: named(node.assigned_to) || "not assigned" };
}
