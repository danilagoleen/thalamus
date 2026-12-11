// Strict Nolan/MACE monochrome palette with whisper-subtle desaturated status accents.
export type StatusMeta = {
  color: string;
  glyph: string;
  group: "active" | "done" | "pending" | "alert" | "closed";
  label: string;
};

export const STATUS_META: Record<string, StatusMeta> = {
  claimed: { color: "#d6be8c", glyph: "◉", group: "active", label: "claimed" },
  in_progress: { color: "#d6be8c", glyph: "◉", group: "active", label: "in_progress" },
  running: { color: "#d6be8c", glyph: "◉", group: "active", label: "running" },
  needs_fix: { color: "#c2868d", glyph: "△", group: "alert", label: "needs_fix" },
  blocked: { color: "#c2868d", glyph: "△", group: "alert", label: "blocked" },
  failed: { color: "#c2868d", glyph: "△", group: "alert", label: "failed" },
  verified: { color: "#8baeb0", glyph: "◇", group: "done", label: "verified" },
  done_worktree: { color: "#8baeb0", glyph: "◇", group: "done", label: "done_worktree" },
  done_main: { color: "#93ab9d", glyph: "✓", group: "done", label: "done_main" },
  done: { color: "#93ab9d", glyph: "✓", group: "done", label: "done" },
  recon_done: { color: "#aebac6", glyph: "◎", group: "pending", label: "recon_done" },
  scout_recon: { color: "#9aa6b4", glyph: "◎", group: "pending", label: "scout_recon" },
  pending: { color: "#9aa5b1", glyph: "○", group: "pending", label: "pending" },
  queued: { color: "#9aa5b1", glyph: "○", group: "pending", label: "queued" },
  hold: { color: "#7f8b97", glyph: "◌", group: "pending", label: "hold" },
  cancelled: { color: "#505964", glyph: "×", group: "closed", label: "cancelled" },
  superseded: { color: "#505964", glyph: "×", group: "closed", label: "superseded" },
};

const FALLBACK: StatusMeta = {
  color: "#8e99a6",
  glyph: "·",
  group: "pending",
  label: "unknown",
};

export const metaOf = (status: string): StatusMeta => STATUS_META[status] ?? FALLBACK;
export const colorOf = (status: string): string => metaOf(status).color;
export const glyphOf = (status: string): string => metaOf(status).glyph;

// Strict monochrome priority encoding (contrast + stroke weight + glyph, zero rainbow noise)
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
    return { label: "P0", mark: "▲", stroke: "rgba(246, 250, 255, 0.96)", text: "#f6faff", alpha: 1.0, borderWidth: 1.7 };
  }
  if (p === 1) {
    return { label: "P1", mark: "▲", stroke: "rgba(232, 240, 248, 0.84)", text: "#e8f0f8", alpha: 0.98, borderWidth: 1.35 };
  }
  if (p === 2) {
    return { label: "P2", mark: "·", stroke: "rgba(196, 212, 226, 0.52)", text: "#c4d4e2", alpha: 0.88, borderWidth: 1.0 };
  }
  if (p === 3) {
    return { label: "P3", mark: "", stroke: "rgba(154, 172, 188, 0.34)", text: "#96a6b6", alpha: 0.78, borderWidth: 0.85 };
  }
  return {
    label: `P${Math.min(5, p)}`,
    mark: "▽",
    stroke: "rgba(122, 138, 154, 0.22)",
    text: "#6e7c8a",
    alpha: 0.56,
    borderWidth: 0.75,
  };
}
