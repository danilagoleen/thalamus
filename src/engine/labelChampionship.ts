/**
 * VETKA 3D UI Label Championship & Adaptive Foveated LOD — ported to 2D Canvas.
 *
 * Based on VETKA `client/src/utils/labelScoring.ts` (Phase 113.3/113.4) and
 * `client/src/utils/lod.ts` (Phase 112.6-112.8):
 * 1. Hard Chain Gate: single-child path segments (`directChildrenCount <= 1`) score 0 at overview.
 * 2. Inverse-Density Google Maps Cap: more visible nodes => fewer labels (calm 6-9 overview -> 18-24 close).
 * 3. Score Hysteresis (+10% challenger threshold, 0.90x decay): zero label popping during pan/zoom.
 * 4. Adaptive Foveated Spot: smoothstep falloff from viewport center (1.0) to periphery (0.0).
 * 5. Screen-space AABB collision guard: winning labels never collide.
 */

export type LabelCandidate = {
  id: string;
  sx: number; // screen X (px)
  sy: number; // screen Y (px)
  width: number; // estimated label box width (px)
  height: number; // estimated label box height (px)
  directChildrenCount: number;
  subtreeSize: number;
  priority?: number;
  hasPin?: boolean;
  isActiveAgent?: boolean;
  isAlert?: boolean;
  isProjectLandmark?: boolean;
  isFocused?: boolean;
  isHovered?: boolean;
};

export type LabelHysteresisState = {
  visibleIds: Set<string>;
  scores: Map<string, number>;
};

export function createLabelHysteresisState(): LabelHysteresisState {
  return {
    visibleIds: new Set(),
    scores: new Map(),
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * VETKA Adaptive Foveated Spot (`lod.ts`):
 * Returns 1.0 at viewport center, smoothly falling off to 0.0 at/beyond `spotRadius`.
 */
export function foveatedFactor(
  sx: number,
  sy: number,
  vw: number,
  vh: number,
  spotRadius = 0.85,
): number {
  if (vw <= 0 || vh <= 0) return 1;
  const nx = (sx - vw * 0.5) / (vw * 0.5);
  const ny = (sy - vh * 0.5) / (vh * 0.5);
  const dist = Math.hypot(nx, ny);
  return 1 - smoothstep(spotRadius * 0.35, Math.max(spotRadius, 0.4), dist);
}

/**
 * VETKA Inverse-Density Google Maps Cap (`selectTopLabels`):
 * Higher visible node count REDUCES label budget so overview remains calm and uncluttered,
 * while zooming into a dense neighborhood progressively opens up more labels.
 */
export function adaptiveLabelCap(zoom: number, visibleNodeCount: number): number {
  const zNorm = clamp(zoom * 2.4, 0.5, 8.0);
  const densityPenalty = Math.floor(Math.log2(Math.max(1, visibleNodeCount / 50)));
  const raw = Math.floor(zNorm * zNorm * 0.25) - densityPenalty + 6;
  return clamp(raw, 6, 24);
}

/**
 * Score a candidate label using VETKA's Hard Chain Gate + structural mass + foveated weight.
 */
export function computeLabelScore(
  c: LabelCandidate,
  opts: { zoom: number; vw: number; vh: number },
): number {
  const { zoom, vw, vh } = opts;

  // Guaranteed top tier: Project territory landmarks
  if (c.isProjectLandmark) {
    return 1000 + Math.log2(Math.max(1, c.subtreeSize) + 1) * 24;
  }

  // Immediate interactive priority: hovered or explicitly focused node
  if (c.isHovered) return 900;
  if (c.isFocused) return 850 + Math.log2(Math.max(1, c.subtreeSize) + 1) * 10;

  // Hard Chain Gate (VETKA Phase 113.4): single-child linear chain nodes score 0 outside close Streets zoom
  const isSpecial = Boolean(c.hasPin || c.isActiveAgent || c.isAlert);
  if (zoom < 1.1 && c.directChildrenCount <= 1 && !isSpecial) {
    return 0;
  }

  const fovea = foveatedFactor(c.sx, c.sy, vw, vh);
  let base =
    Math.log2(Math.max(1, c.subtreeSize) + 1) * 18 +
    Math.sqrt(Math.max(0, c.directChildrenCount)) * 15;

  if (c.isActiveAgent) base += 180;
  if (c.isAlert) base += 135;
  if (c.hasPin) base += 95;
  if ((c.priority ?? 3) <= 1) base += 32;

  return base * (0.45 + 0.55 * fovea);
}

/**
 * VETKA Score Hysteresis (`applyHysteresis`):
 * Previously visible labels retain slight momentum (`* 0.90` floor and `+10%` challenger margin)
 * so text never flickers during gentle pan/zoom.
 */
export function applyHysteresis(
  id: string,
  newScore: number,
  state: LabelHysteresisState,
  threshold = 0.1,
  decay = 0.9,
): number {
  if (newScore <= 0) return 0;
  const prev = state.scores.get(id);
  if (prev === undefined || !state.visibleIds.has(id)) {
    return newScore;
  }
  if (newScore > prev * (1 + threshold)) {
    return newScore;
  }
  return Math.max(prev * decay, newScore);
}

type Box = { x0: number; y0: number; x1: number; y1: number };

function overlaps(a: Box, b: Box, pad = 4): boolean {
  return !(a.x1 + pad < b.x0 || b.x1 + pad < a.x0 || a.y1 + pad < b.y0 || b.y1 + pad < a.y0);
}

/**
 * Run full Label Championship for the current frame.
 * Project landmarks are scored independently of the task-label cap so territory titles
 * are always legible and never buried by node pills.
 */
export function runLabelChampionship(
  candidates: LabelCandidate[],
  opts: {
    zoom: number;
    vw: number;
    vh: number;
    visibleNodeCount: number;
    hysteresis?: LabelHysteresisState;
    maxTaskLabelsOverride?: number;
  },
): { winners: LabelCandidate[]; cap: number } {
  const { zoom, vw, vh, visibleNodeCount, hysteresis } = opts;
  const cap = opts.maxTaskLabelsOverride ?? adaptiveLabelCap(zoom, visibleNodeCount);

  const scored: { c: LabelCandidate; score: number }[] = [];
  for (const c of candidates) {
    // Reject far offscreen candidates early
    if (c.sx < -160 || c.sx > vw + 160 || c.sy < -80 || c.sy > vh + 80) continue;
    const raw = computeLabelScore(c, { zoom, vw, vh });
    if (raw <= 0) continue;
    const eff = hysteresis ? applyHysteresis(c.id, raw, hysteresis) : raw;
    scored.push({ c, score: eff });
  }

  scored.sort((a, b) => b.score - a.score || a.c.id.localeCompare(b.c.id));

  const placedBoxes: Box[] = [];
  const winners: LabelCandidate[] = [];
  let taskLabelsUsed = 0;

  for (const { c } of scored) {
    const isLandmark = Boolean(c.isProjectLandmark);
    const isInteractive = Boolean(c.isHovered || c.isFocused);
    if (!isLandmark && !isInteractive && taskLabelsUsed >= cap) {
      continue;
    }

    const box: Box = {
      x0: c.sx - c.width * 0.5,
      y0: c.sy - c.height * 0.5,
      x1: c.sx + c.width * 0.5,
      y1: c.sy + c.height * 0.5,
    };

    // Hovered label always wins; others respect AABB anti-collision
    if (!c.isHovered && placedBoxes.some((b) => overlaps(b, box))) {
      continue;
    }

    placedBoxes.push(box);
    winners.push(c);
    if (!isLandmark) taskLabelsUsed++;
  }

  if (hysteresis) {
    const nextVisible = new Set<string>(winners.map((w) => w.id));
    const nextScores = new Map<string, number>();
    for (const { c, score } of scored) {
      if (nextVisible.has(c.id)) {
        nextScores.set(c.id, score);
      }
    }
    hysteresis.visibleIds = nextVisible;
    hysteresis.scores = nextScores;
  }

  return { winners, cap };
}
