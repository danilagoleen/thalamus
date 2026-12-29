import { describe, expect, it } from "vitest";
import {
  computeFramedCamera,
  FRAME_BOT_SAFE_PX,
  FRAME_LEFT_PAD_PX,
  FRAME_RIGHT_PAD_PX,
  FRAME_TOP_SAFE_PX,
  RULER_W,
  stepCameraGlide,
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
