import { describe, expect, it } from "vitest";
import { placeNames, type RailName } from "./nameRail";

const name = (key: string, trunk: number, count: number, width = 90): RailName => ({ key, trunk, count, width });

function check(names: RailName[], from: number, to: number) {
  const at = placeNames(names, from, to);
  const shown = names.filter((n) => at.has(n.key)).sort((a, b) => a.trunk - b.trunk);
  shown.forEach((n, i) => {
    const x = at.get(n.key)!;
    expect(x).toBeGreaterThanOrEqual(from);
    expect(x + n.width).toBeLessThanOrEqual(to);
    if (n.trunk >= from && n.trunk <= to) {
      expect(x).toBeLessThanOrEqual(n.trunk);
      expect(x + n.width).toBeGreaterThanOrEqual(n.trunk);
    }
    if (i > 0) expect(x).toBeGreaterThanOrEqual(at.get(shown[i - 1].key)! + shown[i - 1].width + 6 - 1e-6);
  });
  return at;
}

describe("names in the bottom strip", () => {
  // The operator's screen of 1.2.4: HARNESS stood 400 px to the left of its trunk, GMIX under a foreign tree.
  const screen = [
    name("(none)", 28, 729, 80), name("cut-player", 253, 389, 104), name("cut-player-mcp", 343, 720, 130),
    name("CUT", 581, 1596, 64), name("HARNESS", 1113, 1918), name("VETKA", 1233, 47, 66),
    name("THALAMUS-BETA", 1271, 40, 124), name("jam-clip", 1316, 45, 86), name("ARCHIVIST", 1388, 41, 92),
    name("parallax", 1488, 129), name("gmix1602-dendy", 1551, 78, 130), name("press", 1580, 42, 66),
  ];

  it("each name covers its own trunk, a large project is never pushed away by small ones", () => {
    const at = check(screen, 4, 1650);
    for (const big of ["(none)", "cut-player", "cut-player-mcp", "CUT", "HARNESS", "parallax", "gmix1602-dendy"]) {
      expect(at.has(big)).toBe(true);
    }
    expect(at.get("HARNESS")).toBe(1113 - 45);
  });

  it("holds at every zoom and scroll", () => {
    for (let zoom = 0.2; zoom < 9; zoom *= 1.17) {
      for (let pan = -900; pan <= 900; pan += 75) {
        check(screen.map((n) => ({ ...n, trunk: (n.trunk - 800) * zoom + 800 + pan })), 4, 1650);
      }
    }
  });

  it("without room the smaller project gives way, a picked one does not", () => {
    const two = [name("big", 100, 50), name("small", 108, 3), name("tiny", 112, 1)];
    expect([...check(two, 0, 400).keys()].sort()).toEqual(["big", "small"]);
    two[2].picked = true;
    expect(check(two, 0, 400).has("tiny")).toBe(true);
    expect(check(two, 0, 400).has("small")).toBe(false);
  });

  it("a trunk outside the strip leaves its name at that end", () => {
    const at = check([name("wide", -300, 9), name("other", 900, 5)], 0, 600);
    expect(at.get("wide")).toBe(0);
    expect(at.get("other")).toBe(510);
  });
});
