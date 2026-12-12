import { describe, expect, it } from "vitest";
import {
  adaptiveLabelCap,
  applyHysteresis,
  computeLabelScore,
  createLabelHysteresisState,
  foveatedFactor,
  runLabelChampionship,
  type LabelCandidate,
} from "./labelChampionship";

describe("VETKA 3D Label Championship & Adaptive Foveated LOD", () => {
  it("applies smoothstep foveated falloff from viewport center (1.0) to corners (0.0)", () => {
    const center = foveatedFactor(640, 400, 1280, 800);
    const mid = foveatedFactor(960, 400, 1280, 800);
    const corner = foveatedFactor(1270, 790, 1280, 800);
    expect(center).toBeCloseTo(1.0, 4);
    expect(mid).toBeGreaterThan(corner);
    expect(mid).toBeLessThan(center);
    expect(corner).toBeCloseTo(0.0, 4);
  });

  it("enforces inverse-density Google Maps cap (more visible nodes -> fewer labels at overview)", () => {
    const denseOverview = adaptiveLabelCap(0.3, 900);
    const sparseOverview = adaptiveLabelCap(0.3, 40);
    const closeZoom = adaptiveLabelCap(2.2, 60);
    expect(denseOverview).toBeGreaterThanOrEqual(6);
    expect(denseOverview).toBeLessThanOrEqual(9);
    expect(sparseOverview).toBeGreaterThanOrEqual(denseOverview);
    expect(closeZoom).toBeGreaterThan(denseOverview);
    expect(closeZoom).toBeLessThanOrEqual(24);
  });

  it("enforces Hard Chain Gate (directChildrenCount <= 1 scores 0 at overview unless pinned/active/alert)", () => {
    const base: LabelCandidate = {
      id: "chain1",
      sx: 640,
      sy: 400,
      width: 120,
      height: 18,
      directChildrenCount: 1,
      subtreeSize: 10,
    };
    expect(computeLabelScore(base, { zoom: 0.4, vw: 1280, vh: 800 })).toBe(0);
    expect(computeLabelScore({ ...base, directChildrenCount: 3 }, { zoom: 0.4, vw: 1280, vh: 800 })).toBeGreaterThan(0);
    expect(computeLabelScore({ ...base, hasPin: true }, { zoom: 0.4, vw: 1280, vh: 800 })).toBeGreaterThan(0);
    expect(computeLabelScore({ ...base, isProjectLandmark: true }, { zoom: 0.4, vw: 1280, vh: 800 })).toBeGreaterThan(999);
    // At close Streets zoom, single-child nodes open up
    expect(computeLabelScore(base, { zoom: 1.5, vw: 1280, vh: 800 })).toBeGreaterThan(0);
  });

  it("applies 10% score hysteresis so visible labels resist flicker during gentle camera motion", () => {
    const state = createLabelHysteresisState();
    state.visibleIds.add("a");
    state.scores.set("a", 100);
    // Slight drop (94) retains 94 (>= 90 decay floor)
    expect(applyHysteresis("a", 94, state)).toBe(94);
    // Sharper drop (80) is buffered by 0.90 decay floor (= 90)
    expect(applyHysteresis("a", 80, state)).toBe(90);
    // Challenger exceeding +10% (115) updates immediately
    expect(applyHysteresis("a", 115, state)).toBe(115);
  });

  it("guarantees Project Landmarks win without colliding and respects task label cap", () => {
    const candidates: LabelCandidate[] = [
      {
        id: "proj:HARNESS",
        sx: 300,
        sy: 60,
        width: 120,
        height: 22,
        directChildrenCount: 0,
        subtreeSize: 400,
        isProjectLandmark: true,
      },
      // Overlapping task label right on top of the project landmark -> rejected by AABB
      {
        id: "t_overlap",
        sx: 305,
        sy: 62,
        width: 120,
        height: 20,
        directChildrenCount: 5,
        subtreeSize: 20,
      },
      // 15 well-separated hub candidates
      ...Array.from({ length: 15 }, (_, i) => ({
        id: `hub_${i}`,
        sx: 120 + (i % 5) * 220,
        sy: 180 + Math.floor(i / 5) * 160,
        width: 130,
        height: 20,
        directChildrenCount: 4 + (i % 3),
        subtreeSize: 10 + i,
      })),
    ];

    const hysteresis = createLabelHysteresisState();
    const { winners, cap } = runLabelChampionship(candidates, {
      zoom: 0.35,
      vw: 1280,
      vh: 800,
      visibleNodeCount: 900,
      hysteresis,
    });

    expect(winners.some((w) => w.id === "proj:HARNESS")).toBe(true);
    expect(winners.some((w) => w.id === "t_overlap")).toBe(false);
    const taskWinners = winners.filter((w) => !w.isProjectLandmark);
    expect(taskWinners.length).toBeLessThanOrEqual(cap);
    expect(cap).toBeLessThanOrEqual(9);
  });
});
