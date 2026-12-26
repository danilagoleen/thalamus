// Johannes Itten x Fibonacci pure monochrome obsidian grammar.
// Status is form and tone, the same in every view (drawn by engine/nodeMark.ts): waiting is an empty
// outline, every step adds a ring, main is filled dark. Colour is only for work that needs a hand.
export const ALERT = "#d6905a";

/** open: outline; second, third: rings inside it; main: filled; waits: dashed outline; cross: closed without work */
export type StatusMark = "open" | "second" | "third" | "main" | "waits" | "cross";

export type StatusMeta = {
  color: string;
  mark: StatusMark;
  group: "active" | "done" | "pending" | "alert" | "closed";
};

const waiting: StatusMeta = { color: "#cdd1da", mark: "open", group: "pending" };
const inWork: StatusMeta = { color: "#f6f8fc", mark: "second", group: "active" };
const outsideMain: StatusMeta = { color: "#a0a4ae", mark: "third", group: "done" };
const inMain: StatusMeta = { color: "#858993", mark: "main", group: "done" };
// Thrown back to the second ring
const needsHand: StatusMeta = { color: ALERT, mark: "second", group: "alert" };
// Waits for a time, a condition or a word: no alarm
const putOff: StatusMeta = { color: "#b9bdc7", mark: "waits", group: "pending" };
const dropped: StatusMeta = { color: "#7f838d", mark: "cross", group: "closed" };

export const STATUS_META: Record<string, StatusMeta> = {
  pending: waiting,
  queued: waiting,
  recon_done: waiting,
  scout_recon: waiting,
  claimed: inWork,
  in_progress: inWork,
  running: inWork,
  verified: outsideMain,
  done_worktree: outsideMain,
  done_main: inMain,
  done: inMain,
  needs_fix: needsHand,
  failed: needsHand,
  blocked: putOff,
  hold: putOff,
  cancelled: dropped,
  superseded: dropped,
};

export const metaOf = (status: string): StatusMeta => STATUS_META[status] ?? waiting;

/** Tone of the status as text: at least 4.5:1 on the dark panels, so finished work stays readable. */
export const colorOf = (status: string): string => metaOf(status).color;

/** Strength of everything drawn around the core (child ring, priority, pin, title). */
export const haloOf = (status: string): number => {
  const { group, mark } = metaOf(status);
  if (mark === "third") return 0.6;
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
