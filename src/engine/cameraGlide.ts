/**
 * Camera math for THALAMUS:
 *  - Asymmetric safe-box framing (`computeFramedCamera`) so framed branches clear the Top HUD,
 *    Focused Breadcrumb Rail, Canopy Header, left Time Ruler, and bottom Horizon Rail.
 *  - Screen-monotonic log-scale camera glide (`stepCameraGlide`) that strictly decreases BOTH
 *    world-space error and screen-pixel error on every frame for zoom-in, zoom-out, and pan
 *    (eliminates the van Wijk & Nuij mid-flight overshoot / dive).
 */

export type Camera = {
  x: number; // world X at viewport center
  y: number; // world Y at viewport center
  zoom: number; // isotropic horizontal zoom
  yStretch: number; // independent Y time-axis scale multiplier
};

export const RULER_W = 64;
export const MIN_ZOOM = 0.04;
export const MAX_ZOOM = 5.0;
export const MIN_YSTRETCH = 0.18;
export const MAX_YSTRETCH = 12.0;
export const Y_ZOOM_EXP = 0.52;

/** Asymmetric screen-pixel margins around focused branches. */
export const FRAME_TOP_SAFE_PX = 148; // Top HUD (44) + Breadcrumb Rail (82) + Canopy Header + breathing room
export const FRAME_BOT_SAFE_PX = 76; // Bottom Horizon Rail (36) + root label & breathing room
export const FRAME_LEFT_PAD_PX = 64; // Extra padding right of RULER_W
export const FRAME_RIGHT_PAD_PX = 96; // Room for right-aligned node titles

export function yScaleOf(cam: Camera): number {
  return Math.pow(Math.max(MIN_ZOOM, cam.zoom), Y_ZOOM_EXP) * cam.yStretch;
}

export function worldToScreenX(wx: number, cam: Camera, w: number): number {
  return (wx - cam.x) * cam.zoom + (w + RULER_W) / 2;
}

export function worldToScreenY(wy: number, cam: Camera, h: number): number {
  return (wy - cam.y) * yScaleOf(cam) + h / 2;
}

export type Bounds2D = {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
};

/**
 * Compute target camera framing `bounds` cleanly inside the asymmetric safe viewport box.
 * If vertical fit would clamp `yStretch` at `MIN_YSTRETCH`, reduces `zoom` enough to keep the
 * full vertical height inside `[safeTop, safeBot]` without clipping the top canopy header.
 */
export function computeFramedCamera(
  bounds: Bounds2D,
  viewportW: number,
  viewportH: number,
  minZoom = MIN_ZOOM,
  maxZoom = 1.05,
  maxYStretch = 3.8,
): Camera {
  const safeLeft = RULER_W + FRAME_LEFT_PAD_PX;
  const safeRight = Math.max(safeLeft + 240, viewportW - FRAME_RIGHT_PAD_PX);
  const safeTop = Math.min(FRAME_TOP_SAFE_PX, Math.max(72, viewportH * 0.24));
  const safeBot = Math.max(safeTop + 180, viewportH - FRAME_BOT_SAFE_PX);

  const usableW = Math.max(240, safeRight - safeLeft);
  const usableH = Math.max(180, safeBot - safeTop);

  const spanX = Math.max(260, bounds.maxX - bounds.minX);
  const spanY = Math.max(160, bounds.maxY - bounds.minY);

  const zoomFromX = Math.max(minZoom, Math.min(maxZoom, usableW / spanX));
  // If even MIN_YSTRETCH cannot fit spanY at zoomFromX, back zoom out smoothly so top/bottom never clip.
  const zoomLimitForY = Math.pow(usableH / (spanY * MIN_YSTRETCH), 1 / Y_ZOOM_EXP);
  const zoom = Math.max(MIN_ZOOM, Math.min(zoomFromX, zoomLimitForY));

  const yZoomTerm = Math.pow(zoom, Y_ZOOM_EXP);
  const rawYStretch = usableH / (spanY * yZoomTerm);
  const yStretch = Math.max(MIN_YSTRETCH, Math.min(maxYStretch, rawYStretch));
  const yScale = yZoomTerm * yStretch;

  const targetScreenCenterX = (safeLeft + safeRight) / 2;
  const targetScreenCenterY = (safeTop + safeBot) / 2;
  const midX = (bounds.minX + bounds.maxX) / 2;
  const midY = (bounds.minY + bounds.maxY) / 2;

  return {
    x: midX - (targetScreenCenterX - (viewportW + RULER_W) / 2) / zoom,
    y: midY - (targetScreenCenterY - viewportH / 2) / yScale,
    zoom,
    yStretch,
  };
}

export type FocusPoint2D = { x: number; y: number };

const STREETS_TIER_ZOOM = 1.15;
const STREETS_PREVIEW_ZOOM = 1.85;
const STREETS_COMPACT_MAX_ZOOM = 1.78;
const CITIES_UPPER_ZOOM = 1.12;

/**
 * Smooth, strictly monotonic zoom ceiling by focused branch size:
 *  - Large/medium branches (>= 9 nodes): exact 1.5.1 ceiling (0.96, Cities tier).
 *  - Small branches (1..8 nodes): smoothly scales up to readable Streets scale
 *    (e.g. 2.05 for 1-node singleton, 1.86 for 2-node pair, 1.68 for 3-node branch).
 */
export function branchMaxZoom(nodeCount: number, baseLargeMaxZoom = 0.96): number {
  if (nodeCount >= 9) return baseLargeMaxZoom;
  const n = Math.max(1, nodeCount);
  const boost = 1.09 * Math.pow((9 - n) / 8, 1.45);
  return +(baseLargeMaxZoom + boost).toFixed(3);
}

function streetsCardsCollide(
  points: readonly FocusPoint2D[],
  zoom: number,
  yScale: number,
): boolean {
  if (zoom < STREETS_TIER_ZOOM || points.length <= 1) return false;
  const cw = zoom >= STREETS_PREVIEW_ZOOM ? 222 : 178;
  const ch = zoom >= STREETS_PREVIEW_ZOOM ? 58 : 40;
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      if (
        Math.abs((points[i].x - points[j].x) * zoom) < cw + 6 &&
        Math.abs((points[i].y - points[j].y) * yScale) < ch + 6
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Adaptive focus framing for a clicked/focused branch bloom.
 *
 * - For medium & large branches (>= 9 nodes): identical to `computeFramedCamera`
 *   (zero regression on accepted 1.5.1 large-branch framing).
 * - For small branches & singletons (1..8 nodes): smoothly scales zoom and vertical
 *   separation so active nodes read clearly inside the asymmetric safe-box while
 *   explicitly reserving Streets glass-card footprints and stepping cleanly down
 *   (preview 222x58 -> compact 178x40 -> crisp upper Cities 1.12) whenever cards
 *   would collide.
 */
export function computeFocusCamera(
  bounds: Bounds2D,
  points: readonly FocusPoint2D[],
  viewportW: number,
  viewportH: number,
  minZoom = 0.36,
  baseLargeMaxZoom = 0.96,
): Camera {
  const n = Math.max(1, points.length);
  if (n >= 9) {
    return computeFramedCamera(bounds, viewportW, viewportH, minZoom, baseLargeMaxZoom, 3.8);
  }

  const safeLeft = RULER_W + FRAME_LEFT_PAD_PX;
  const safeRight = Math.max(safeLeft + 240, viewportW - FRAME_RIGHT_PAD_PX);
  const safeTop = Math.min(FRAME_TOP_SAFE_PX, Math.max(72, viewportH * 0.24));
  const safeBot = Math.max(safeTop + 180, viewportH - FRAME_BOT_SAFE_PX);

  const usableW = Math.max(240, safeRight - safeLeft);
  const usableH = Math.max(180, safeBot - safeTop);

  const rawW = Math.max(0, bounds.maxX - bounds.minX);
  const rawH = Math.max(0, bounds.maxY - bounds.minY);
  const smallT = (9 - n) / 8; // 1.0 at n=1, 0.125 at n=8
  const minSpanX = 260 - 110 * smallT;
  const minSpanY = 160 - 134 * smallT;
  const maxYStretch = 3.8 + 3.0 * Math.pow(smallT, 1.2);

  const solveAtCap = (capZoom: number): Camera => {
    const cardPadX = capZoom >= STREETS_PREVIEW_ZOOM ? 236 : capZoom >= STREETS_TIER_ZOOM ? 190 : 0;
    const cardPadY = capZoom >= STREETS_PREVIEW_ZOOM ? 68 : capZoom >= STREETS_TIER_ZOOM ? 48 : 0;
    const effW = Math.max(240, usableW - cardPadX);
    const effH = Math.max(180, usableH - cardPadY);
    // Avoid over-stretching a 2-node vertical Order chain to opposite edges of the viewport.
    const desiredH = n >= 8 ? effH : Math.min(effH, 160 + n * 52);

    const spanX = Math.max(minSpanX, rawW);
    const spanY = Math.max(minSpanY, rawH);

    const zoomFromX = Math.max(minZoom, Math.min(capZoom, effW / spanX));
    const zoomLimitForY = Math.pow(effH / (spanY * MIN_YSTRETCH), 1 / Y_ZOOM_EXP);
    const zoom = Math.max(MIN_ZOOM, Math.min(zoomFromX, zoomLimitForY));

    const yZoomTerm = Math.pow(zoom, Y_ZOOM_EXP);
    const rawYStretch = desiredH / (spanY * yZoomTerm);
    const yStretch = Math.max(MIN_YSTRETCH, Math.min(maxYStretch, rawYStretch));
    const yScale = yZoomTerm * yStretch;

    const targetScreenCenterX = (safeLeft + safeRight) / 2;
    const targetScreenCenterY = (safeTop + safeBot) / 2;
    const midX = (bounds.minX + bounds.maxX) / 2;
    const midY = (bounds.minY + bounds.maxY) / 2;

    return {
      x: midX - (targetScreenCenterX - (viewportW + RULER_W) / 2) / zoom,
      y: midY - (targetScreenCenterY - viewportH / 2) / yScale,
      zoom,
      yStretch,
    };
  };

  const targetCap = branchMaxZoom(n, baseLargeMaxZoom);
  let cam = solveAtCap(targetCap);
  if (cam.zoom >= STREETS_PREVIEW_ZOOM && streetsCardsCollide(points, cam.zoom, yScaleOf(cam))) {
    cam = solveAtCap(Math.min(targetCap, STREETS_COMPACT_MAX_ZOOM));
  }
  if (cam.zoom >= STREETS_TIER_ZOOM && streetsCardsCollide(points, cam.zoom, yScaleOf(cam))) {
    cam = solveAtCap(Math.min(targetCap, CITIES_UPPER_ZOOM));
  }
  return cam;
}

/**
 * Advance `cur` smoothly toward `target` over `dt` seconds.
 *
 * Guarantees BOTH world-space error (`|target.x - x|`, `|target.y - y|`) AND screen-space error
 * (`|(target.x - x) * zoom|`, `|(target.y - y) * yScale|`) decay strictly monotonically on every
 * frame — whether zooming in, zooming out, panning, or changing aspect ratio.
 */
export function stepCameraGlide(
  cur: Camera,
  target: Camera,
  dt: number,
  rate = 3.2,
): { cam: Camera; done: boolean } {
  const k = 1 - Math.exp(-dt * rate);

  const curZoom = Math.max(MIN_ZOOM, cur.zoom);
  const tgtZoom = Math.max(MIN_ZOOM, target.zoom);
  const nextZoom = curZoom * Math.pow(tgtZoom / curZoom, k);

  const curYScale = yScaleOf(cur);
  const tgtYScale = yScaleOf(target);
  const nextYScale = curYScale * Math.pow(tgtYScale / curYScale, k);
  const nextYStretch = Math.max(
    MIN_YSTRETCH,
    Math.min(MAX_YSTRETCH, nextYScale / Math.pow(Math.max(MIN_ZOOM, nextZoom), Y_ZOOM_EXP)),
  );

  // Zoom-in: decay screen-pixel error by (1 - k) so target never shoots off-screen mid-flight.
  // Zoom-out: decay world error by (1 - k), which also shrinks screen error even faster as scale drops.
  const nextX =
    nextZoom >= curZoom
      ? target.x - ((target.x - cur.x) * curZoom * (1 - k)) / nextZoom
      : cur.x + (target.x - cur.x) * k;

  const nextY =
    nextYScale >= curYScale
      ? target.y - ((target.y - cur.y) * curYScale * (1 - k)) / nextYScale
      : cur.y + (target.y - cur.y) * k;

  const done =
    Math.abs(target.x - nextX) < 0.45 &&
    Math.abs(target.y - nextY) < 0.45 &&
    Math.abs(target.zoom - nextZoom) < 0.003 &&
    Math.abs(target.yStretch - nextYStretch) < 0.003;

  if (done) {
    return { cam: { ...target }, done: true };
  }
  return {
    cam: { x: nextX, y: nextY, zoom: nextZoom, yStretch: nextYStretch },
    done: false,
  };
}

/**
 * Manual wheel / 2-finger pinch zoom step anchored strictly at screen point `(sx, sy)`.
 *
 * - `stretchOnly === true` (`Shift+wheel` or wheel over left Time Ruler `sx < RULER_W`):
 *   adjusts `yStretch` independently without modifying `zoom` or `x`.
 * - `stretchOnly === false` (normal wheel or macOS trackpad 2-finger pinch):
 *   scales both X (`zoom`) and Y (`yScale = zoom^Y_ZOOM_EXP * yStretch`) isotropically (1:1)
 *   by adjusting `yStretch` by `(nextZoom / curZoom)^(1 - Y_ZOOM_EXP)` clamped within
 *   `[MIN_YSTRETCH, MAX_YSTRETCH]`, keeping the world point under `(sx, sy)` pixel-locked.
 */
export function stepWheelZoom(
  cam: Camera,
  sx: number,
  sy: number,
  viewportW: number,
  viewportH: number,
  factor: number,
  stretchOnly: boolean,
): Camera {
  if (stretchOnly) {
    const wy = (sy - viewportH / 2) / yScaleOf(cam) + cam.y;
    const nextStretch = Math.max(MIN_YSTRETCH, Math.min(MAX_YSTRETCH, cam.yStretch * factor));
    const nextCam: Camera = { ...cam, yStretch: nextStretch };
    nextCam.y = wy - (sy - viewportH / 2) / yScaleOf(nextCam);
    return nextCam;
  }

  const curZoom = Math.max(MIN_ZOOM, cam.zoom);
  const wx = (sx - (viewportW + RULER_W) / 2) / curZoom + cam.x;
  const wy = (sy - viewportH / 2) / yScaleOf(cam) + cam.y;

  const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, curZoom * factor));
  const actualRatio = nextZoom / curZoom;
  const nextYStretch = Math.max(
    MIN_YSTRETCH,
    Math.min(MAX_YSTRETCH, cam.yStretch * Math.pow(actualRatio, 1 - Y_ZOOM_EXP)),
  );
  const nextCam: Camera = {
    x: cam.x,
    y: cam.y,
    zoom: nextZoom,
    yStretch: nextYStretch,
  };
  nextCam.x = wx - (sx - (viewportW + RULER_W) / 2) / nextCam.zoom;
  nextCam.y = wy - (sy - viewportH / 2) / yScaleOf(nextCam);
  return nextCam;
}

/**
 * Zoom threshold at or below which a focus-suspended opened project canopy smoothly
 * resumes unfolding when the user manually zooms out (or returns toward overview).
 *
 * Stays strictly below the focused branch zoom (`suspendedAtZoom * 0.72` unless already
 * near overview) so clearing focus via empty-click never triggers a sideways jump while
 * zoomed in, and strictly above `overviewZoom` (`>= overviewZoom * 1.12`) so zooming out
 * to overview reliably re-unfolds the persisted project canopy.
 */
export function canopyResumeZoom(overviewZoom: number, suspendedAtZoom: number): number {
  return Math.max(overviewZoom * 1.12, Math.min(overviewZoom * 2.0, suspendedAtZoom * 0.72));
}
