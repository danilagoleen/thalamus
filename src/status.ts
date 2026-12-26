// Johannes Itten x Fibonacci pure monochrome obsidian grammar.
// Status is communicated by GEOMETRIC SHAPE + MOTION (breathing white pulse = alive/active NOW),
// reserving the SOLE color accent in the entire UI strictly for alerts:
//   - Muted terracotta (#c87478): alert (needs_fix / blocked / failed)
export type StatusShape = "solid" | "half" | "hollow" | "target" | "diamond" | "dashed" | "cross";

export type StatusMeta = {
  color: string;
  glyph: string;
  shape: StatusShape;
  group: "active" | "done" | "pending" | "alert" | "closed";
  label: string;
};

export const STATUS_META: Record<string, StatusMeta> = {
  // Active agent (pure breathing luminous white — motion > color!)
  claimed: { color: "#f6f8fc", glyph: "◉", shape: "target", group: "active", label: "claimed" },
  in_progress: { color: "#f6f8fc", glyph: "◉", shape: "target", group: "active", label: "in_progress" },
  running: { color: "#f6f8fc", glyph: "◉", shape: "target", group: "active", label: "running" },
  // Alert (sole terracotta accent — red actually commands attention)
  needs_fix: { color: "#c87478", glyph: "◆", shape: "diamond", group: "alert", label: "needs_fix" },
  blocked: { color: "#c87478", glyph: "◆", shape: "diamond", group: "alert", label: "blocked" },
  failed: { color: "#c87478", glyph: "◆", shape: "diamond", group: "alert", label: "failed" },
  // Completed (solid matte alabaster-silver circle — pure form, zero green/teal noise)
  verified: { color: "#e4e6ec", glyph: "●", shape: "solid", group: "done", label: "verified" },
  done_worktree: { color: "#cfd2d9", glyph: "●", shape: "solid", group: "done", label: "done_worktree" },
  done_main: { color: "#d6d9df", glyph: "●", shape: "solid", group: "done", label: "done_main" },
  done: { color: "#d6d9df", glyph: "●", shape: "solid", group: "done", label: "done" },
  // Pending / Queued (hollow open ring — visually distinct by shape, not color)
  recon_done: { color: "#b6b9c2", glyph: "○", shape: "hollow", group: "pending", label: "recon_done" },
  scout_recon: { color: "#a4a8b1", glyph: "○", shape: "hollow", group: "pending", label: "scout_recon" },
  pending: { color: "#9ea2ab", glyph: "○", shape: "hollow", group: "pending", label: "pending" },
  queued: { color: "#9ea2ab", glyph: "○", shape: "hollow", group: "pending", label: "queued" },
  // Deferred / Capsule (dashed ring)
  hold: { color: "#8c9099", glyph: "◌", shape: "dashed", group: "pending", label: "hold" },
  // Closed without work (quiet ash cross)
  cancelled: { color: "#585b63", glyph: "×", shape: "cross", group: "closed", label: "cancelled" },
  superseded: { color: "#585b63", glyph: "×", shape: "cross", group: "closed", label: "superseded" },
};

const FALLBACK: StatusMeta = {
  color: "#969aa3",
  glyph: "○",
  shape: "hollow",
  group: "pending",
  label: "unknown",
};

export const metaOf = (status: string): StatusMeta => STATUS_META[status] ?? FALLBACK;

// Order view (switch, off by default): what still needs attention is brighter than what is finished.
// Shapes stay as they are and the terracotta alert keeps its color. Every tone keeps a contrast of
// at least 4.5:1 on the dark panels, so finished text stays readable on hover.
const ORDER_VIEW_COLOR: Record<StatusMeta["group"], string | null> = {
  active: "#f6f8fc",
  pending: "#cdd1da",
  done: "#858993",
  closed: "#7f838d",
  alert: null,
};

export const colorOf = (status: string, orderView = false): string => {
  const meta = metaOf(status);
  return (orderView && ORDER_VIEW_COLOR[meta.group]) || meta.color;
};
export const glyphOf = (status: string): string => metaOf(status).glyph;

/** Finished but not accepted into main: in the order view such work is a half-filled circle. */
const NOT_LANDED = new Set(["done_worktree", "verified"]);
export const shapeOf = (status: string, orderView = false): StatusShape =>
  orderView && NOT_LANDED.has(status) ? "half" : metaOf(status).shape;

/**
 * Strength of everything drawn around the core of a task (child ring, priority, pin, title box).
 * In the order view it follows the status, so a finished task is quiet as a whole.
 */
export const haloOf = (status: string, orderView = false): number => {
  if (!orderView) return 1;
  if (NOT_LANDED.has(status)) return 0.6;
  return { active: 1, alert: 1, pending: 0.9, done: 0.36, closed: 0.3 }[metaOf(status).group];
};

// Strict neutral graphite priority encoding (luminance + stroke weight + glyph)
export type PriorityMeta = {
  label: string;
  mark: string;
  stroke: string;
  text: string;
  alpha: number;
  borderWidth: number;
};

export function priorityMeta(priority: number | null | undefined): PriorityMeta {
  const p = typeof priority === "number" && Number.isFinite(priority) ? Math.round(priority) : 3;
  if (p <= 0) {
    return { label: "P0", mark: "▲", stroke: "rgba(248, 249, 252, 0.96)", text: "#f8f9fc", alpha: 1.0, borderWidth: 1.75 };
  }
  if (p === 1) {
    return { label: "P1", mark: "▲", stroke: "rgba(232, 234, 240, 0.84)", text: "#e8eaf0", alpha: 0.96, borderWidth: 1.35 };
  }
  if (p === 2) {
    return { label: "P2", mark: "·", stroke: "rgba(196, 199, 206, 0.50)", text: "#c4c7ce", alpha: 0.88, borderWidth: 1.0 };
  }
  if (p === 3) {
    return { label: "P3", mark: "", stroke: "rgba(156, 160, 168, 0.34)", text: "#9ca0a8", alpha: 0.78, borderWidth: 0.85 };
  }
  return {
    label: `P${Math.min(5, p)}`,
    mark: "▽",
    stroke: "rgba(120, 124, 132, 0.22)",
    text: "#72767e",
    alpha: 0.56,
    borderWidth: 0.75,
  };
}
