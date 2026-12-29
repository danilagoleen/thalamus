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
