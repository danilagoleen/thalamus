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
  outOfScope: boolean;
  /** 0..1, how far the focus has faded in */
  focusDim: number;
  /** light of a task outside the open group */
  rest: number;
};

/**
 * The open group is read as a whole: a search marks its hits but does not put the group out,
 * or its lines would shine over tasks nobody can see. Around the group a search lights nothing up.
 */
export function nodeLight(i: LightInput): { dim: boolean; alpha: number } {
  const open = i.hasFocus && i.inGroup;
  const missed = i.hasSearch && !i.isHit && !open;
  const dim = (i.hasFocus && !i.inGroup) || (!i.isPicked && (missed || i.outOfScope));
  if (i.isPicked || i.isHovered) return { dim, alpha: 1 };
  const marked = missed || i.outOfScope ? 0.16 : 1;
  const faded = i.hasFocus && !i.inGroup ? 1 - i.focusDim + i.rest * i.focusDim : 1;
  return { dim, alpha: Math.min(marked, faded) };
}

/** What a task is about, by what the board says: tag life, domain media, and everything else. */
export type Kind = "media" | "code" | "life";

export function kindOf(node: Pick<TaskNode, "domain" | "tags">): Kind {
  if ((node.tags ?? []).some((t) => String(t).trim().toLowerCase() === "life")) return "life";
  return (node.domain ?? "").trim().toLowerCase() === "media" ? "media" : "code";
}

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

// Edges of the rings as parts of r: outer line, second ring, third ring. A small mark has wider gaps
// than a large one, or the rings run together.
const RINGS_SMALL = [0.86, 0.72, 0.46, 0.34, 0];
const RINGS_LARGE = [0.95, 0.875, 0.665, 0.61, 0.375];
/** Below this radius there is no room for separate rings */
export const RINGS_FROM = 5;

/** The mark of a task: the kind gives the form, the status its rings, a pin the wedge under it. */
export function markLayers(kind: Kind, status: string, hasPin: boolean, r: number): Layer[] {
  const { mark, group } = metaOf(status);
  if (mark === "cross") {
    const c = n(r * 0.72);
    return [{ d: `M-${c} -${c}L${c} ${c}M${c} -${c}L-${c} ${c}`, stroke: ASH, width: 1.1 }];
  }
  const line = Math.max(0.9, r * 0.055);
  const main = mark === "main";
  const out: Layer[] = [];
  if (hasPin) {
    // The wedge starts inside the form and the form is laid over it: the joint follows any outline
    const [w, tip] = [n(r * 0.62), n(r * 2.05)];
    out.push({ d: `M-${w} ${n(r * 0.45)}H${w}L0 ${tip}Z`, fill: main ? DARK : WHITE });
  }
  if (main) return [...out, { d: formPath(kind, r), fill: DARK }];
  if (mark === "waits") return [...out, { d: formPath(kind, r), fill: GROUND, stroke: WHITE, width: line, dash: [2, 1.8] }];
  if (mark === "open") return [...out, { d: formPath(kind, r - line / 2), fill: GROUND, stroke: WHITE, width: line }];

  const second = group === "alert" ? ALERT : WHITE;
  const ring = (k: number, fill: string) => out.push({ d: formPath(kind, r * k), fill });
  if (r < RINGS_FROM) {
    ring(1, second);
    ring(mark === "third" ? 0.3 : 0.56, GROUND);
    return out;
  }
  const t = Math.min(1, (r - RINGS_FROM) / 9);
  const k = RINGS_SMALL.map((v, i) => v + (RINGS_LARGE[i] - v) * t);
  ring(1, WHITE);
  ring(k[0], GROUND);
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

const paths = new Map<string, Path2D>();

function pathOf(d: string): Path2D {
  let p = paths.get(d);
  if (!p) paths.set(d, (p = new Path2D(d)));
  return p;
}

/**
 * A line around a task in the form of its kind: children, a side relation, live work.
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
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(r, r);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width / r;
  ctx.setLineDash(dash.map((v) => v / r));
  ctx.stroke(pathOf(formPath(kind, 1)));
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
