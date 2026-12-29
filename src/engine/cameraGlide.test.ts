import { describe, expect, it } from "vitest";
import {
  branchMaxZoom,
  canopyResumeZoom,
  computeFocusCamera,
  computeFramedCamera,
  FRAME_BOT_SAFE_PX,
  FRAME_LEFT_PAD_PX,
  FRAME_RIGHT_PAD_PX,
  FRAME_TOP_SAFE_PX,
  MAX_ZOOM,
  MIN_ZOOM,
  RULER_W,
  stepCameraGlide,
  stepWheelZoom,
  worldToScreenX,
  worldToScreenY,
  yScaleOf,
  type Camera,
} from "./cameraGlide";

describe("cameraGlide: screen-monotonic log-scale glide (zero dive / overshoot)", () => {
  const trajectories: { name: string; start: Camera; target: Camera }[] = [
    {
      name: "12x zoom-in from far overview into right-hand HARNESS branch",
      start: { x: 11200, y: -6200, zoom: 0.055, yStretch: 0.55 },
      target: { x: 18269, y: -7690, zoom: 0.66, yStretch: 1.45 },
    },
    {
      name: "25x deep zoom-in with vertical stretch decrease",
      start: { x: 4000, y: -1200, zoom: 0.045, yStretch: 2.2 },
      target: { x: 19500, y: -7800, zoom: 1.12, yStretch: 0.35 },
    },
    {
      name: "12x zoom-out back from focused branch to overview",
      start: { x: 18269, y: -7690, zoom: 0.66, yStretch: 1.45 },
      target: { x: 11200, y: -6200, zoom: 0.055, yStretch: 0.55 },
    },
    {
      name: "pure horizontal & vertical pan at constant zoom",
      start: { x: 5000, y: -2000, zoom: 0.8, yStretch: 1.0 },
      target: { x: 9500, y: -4800, zoom: 0.8, yStretch: 1.0 },
    },
  ];

  for (const { name, start, target } of trajectories) {
    it(`strictly shrinks both world and screen error on every frame: ${name}`, () => {
      let cur: Camera = { ...start };
      let prevWorldErrX = Math.abs(target.x - cur.x);
      let prevWorldErrY = Math.abs(target.y - cur.y);
      let prevScreenErrX = prevWorldErrX * cur.zoom;
      let prevScreenErrY = prevWorldErrY * yScaleOf(cur);

      let finished = false;
      for (let frame = 0; frame < 240; frame++) {
        const stepped = stepCameraGlide(cur, target, 1 / 60, 3.2);
        cur = stepped.cam;
        const worldErrX = Math.abs(target.x - cur.x);
        const worldErrY = Math.abs(target.y - cur.y);
        const screenErrX = worldErrX * cur.zoom;
        const screenErrY = worldErrY * yScaleOf(cur);

        expect(worldErrX).toBeLessThanOrEqual(prevWorldErrX + 1e-6);
        expect(worldErrY).toBeLessThanOrEqual(prevWorldErrY + 1e-6);
        expect(screenErrX).toBeLessThanOrEqual(prevScreenErrX + 1e-6);
        expect(screenErrY).toBeLessThanOrEqual(prevScreenErrY + 1e-6);

        prevWorldErrX = worldErrX;
        prevWorldErrY = worldErrY;
        prevScreenErrX = screenErrX;
        prevScreenErrY = screenErrY;
        if (stepped.done) {
          finished = true;
          break;
        }
      }
      expect(finished).toBe(true);
      expect(cur).toEqual(target);
    });
  }
});

describe("computeFramedCamera: asymmetric top-safe clearance without clipping", () => {
  const cases = [
    { name: "HARNESS multi-week branch", bounds: { minX: 17913, maxX: 18641, minY: -7967, maxY: -7468 } },
    { name: "HARNESS wide Order branch", bounds: { minX: 17475, maxX: 19062, minY: -7825, maxY: -7468 } },
    { name: "tall multi-month CUT epic", bounds: { minX: 8200, maxX: 8900, minY: -12400, maxY: -8200 } },
    { name: "compact single-day branch", bounds: { minX: 1200, maxX: 1320, minY: -520, maxY: -490 } },
  ];

  for (const { name, bounds } of cases) {
    it(`keeps full vertical & horizontal bounds inside safe chrome margins (${name})`, () => {
      for (const [w, h] of [
        [1280, 800],
        [1440, 900],
        [1100, 700],
      ]) {
        const cam = computeFramedCamera(bounds, w, h, 0.36, 0.96);
        const topY = worldToScreenY(bounds.minY, cam, h);
        const botY = worldToScreenY(bounds.maxY, cam, h);
        const leftX = worldToScreenX(bounds.minX, cam, w);
        const rightX = worldToScreenX(bounds.maxX, cam, w);

        const safeTop = Math.min(FRAME_TOP_SAFE_PX, Math.max(72, h * 0.24));
        expect(topY).toBeGreaterThanOrEqual(safeTop - 0.5);
        expect(botY).toBeLessThanOrEqual(h - FRAME_BOT_SAFE_PX + 0.5);
        expect(leftX).toBeGreaterThanOrEqual(RULER_W + FRAME_LEFT_PAD_PX - 0.5);
        expect(rightX).toBeLessThanOrEqual(w - FRAME_RIGHT_PAD_PX + 0.5);
      }
    });
  }
});

describe("computeFocusCamera: adaptive small-branch framing vs large-branch preservation", () => {
  it("scales branchMaxZoom smoothly and monotonically from 1-node up to >=9 nodes", () => {
    let prev = Infinity;
    for (let n = 1; n <= 12; n++) {
      const z = branchMaxZoom(n);
      expect(z).toBeLessThanOrEqual(prev);
      prev = z;
    }
    expect(branchMaxZoom(1)).toBeGreaterThanOrEqual(2.0);
    expect(branchMaxZoom(2)).toBeGreaterThanOrEqual(1.85);
    expect(branchMaxZoom(9)).toBe(0.96);
    expect(branchMaxZoom(29)).toBe(0.96);
  });

  it("frames real 2-node Xi branch (52x13) at readable Streets scale without card overlap or safe-box clipping", () => {
    const pts = [
      { x: 18400, y: -7900 },
      { x: 18452, y: -7913 },
    ];
    const bounds = { minX: 18400, maxX: 18452, minY: -7913, maxY: -7900 };
    const cam = computeFocusCamera(bounds, pts, 1280, 800, 0.36, 0.96);

    // Enters full Streets preview tier (> 1.85) with clear vertical card separation (> 58 + 6 px)
    expect(cam.zoom).toBeGreaterThanOrEqual(1.85);
    const dyScreen = Math.abs(worldToScreenY(pts[0].y, cam, 800) - worldToScreenY(pts[1].y, cam, 800));
    expect(dyScreen).toBeGreaterThan(64);

    // Card footprints (222x58) stay strictly inside asymmetric safe-box margins
    for (const p of pts) {
      const sx = worldToScreenX(p.x, cam, 1280);
      const sy = worldToScreenY(p.y, cam, 800);
      expect(sx - 111).toBeGreaterThanOrEqual(RULER_W + FRAME_LEFT_PAD_PX - 1);
      expect(sx + 111).toBeLessThanOrEqual(1280 - FRAME_RIGHT_PAD_PX + 1);
      expect(sy - 29).toBeGreaterThanOrEqual(FRAME_TOP_SAFE_PX - 1);
      expect(sy + 29).toBeLessThanOrEqual(800 - FRAME_BOT_SAFE_PX + 1);
    }

    // Monotonic log-scale glide from far overview (0.045 -> 1.86) never overshoots or dives
    let cur: Camera = { x: 11200, y: -6200, zoom: 0.045, yStretch: 0.55 };
    let prevScreenErrY = Math.abs(cam.y - cur.y) * yScaleOf(cur);
    for (let f = 0; f < 240; f++) {
      const s = stepCameraGlide(cur, cam, 1 / 60, 3.2);
      cur = s.cam;
      const errY = Math.abs(cam.y - cur.y) * yScaleOf(cur);
      expect(errY).toBeLessThanOrEqual(prevScreenErrY + 1e-5);
      prevScreenErrY = errY;
      if (s.done) break;
    }
    expect(cur).toEqual(cam);
  });

  it("steps cleanly down when Streets cards would collide on a tightly packed small cluster", () => {
    const pts = [
      { x: 1000, y: -500 },
      { x: 1015, y: -502 },
      { x: 1030, y: -504 },
      { x: 1045, y: -506 },
    ];
    const bounds = { minX: 1000, maxX: 1045, minY: -506, maxY: -500 };
    const cam = computeFocusCamera(bounds, pts, 1280, 800, 0.36, 0.96);

    // Avoids half-colliding Streets cards by holding crisp upper Cities tier (1.12)
    expect(cam.zoom).toBeLessThan(1.15);
    expect(cam.zoom).toBeGreaterThanOrEqual(1.05);
  });

  it("preserves large-branch (>= 9 nodes) framing bit-for-bit identical to computeFramedCamera", () => {
    const pts = Array.from({ length: 29 }, (_, i) => ({ x: 17913 + i * 25, y: -7967 + i * 17 }));
    const bounds = { minX: 17913, maxX: 18641, minY: -7967, maxY: -7468 };
    const focusCam = computeFocusCamera(bounds, pts, 1280, 800, 0.36, 0.96);
    const legacyCam = computeFramedCamera(bounds, 1280, 800, 0.36, 0.96, 3.8);
    expect(focusCam).toEqual(legacyCam);
  });
});

describe("stepWheelZoom: balanced isotropic pinch-zoom & independent Y-stretch", () => {
  const startCam: Camera = { x: 8400, y: -3200, zoom: 0.1237, yStretch: 0.203 };
  const w = 1440;
  const h = 900;
  const sx = 980;
  const sy = 310;

  it("scales X and Y isotropically (1:1) across 2x and 4x pinch-zoom while keeping cursor anchor pixel-locked", () => {
    const anchorWx = (sx - (w + RULER_W) / 2) / startCam.zoom + startCam.x;
    const anchorWy = (sy - h / 2) / yScaleOf(startCam) + startCam.y;

    // Simulate 20 incremental trackpad pinch frames totaling 2x, then another 20 totaling 4x
    const step2x = Math.pow(2, 1 / 20);
    let cam = { ...startCam };
    for (let i = 0; i < 20; i++) cam = stepWheelZoom(cam, sx, sy, w, h, step2x, false);
    const dx2 = cam.zoom / startCam.zoom;
    const dy2 = yScaleOf(cam) / yScaleOf(startCam);
    expect(dx2).toBeCloseTo(2.0, 5);
    expect(dy2).toBeCloseTo(2.0, 5);
    expect(dx2 / dy2).toBeCloseTo(1.0, 5);
    expect(Math.abs(worldToScreenX(anchorWx, cam, w) - sx)).toBeLessThan(1e-6);
    expect(Math.abs(worldToScreenY(anchorWy, cam, h) - sy)).toBeLessThan(1e-6);

    for (let i = 0; i < 20; i++) cam = stepWheelZoom(cam, sx, sy, w, h, step2x, false);
    const dx4 = cam.zoom / startCam.zoom;
    const dy4 = yScaleOf(cam) / yScaleOf(startCam);
    expect(dx4).toBeCloseTo(4.0, 5);
    expect(dy4).toBeCloseTo(4.0, 5);
    expect(dx4 / dy4).toBeCloseTo(1.0, 5);
    expect(Math.abs(worldToScreenX(anchorWx, cam, w) - sx)).toBeLessThan(1e-6);
    expect(Math.abs(worldToScreenY(anchorWy, cam, h) - sy)).toBeLessThan(1e-6);

    // Exact round-trip reversibility when pinching back out 4x
    for (let i = 0; i < 40; i++) cam = stepWheelZoom(cam, sx, sy, w, h, 1 / step2x, false);
    expect(cam.zoom).toBeCloseTo(startCam.zoom, 5);
    expect(cam.yStretch).toBeCloseTo(startCam.yStretch, 5);
    expect(cam.x).toBeCloseTo(startCam.x, 3);
    expect(cam.y).toBeCloseTo(startCam.y, 3);
  });

  it("keeps Shift+wheel / left-ruler stretchOnly strictly vertical without modifying zoom or X", () => {
    const anchorWy = (sy - h / 2) / yScaleOf(startCam) + startCam.y;
    const stretched = stepWheelZoom(startCam, 28, sy, w, h, 1.75, true);
    expect(stretched.zoom).toBe(startCam.zoom);
    expect(stretched.x).toBe(startCam.x);
    expect(stretched.yStretch).toBeCloseTo(startCam.yStretch * 1.75, 6);
    expect(Math.abs(worldToScreenY(anchorWy, stretched, h) - sy)).toBeLessThan(1e-6);
  });

  it("causes zero phantom yStretch drift when zoom is pinned at MIN_ZOOM or MAX_ZOOM", () => {
    const atMax: Camera = { x: 100, y: -50, zoom: MAX_ZOOM, yStretch: 1.5 };
    const pushedMax = stepWheelZoom(atMax, sx, sy, w, h, 1.4, false);
    expect(pushedMax.zoom).toBe(MAX_ZOOM);
    expect(pushedMax.yStretch).toBe(1.5);

    const atMin: Camera = { x: 100, y: -50, zoom: MIN_ZOOM, yStretch: 0.9 };
    const pushedMin = stepWheelZoom(atMin, sx, sy, w, h, 0.5, false);
    expect(pushedMin.zoom).toBe(MIN_ZOOM);
    expect(pushedMin.yStretch).toBe(0.9);
  });
});

describe("canopyResumeZoom: persistent opened-project canopy suspension threshold", () => {
  it("stays strictly above overviewZoom and strictly below focused branch zoom on both large and small boards", () => {
    // Large live board (overview=0.124, small branch=1.86, wide branch=0.36)
    const rSmall = canopyResumeZoom(0.124, 1.86);
    expect(rSmall).toBeGreaterThan(0.124 * 1.1);
    expect(rSmall).toBeLessThan(1.86);
    expect(rSmall).toBeCloseTo(0.248, 3);

    const rWide = canopyResumeZoom(0.124, 0.36);
    expect(rWide).toBeGreaterThan(0.124 * 1.1);
    expect(rWide).toBeLessThan(0.36);

    // Compact board (overview=0.25, wide branch=0.36)
    const rCompact = canopyResumeZoom(0.25, 0.36);
    expect(rCompact).toBeGreaterThanOrEqual(0.25 * 1.12);
    expect(rCompact).toBeLessThan(0.36);
  });
});
