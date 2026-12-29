/**
 * Unified screen-space hit-testing engine for THALAMUS canvas nodes.
 *
 * Guarantees hover == click parity using the exact animated screen positions
 * rendered in the current frame:
 *  1. Painter's-order priority for foreground rect targets (active beacon pills,
 *     Streets preview cards, time-capsule pills).
 *  2. Bounded adaptive hit radii: gentle Fitts cushion in sparse space, tight
 *     clamping in dense clusters so targets never over-inflate or steal neighbors.
 *  3. Foreground visual-core precedence: a brighter active/open node drawn on
 *     top of a dim finished dot 1-2 px underneath wins inside its own visual
 *     core, while yielding cleanly outside its core to nearer neighbors.
 *  4. Gentle hover hysteresis + pointer-down target lock so micro-jitter
 *     (<= 3 px) during a trackpad tap never flips the clicked node away from
 *     the hover preview shown to the user.
 */

export type RectNodeHit = {
  id: string;
  kind: "rect";
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Higher priority wins on overlap (beacon pill = 3, Streets card = 2, capsule = 1). */
  priority: number;
};

export type CircleNodeHit = {
  id: string;
  kind: "circle";
  sx: number;
  sy: number;
  /** Actual rendered glyph radius in screen px (Math.max(coreR, ringR)). */
  visualR: number;
  /** Base target radius before density-bounded adaptation. */
  hitR: number;
  /**
   * Visual salience tier aligned with canvas painter's order:
   *   4 = focused / selected / search hit
   *   3 = active live agent (claimed / in_progress breathing beacon)
   *   2 = open / pending / alert / pinned
   *   1 = finished (done / closed)
   *   0 = dimmed background
   */
  layer: number;
};

export type NodeHit = RectNodeHit | CircleNodeHit;

export type IndexedCircleHit = CircleNodeHit & {
  /** Insertion order (higher = drawn later / visually on top). */
  order: number;
  /** Guaranteed inner capture radius matching the visible mark. */
  coreCaptureR: number;
  /** Density-bounded outer hit radius (never over-inflated in dense clusters). */
  effectiveR: number;
  /** Distance to nearest same-or-higher-layer peer in screen px (Infinity if none). */
  nearestPeerDist: number;
};

export type IndexedRectHit = RectNodeHit & {
  order: number;
};

export type HitIndex = {
  rects: IndexedRectHit[];
  circles: IndexedCircleHit[];
  byIdRects: Map<string, IndexedRectHit[]>;
  byIdCircle: Map<string, IndexedCircleHit>;
};

export const HIT_LAYER = {
  DIM: 0,
  DONE: 1,
  OPEN: 2,
  ACTIVE: 3,
  FOCUS: 4,
} as const;

export const RECT_PRIORITY = {
  CAPSULE: 1,
  CARD: 2,
  BEACON: 3,
} as const;

const GRID_CELL = 32;
const HOVER_HYSTERESIS_PX = 1.5;
const PRESS_LOCK_GRACE_PX = 3.2;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function coreCaptureRadiusOf(c: CircleNodeHit): number {
  if (c.layer >= HIT_LAYER.ACTIVE) {
    return clamp(Math.max(4.8, c.visualR + 1.2), 4.8, 9.0);
  }
  if (c.layer >= HIT_LAYER.OPEN) {
    return clamp(Math.max(4.2, c.visualR + 0.8), 4.2, 8.2);
  }
  return clamp(Math.max(3.5, c.visualR + 0.5), 3.5, 7.5);
}

/**
 * Builds a per-frame hit index with spatial-grid nearest-peer spacing and
 * bounded adaptive circle radii. O(N) expected time for typical canvas scenes.
 */
export function buildHitIndex(hits: readonly NodeHit[]): HitIndex {
  const rects: IndexedRectHit[] = [];
  const rawCircles: { hit: CircleNodeHit; order: number }[] = [];

  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (h.kind === "rect") {
      rects.push({ ...h, order: i });
    } else {
      rawCircles.push({ hit: h, order: i });
    }
  }

  // Spatial hash for fast local neighbor spacing lookup (within +-1 cell = up to 64 px).
  const grid = new Map<string, number[]>();
  const keyOf = (cx: number, cy: number) => `${cx},${cy}`;
  for (let i = 0; i < rawCircles.length; i++) {
    const { sx, sy } = rawCircles[i].hit;
    const cx = Math.floor(sx / GRID_CELL);
    const cy = Math.floor(sy / GRID_CELL);
    const k = keyOf(cx, cy);
    let bucket = grid.get(k);
    if (!bucket) {
      bucket = [];
      grid.set(k, bucket);
    }
    bucket.push(i);
  }

  const circles: IndexedCircleHit[] = new Array(rawCircles.length);
  const byIdCircle = new Map<string, IndexedCircleHit>();
  const byIdRects = new Map<string, IndexedRectHit[]>();

  for (const r of rects) {
    let list = byIdRects.get(r.id);
    if (!list) {
      list = [];
      byIdRects.set(r.id, list);
    }
    list.push(r);
  }

  for (let i = 0; i < rawCircles.length; i++) {
    const { hit: c, order } = rawCircles[i];
    const cx = Math.floor(c.sx / GRID_CELL);
    const cy = Math.floor(c.sy / GRID_CELL);

    let nearestPeerDist = Infinity;
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const bucket = grid.get(keyOf(gx, gy));
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const j = bucket[k];
          if (j === i) continue;
          const other = rawCircles[j].hit;
          if (other.id === c.id) continue;
          // Only same-or-higher salience peers crowd this node's outer hit radius;
          // a dimmed done dot hidden underneath an active beacon must not shrink the beacon.
          if (other.layer < c.layer) continue;
          const d = Math.hypot(other.sx - c.sx, other.sy - c.sy);
          if (d < nearestPeerDist) nearestPeerDist = d;
        }
      }
    }

    const coreCaptureR = coreCaptureRadiusOf(c);
    // Bounded sparse ceiling: comfortable Fitts cushion (up to 15 px for small leaves,
    // up to 26 px for large hub rings), never bloated.
    const maxAdaptiveR = clamp(Math.max(c.hitR, Math.min(15, c.visualR + 7.5)), coreCaptureR, 26);
    const densityBound = Number.isFinite(nearestPeerDist) ? nearestPeerDist * 0.62 : maxAdaptiveR;
    const minVisualBound = Math.min(26, Math.max(coreCaptureR, c.visualR + 1.2));
    const effectiveR = clamp(densityBound, minVisualBound, maxAdaptiveR);

    const indexed: IndexedCircleHit = {
      ...c,
      order,
      coreCaptureR,
      effectiveR,
      nearestPeerDist,
    };
    circles[i] = indexed;
    byIdCircle.set(c.id, indexed);
  }

  return { rects, circles, byIdRects, byIdCircle };
}

function pointInRect(sx: number, sy: number, r: RectNodeHit, pad = 0): boolean {
  return sx >= r.x0 - pad && sx <= r.x1 + pad && sy >= r.y0 - pad && sy <= r.y1 + pad;
}

/**
 * Checks whether (sx, sy) is inside a specific node's rendered hit target
 * (either any of its rect targets or its bounded circle target), optionally
 * padded by a small grace margin for click-commit parity.
 */
export function isPointOnTarget(
  index: HitIndex,
  id: string,
  sx: number,
  sy: number,
  gracePx = 0,
): boolean {
  const rects = index.byIdRects.get(id);
  if (rects) {
    for (let i = 0; i < rects.length; i++) {
      if (pointInRect(sx, sy, rects[i], gracePx)) return true;
    }
  }
  const c = index.byIdCircle.get(id);
  if (c) {
    const d = Math.hypot(sx - c.sx, sy - c.sy);
    if (d <= c.effectiveR + gracePx) return true;
  }
  return false;
}

/**
 * Unified screen hit-test used by both hover and click.
 *
 * Resolution order:
 *  1. Foreground rect hits (highest priority, breaking ties by topmost painter order).
 *  2. Circle hits within each node's bounded `effectiveR`:
 *     - Direct visual-core hits (`d <= coreCaptureR`) beat outer-cushion hits.
 *     - Among direct visual-core hits, higher visual salience layer wins (so an
 *       active glowing beacon drawn on top of a dim done dot 1.4 px underneath
 *       always wins inside its mark, while yielding cleanly once the cursor
 *       moves onto a distinct neighbor outside its core).
 *     - Within the same tier, nearest center wins (with a small bounded
 *       hysteresis bias for the currently hovered id to avoid border flicker).
 */
export function queryNodeHit(
  index: HitIndex,
  sx: number,
  sy: number,
  opts?: { hoveredId?: string | null },
): string | null {
  const hoveredId = opts?.hoveredId ?? null;

  // 1. Check rects: highest priority wins; on tie, last drawn (topmost) wins.
  let bestRect: IndexedRectHit | null = null;
  for (let i = index.rects.length - 1; i >= 0; i--) {
    const r = index.rects[i];
    if (!pointInRect(sx, sy, r)) continue;
    if (!bestRect || r.priority > bestRect.priority) {
      bestRect = r;
    }
  }
  if (bestRect && bestRect.priority >= RECT_PRIORITY.CARD) {
    return bestRect.id;
  }

  // 2. Check circle hits within bounded effectiveR (with tiny hover hysteresis).
  let bestCircle: IndexedCircleHit | null = null;
  let bestCore = false;
  let bestLayer = -1;
  let bestEffDist = Infinity;

  for (let i = 0; i < index.circles.length; i++) {
    const c = index.circles[i];
    const d = Math.hypot(sx - c.sx, sy - c.sy);
    const isHovered = hoveredId !== null && c.id === hoveredId;
    const maxR = isHovered ? c.effectiveR + HOVER_HYSTERESIS_PX : c.effectiveR;
    if (d > maxR) continue;

    const inCore = d <= c.coreCaptureR;
    const effDist = d - (isHovered ? HOVER_HYSTERESIS_PX : 0);

    if (!bestCircle) {
      bestCircle = c;
      bestCore = inCore;
      bestLayer = c.layer;
      bestEffDist = effDist;
      continue;
    }

    // Direct visual-core hit beats non-core outer-cushion hit.
    if (inCore !== bestCore) {
      if (inCore) {
        bestCircle = c;
        bestCore = true;
        bestLayer = c.layer;
        bestEffDist = effDist;
      }
      continue;
    }

    // Inside visual cores, foreground visual salience tier wins (active > open > done > dim).
    if (inCore && c.layer !== bestLayer) {
      if (c.layer > bestLayer) {
        bestCircle = c;
        bestLayer = c.layer;
        bestEffDist = effDist;
      }
      continue;
    }

    // Otherwise nearest effective distance wins (tie-break: higher layer, then topmost order).
    const distDiff = effDist - bestEffDist;
    if (
      distDiff < -1e-4 ||
      (Math.abs(distDiff) <= 1e-4 &&
        (c.layer > bestLayer || (c.layer === bestLayer && c.order > bestCircle.order)))
    ) {
      bestCircle = c;
      bestCore = inCore;
      bestLayer = c.layer;
      bestEffDist = effDist;
    }
  }

  // Lower-priority rects (e.g. time-capsule pill) beat outer-cushion hits and empty space,
  // while yielding to a direct foreground active/focused visual-core hit drawn over them.
  if (bestRect) {
    if (bestCircle && bestCore && bestLayer >= HIT_LAYER.ACTIVE) {
      return bestCircle.id;
    }
    return bestRect.id;
  }

  return bestCircle ? bestCircle.id : null;
}

/**
 * Resolves the intended click target on `pointerdown` to guarantee hover == click parity.
 *
 * If the user is actively seeing a hover preview (`activeHoverId`) and presses down
 * while still within that target's footprint (or within a small trackpad tap jitter
 * grace margin when no higher-priority rect supersedes it), we lock `activeHoverId`
 * so releasing the click after a 1-3 px finger wobble opens the exact node previewed.
 */
export function resolvePressTarget(
  index: HitIndex,
  downX: number,
  downY: number,
  activeHoverId: string | null,
): string | null {
  const fresh = queryNodeHit(index, downX, downY, { hoveredId: activeHoverId });
  if (!activeHoverId || fresh === activeHoverId) {
    return fresh;
  }
  // If a topmost high-priority rect (e.g. another node's beacon pill or Streets card)
  // directly contains the press point, honor that explicit surface.
  if (fresh) {
    const freshRects = index.byIdRects.get(fresh);
    if (
      freshRects &&
      freshRects.some((r) => r.priority >= RECT_PRIORITY.CARD && pointInRect(downX, downY, r))
    ) {
      return fresh;
    }
  }
  // Keep the previewed node locked if the press landed inside its hit target or within
  // the bounded trackpad tap-jitter grace margin of its visual body/rect.
  if (isPointOnTarget(index, activeHoverId, downX, downY, PRESS_LOCK_GRACE_PX)) {
    const hoveredCircle = index.byIdCircle.get(activeHoverId);
    const freshCircle = fresh ? index.byIdCircle.get(fresh) : undefined;
    // Never hold a stale background hover if the press landed dead-center on a higher-layer node.
    if (
      hoveredCircle &&
      freshCircle &&
      freshCircle.layer > hoveredCircle.layer &&
      Math.hypot(downX - freshCircle.sx, downY - freshCircle.sy) <= freshCircle.coreCaptureR
    ) {
      return fresh;
    }
    return activeHoverId;
  }
  return fresh;
}
