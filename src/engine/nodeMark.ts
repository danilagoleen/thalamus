import { ALERT, metaOf } from "../status";
import type { TaskNode } from "../types";

/** How bright a task is drawn, and whether it counts as background. */
export type LightInput = {
  /** picked or hovered: always full light */
  isPicked: boolean;
  isHovered: boolean;
  hasFocus: boolean;
  /** belongs to the group the focus opened */
  inGroup: boolean;
  hasSearch: boolean;
  isHit: boolean;
  /** done or closed */
  over: boolean;
  outOfScope: boolean;
  /** 0..1, how far the focus has faded in */
  focusDim: number;
  /** light of a task outside the open group */
  rest: number;
};

/**
 * A search dims what it did not find, but never hides open work: finished tasks step back,
 * open ones stay readable, in an open group fully lit. Around the group a search lights nothing up.
 */
export function nodeLight(i: LightInput): { dim: boolean; alpha: number } {
  const open = i.hasFocus && i.inGroup;
  const missed = i.hasSearch && !i.isHit;
  const dim = (i.hasFocus && !i.inGroup) || (!i.isPicked && ((missed && !open) || i.outOfScope));
  if (i.isPicked || i.isHovered) return { dim, alpha: 1 };
  const quiet = open ? (i.over ? 0.55 : 1) : i.over ? 0.16 : 0.5;
  const marked = i.outOfScope ? 0.16 : missed ? quiet : 1;
  const faded = i.hasFocus && !i.inGroup ? 1 - i.focusDim + i.rest * i.focusDim : 1;
  return { dim, alpha: Math.min(marked, faded) };
}

/** A search that found only the task it led to has done its work and dims nothing. */
export function searchIsOpen(hits: ReadonlySet<string> | null | undefined, focusId: string | null | undefined): boolean {
  return Boolean(hits && hits.size > 0 && !(hits.size === 1 && focusId && hits.has(focusId)));
}

/**
 * What a task is about, by what the board says, and what says so. A commit is not asked: it is a way to
 * keep a result, an edit is kept in one too. Making a tool for media is code, and the files show it.
 */
export type Kind = "media" | "code" | "life";

type KindInput = Pick<TaskNode, "domain" | "tags" | "task_origin" | "source_files" | "work_kind" | "work_kind_source">;

const CHOSEN = "chosen by the author";
const KINDS: readonly string[] = ["media", "code", "life"];

/** The kind the author chose. The board also stored its own guesses for a while; those are not a choice. */
function chosenKind(node: KindInput): Kind | null {
  if (String(node.work_kind_source ?? "").trim().toLowerCase() !== "explicit") return null;
  const kind = String(node.work_kind ?? "").trim().toLowerCase();
  return KINDS.includes(kind) ? (kind as Kind) : null;
}

/** The author's choice, else derived here; `why` is null where the board says nothing and the common form stands. */
export function kindAndWhy(node: KindInput): { kind: Kind; why: string | null } {
  const chosen = chosenKind(node);
  if (chosen) return { kind: chosen, why: CHOSEN };
  if ((node.tags ?? []).some((t) => String(t).trim().toLowerCase() === "life")) return { kind: "life", why: "by its tag" };
  if (node.task_origin === "media_profile") return { kind: "media", why: "by the task's profile" };
  if ((node.domain ?? "").trim().toLowerCase() !== "media") return { kind: "code", why: null };
  if (node.source_files) return { kind: "code", why: `by the files ${node.source_files}` };
  return { kind: "media", why: "by the board's subject" };
}

/** The kind in words: chosen by the author, or worked out by the app and from what. */
export function kindWords(node: KindInput): string {
  const { kind, why } = kindAndWhy(node);
  if (why === CHOSEN) return `${kind}, ${why}`;
  return `${kind}, derived ${why ?? "by default, the board says nothing"}`;
}

export const kindOf = (node: KindInput): Kind => kindAndWhy(node).kind;

const WHITE = "#eef0f5";
const DARK = "#555b66";
const ASH = "#5f636d";
const GROUND = "#08090c";

/** One shape of a mark, around 0,0. Layers are painted in their order. */
export type Layer = { d: string; fill?: string; stroke?: string; width?: number; dash?: [number, number] };

const n = (v: number) => String(Math.round(v * 100) / 100);

/** Outline of a kind: r is the half of its height and width. */
export function formPath(kind: Kind, r: number): string {
  if (kind === "media") return `M${n(-r)} 0A${n(r)} ${n(r)} 0 1 1 ${n(r)} 0A${n(r)} ${n(r)} 0 1 1 ${n(-r)} 0Z`;
  if (kind === "code") {
    const s = n(r * 0.92);
    return `M-${s} -${s}H${s}V${s}H-${s}Z`;
  }
  const [a, b] = [n(r), n(r * 0.5)];
  return `M-${a} ${a}C-${a} -${b} -${b} -${a} ${a} -${a}C${a} ${b} ${b} ${a} -${a} ${a}Z`;
}

/** How far below the middle the point of a pin lies, in radii of the outline */
export const PIN_TIP = 2.1;

/** Closed without work is a cross and wears no pin. */
export function wearsPin(node: Pick<TaskNode, "has_pin" | "status">): boolean {
  return Boolean(node.has_pin) && metaOf(node.status).group !== "closed";
}

/**
 * The same form drawn out into a point below, like a mark on a map: one outline, not a form and a
 * triangle. A mark without room for rings is one long triangle.
 */
export function pinPath(kind: Kind, r: number, small: boolean): string {
  const p = (x: number, y: number) => `${n(x * r)} ${n(y * r)}`;
  if (small) return `M${p(-1, -0.95)}L${p(1, -0.95)}L${p(0, 2.5)}Z`;
  const tip = p(0, PIN_TIP);
  // The lines to the point touch the circle where they are its tangents
  if (kind === "media") return `M${tip}L${p(-0.879, 0.476)}A${n(r)} ${n(r)} 0 1 1 ${p(0.879, 0.476)}Z`;
  if (kind === "code") return `M${p(-0.92, -0.92)}L${p(0.92, -0.92)}L${p(0.92, 0.92)}L${tip}L${p(-0.92, 0.92)}Z`;
  // The almond keeps its upper side and both ends, its lower side runs down to the point
  return `M${p(-1, 1)}C${p(-1, -0.5)} ${p(-0.5, -1)} ${p(1, -1)}C${p(1, -0.512)} ${p(0.947, -0.131)} ${p(0.824, 0.161)}L${tip}Z`;
}

// Edges of the rings as parts of r: outer line, second ring, third ring. A small mark has wider gaps
// than a large one, or the rings run together.
const RINGS_SMALL = [0.86, 0.72, 0.46, 0.34, 0];
const RINGS_LARGE = [0.95, 0.875, 0.665, 0.61, 0.375];
/** Below this radius there is no room for separate rings */
export const RINGS_FROM = 5;

/** The mark of a task: the kind gives the form, the status its rings, a pin draws the outline out into a point. */
export function markLayers(kind: Kind, status: string, hasPin: boolean, r: number): Layer[] {
  const { mark, group } = metaOf(status);
  if (mark === "cross") {
    const c = n(r * 0.72);
    return [{ d: `M-${c} -${c}L${c} ${c}M${c} -${c}L-${c} ${c}`, stroke: ASH, width: 1.1 }];
  }
  const line = Math.max(0.9, r * 0.055);
  const outline = (q: number) => (hasPin ? pinPath(kind, q, r < RINGS_FROM) : formPath(kind, q));
  if (mark === "main") return [{ d: outline(r), fill: DARK }];
  if (mark === "waits") return [{ d: outline(r), fill: GROUND, stroke: WHITE, width: line, dash: [2, 1.8] }];
  if (mark === "open") return [{ d: outline(r - line / 2), fill: GROUND, stroke: WHITE, width: line }];

  const second = group === "alert" ? ALERT : WHITE;
  const out: Layer[] = [];
  const ring = (k: number, fill: string) => out.push({ d: formPath(kind, r * k), fill });
  if (r < RINGS_FROM) {
    out.push({ d: outline(r), fill: second });
    ring(mark === "third" ? 0.3 : 0.56, GROUND);
    return out;
  }
  const t = Math.min(1, (r - RINGS_FROM) / 9);
  const k = RINGS_SMALL.map((v, i) => v + (RINGS_LARGE[i] - v) * t);
  out.push({ d: outline(r), fill: WHITE }, { d: outline(r * k[0]), fill: GROUND });
  ring(k[1], second);
  ring(k[2], GROUND);
  if (mark === "third") {
    ring(k[3], WHITE);
    if (k[4] * r >= 1) ring(k[4], GROUND);
  }
  return out;
}

export type RadiusInput = {
  children: number;
  priority: number;
  /** finished or closed: from afar hundreds of them must not grow into one mass */
  over: boolean;
  opened: boolean;
  zoom: number;
  /** distance to the nearest neighbour on the screen */
  room: number;
};

const FULL = 6.5;

/** Radius of a mark on the map: with rings where there is room for them, never over a neighbour. */
export function markRadius(o: RadiusInput): number {
  const leaf = (o.priority >= 4 ? 2.4 : o.priority <= 1 ? 4 : 3) * (o.over ? 0.8 : 1);
  const small = o.children > 0 ? Math.max(3.3, Math.min(7.5, 3 + Math.sqrt(o.children) * 1.05)) : leaf;
  if (!o.opened && o.zoom < 0.55) return small;
  return Math.max(small, Math.min(FULL, o.room / 2 - 0.75));
}

/** Distance from every point to its nearest neighbour, counted only as far as it matters for a mark. */
export function roomAround(points: { id: string; x: number; y: number }[]): Map<string, number> {
  const far = 2 * (FULL + 0.75);
  const room = new Map(points.map((p) => [p.id, far]));
  const sorted = [...points].sort((a, b) => a.y - b.y);
  sorted.forEach((p, i) => {
    for (let j = i + 1; j < sorted.length && sorted[j].y - p.y < far; j++) {
      const q = sorted[j];
      const d = Math.max(Math.abs(q.x - p.x), q.y - p.y);
      if (d < room.get(p.id)!) room.set(p.id, d);
      if (d < room.get(q.id)!) room.set(q.id, d);
    }
  });
  return room;
}

/** The place on a line so far before its end, and where the line goes there. */
export function pointBefore(pts: [number, number][], gap: number): { at: [number, number]; angle: number } {
  let left = gap;
  for (let i = pts.length - 1; i > 0; i--) {
    const [[ax, ay], [bx, by]] = [pts[i - 1], pts[i]];
    const len = Math.hypot(bx - ax, by - ay);
    const angle = Math.atan2(by - ay, bx - ax);
    if (len >= left && len > 0) return { at: [bx - Math.cos(angle) * left, by - Math.sin(angle) * left], angle };
    left -= len;
  }
  const [a, b] = [pts[0], pts[1] ?? pts[0]];
  return { at: a, angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
}

/** An arrowhead is open and never filled: a filled one reads as the point of a pin. */
export function drawArrow(ctx: CanvasRenderingContext2D, at: [number, number], angle: number, size: number, stroke: string) {
  const side = (turn: number): [number, number] => [at[0] - Math.cos(angle + turn) * size, at[1] - Math.sin(angle + turn) * size];
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.5;
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(...side(-0.5));
  ctx.lineTo(...at);
  ctx.lineTo(...side(0.5));
  ctx.stroke();
}

const paths = new Map<string, Path2D>();

function pathOf(d: string): Path2D {
  let p = paths.get(d);
  if (!p) paths.set(d, (p = new Path2D(d)));
  return p;
}

/**
 * A line around a task in the form of its kind: children, a side relation, live work. Around a pinned
 * task it runs down into a point as well, or a closed line would swallow the point of the mark.
 * One path per kind is scaled, so a breathing line does not fill the cache with new paths.
 */
export function drawContour(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  kind: Kind,
  r: number,
  stroke: string,
  width: number,
  dash: number[] = [],
  pinned = false,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r, r);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width / r;
  ctx.setLineDash(dash.map((v) => v / r));
  ctx.stroke(pathOf(pinned ? pinPath(kind, 1, false) : formPath(kind, 1)));
  ctx.restore();
}

export function drawMark(ctx: CanvasRenderingContext2D, x: number, y: number, layers: Layer[]) {
  ctx.save();
  ctx.translate(x, y);
  for (const l of layers) {
    const p = pathOf(l.d);
    if (l.fill) {
      ctx.fillStyle = l.fill;
      ctx.fill(p);
    }
    if (l.stroke) {
      ctx.strokeStyle = l.stroke;
      ctx.lineWidth = l.width ?? 1;
      ctx.setLineDash(l.dash ?? []);
      ctx.stroke(p);
    }
  }
  ctx.restore();
}
