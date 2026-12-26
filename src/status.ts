// Johannes Itten x Fibonacci pure monochrome obsidian grammar.
// Status is form and tone, the same in every view: what needs attention is brighter than what is
// finished. Open work is a filled circle, finished work a hollow dark ring, finished outside main a
// half circle, work under way a target that breathes. The sole color accent of the UI is the alert:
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
  // Finished: a hollow ring, quiet as a whole (see haloOf)
  verified: { color: "#a0a4ae", glyph: "◐", shape: "half", group: "done", label: "verified" },
  done_worktree: { color: "#a0a4ae", glyph: "◐", shape: "half", group: "done", label: "done_worktree" },
  done_main: { color: "#858993", glyph: "○", shape: "hollow", group: "done", label: "done_main" },
  done: { color: "#858993", glyph: "○", shape: "hollow", group: "done", label: "done" },
  // Waiting: a filled circle, lighter than anything finished and still
  recon_done: { color: "#cdd1da", glyph: "●", shape: "solid", group: "pending", label: "recon_done" },
  scout_recon: { color: "#cdd1da", glyph: "●", shape: "solid", group: "pending", label: "scout_recon" },
  pending: { color: "#cdd1da", glyph: "●", shape: "solid", group: "pending", label: "pending" },
  queued: { color: "#cdd1da", glyph: "●", shape: "solid", group: "pending", label: "queued" },
  // Deferred / Capsule (dashed ring)
  hold: { color: "#b9bdc7", glyph: "◌", shape: "dashed", group: "pending", label: "hold" },
  // Closed without work (quiet ash cross)
  cancelled: { color: "#7f838d", glyph: "×", shape: "cross", group: "closed", label: "cancelled" },
  superseded: { color: "#7f838d", glyph: "×", shape: "cross", group: "closed", label: "superseded" },
};

const FALLBACK: StatusMeta = {
  color: "#cdd1da",
  glyph: "●",
  shape: "solid",
  group: "pending",
  label: "unknown",
};

export const metaOf = (status: string): StatusMeta => STATUS_META[status] ?? FALLBACK;

/** Tone of the status as text: at least 4.5:1 on the dark panels, so finished work stays readable. */
export const colorOf = (status: string): string => metaOf(status).color;
export const glyphOf = (status: string): string => metaOf(status).glyph;
export const shapeOf = (status: string): StatusShape => metaOf(status).shape;

/** Tone of the core on the map: accepted and closed work goes darker there than its text may. */
export const coreOf = (status: string): string => {
  const { group, shape, color } = metaOf(status);
  return group === "closed" || (group === "done" && shape === "hollow") ? "#5f636d" : color;
};

/** Strength of everything drawn around the core (child ring, priority, pin, title). */
export const haloOf = (status: string): number => {
  const { group, shape } = metaOf(status);
  if (shape === "half") return 0.6;
  return { active: 1, alert: 1, pending: 0.9, done: 0.36, closed: 0.3 }[group];
};

/** Longer than this without a word on the board, and a claimed task no longer counts as going on. */
export const WORK_SILENCE_MS = 12 * 3_600_000;

/** Only work that goes on breathes: a task in work whose row was written to lately. */
export const isGoingOn = (status: string, updatedAt: string | null | undefined, nowMs: number): boolean => {
  if (metaOf(status).group !== "active") return false;
  const at = Date.parse(updatedAt ?? "");
  return !Number.isFinite(at) || nowMs - at < WORK_SILENCE_MS;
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
