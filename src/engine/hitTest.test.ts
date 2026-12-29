import { describe, expect, it } from "vitest";
import {
  HIT_LAYER,
  RECT_PRIORITY,
  buildHitIndex,
  queryNodeHit,
  resolvePressTarget,
  type NodeHit,
} from "./hitTest";

describe("hitTest unified screen hit-test engine", () => {
  it("reproduces real HARNESS Xi dense cluster: active Xi wins over dim done_main 1.39px underneath", () => {
    // Exact screen geometry measured from live task_board.db on unfolded HARNESS:
    // Xi (claimed) at (659.51, 146.58), dim done_main 1.39px below, pending 3.16px right.
    const hits: NodeHit[] = [
      { id: "done_under", kind: "circle", sx: 659.19, sy: 147.94, visualR: 2.8, hitR: 9, layer: HIT_LAYER.DONE },
      { id: "done_right", kind: "circle", sx: 662.87, sy: 148.98, visualR: 2.8, hitR: 9, layer: HIT_LAYER.DONE },
      { id: "pending_right", kind: "circle", sx: 662.66, sy: 146.83, visualR: 3.1, hitR: 9, layer: HIT_LAYER.OPEN },
      { id: "pending_far", kind: "circle", sx: 668.85, sy: 146.77, visualR: 3.1, hitR: 9, layer: HIT_LAYER.OPEN },
      {
        id: "xi_active",
        kind: "rect",
        x0: 639,
        y0: 112,
        x1: 680,
        y1: 130,
        priority: RECT_PRIORITY.BEACON,
      },
      { id: "xi_active", kind: "circle", sx: 659.51, sy: 146.58, visualR: 4.4, hitR: 10.4, layer: HIT_LAYER.ACTIVE },
    ];

    const idx = buildHitIndex(hits);

    // 1. Center of Xi AND the bottom half of Xi's mark (even right on top of done_under at 1.39px!)
    expect(queryNodeHit(idx, 659.51, 146.58)).toBe("xi_active");
    expect(queryNodeHit(idx, 659.19, 147.94)).toBe("xi_active");
    expect(queryNodeHit(idx, 659.5, 149.2)).toBe("xi_active");

    // 2. Clicking the glowing `◉ Xi` badge pill hits Xi cleanly
    expect(queryNodeHit(idx, 660, 121)).toBe("xi_active");

    // 3. Moving onto a clearly distinct neighbor outside Xi's visual core hits that neighbor (no over-inflation!)
    expect(queryNodeHit(idx, 668.85, 146.77)).toBe("pending_far");
    expect(queryNodeHit(idx, 665.2, 146.83)).toBe("pending_right");
  });

  it("bounds adaptive hit radius in dense clusters and stays comfortable in sparse space", () => {
    const hits: NodeHit[] = [
      // Dense 3-node cluster (4 px apart)
      { id: "d1", kind: "circle", sx: 100, sy: 100, visualR: 2.8, hitR: 9, layer: HIT_LAYER.DONE },
      { id: "d2", kind: "circle", sx: 104, sy: 100, visualR: 2.8, hitR: 9, layer: HIT_LAYER.DONE },
      { id: "d3", kind: "circle", sx: 108, sy: 100, visualR: 2.8, hitR: 9, layer: HIT_LAYER.DONE },
      // Isolated sparse node
      { id: "sparse", kind: "circle", sx: 300, sy: 300, visualR: 3.0, hitR: 9, layer: HIT_LAYER.DONE },
    ];
    const idx = buildHitIndex(hits);
    const d2 = idx.byIdCircle.get("d2")!;
    const sparse = idx.byIdCircle.get("sparse")!;

    // Dense node is tightly bounded (not inflated to 9-15 px)
    expect(d2.effectiveR).toBeLessThanOrEqual(4.5);
    // Point 7 px above dense cluster is cleanly empty space
    expect(queryNodeHit(idx, 104, 93)).toBeNull();

    // Sparse node gets a bounded gentle Fitts cushion (10-12 px, never > 15 px)
    expect(sparse.effectiveR).toBeGreaterThanOrEqual(10);
    expect(sparse.effectiveR).toBeLessThanOrEqual(15);
    expect(queryNodeHit(idx, 309.5, 300)).toBe("sparse");
    expect(queryNodeHit(idx, 316, 300)).toBeNull();
  });

  it("preserves hover == click parity across trackpad tap micro-jitter (<= 3 px)", () => {
    const hits: NodeHit[] = [
      { id: "left_peer", kind: "circle", sx: 200, sy: 200, visualR: 3.2, hitR: 9, layer: HIT_LAYER.OPEN },
      { id: "right_peer", kind: "circle", sx: 208, sy: 200, visualR: 3.2, hitR: 9, layer: HIT_LAYER.OPEN },
    ];
    const idx = buildHitIndex(hits);

    // User hovers left_peer at x=203 (preview shows left_peer)
    const hovered = queryNodeHit(idx, 203, 200);
    expect(hovered).toBe("left_peer");

    // During trackpad press, pointer shifts 2.0 px right across midpoint (x=205)
    // Pointer-down target lock keeps the previewed left_peer locked!
    const pressed = resolvePressTarget(idx, 205, 200, hovered);
    expect(pressed).toBe("left_peer");

    // If user moves far away onto right_peer without hovering left_peer, right_peer wins
    expect(resolvePressTarget(idx, 208, 200, null)).toBe("right_peer");
  });

  it("resolves overlapping rects by highest priority and topmost painter order", () => {
    const hits: NodeHit[] = [
      { id: "capsule_old", kind: "rect", x0: 100, y0: 100, x1: 160, y1: 120, priority: RECT_PRIORITY.CAPSULE },
      { id: "card_bottom", kind: "rect", x0: 100, y0: 100, x1: 160, y1: 120, priority: RECT_PRIORITY.CARD },
      { id: "card_top", kind: "rect", x0: 100, y0: 100, x1: 160, y1: 120, priority: RECT_PRIORITY.CARD },
      { id: "beacon_xi", kind: "rect", x0: 110, y0: 102, x1: 150, y1: 118, priority: RECT_PRIORITY.BEACON },
    ];
    const idx = buildHitIndex(hits);

    // Beacon pill (priority 3) wins over Streets cards (priority 2)
    expect(queryNodeHit(idx, 130, 110)).toBe("beacon_xi");
    // Outside beacon pill, topmost card (card_top) beats card_bottom
    expect(queryNodeHit(idx, 104, 110)).toBe("card_top");
  });

  it("does not hold a stale dim hover when pressing directly on a foreground active beacon", () => {
    const hits: NodeHit[] = [
      { id: "dim_bg", kind: "circle", sx: 400, sy: 400, visualR: 3.0, hitR: 9, layer: HIT_LAYER.DONE },
      { id: "active_fg", kind: "circle", sx: 405, sy: 400, visualR: 4.5, hitR: 10.5, layer: HIT_LAYER.ACTIVE },
    ];
    const idx = buildHitIndex(hits);

    expect(resolvePressTarget(idx, 405, 400, "dim_bg")).toBe("active_fg");
  });
});
