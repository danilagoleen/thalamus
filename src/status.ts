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
