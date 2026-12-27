import { describe, expect, it } from "vitest";
import { pressMemory } from "./pressMemory";

/** A map whose content moves after a click: `under` says what lies under the pointer right now. */
function pointer(under: { now: string | null }, after: Record<string, string | null> = {}) {
  const memory = pressMemory();
  const selected: (string | null)[] = [];
  const opened: string[] = [];
  const click = (count: number, moved = false) => {
    memory.press(count);
    if (moved) memory.drag();
    else if (!memory.repeats()) {
      const hit = under.now;
      memory.hit(hit);
      selected.push(hit);
      if (hit !== null && hit in after) under.now = after[hit];
    }
  };
  const doubled = () => {
    const id = memory.opens();
    if (id !== null) opened.push(id);
  };
  return { click, doubled, selected, opened, memory };
}

describe("the second click of a double click", () => {
  it("belongs to the task the first one hit, whatever the map put under the pointer since", () => {
    for (const later of ["other", "line", null]) {
      const p = pointer({ now: "card" }, { card: later });
      p.click(1);
      p.click(2);
      p.doubled();
      expect(p.opened).toEqual(["card"]);
      expect(p.selected).toEqual(["card"]);
    }
  });

  it("opens nothing when the first one hit no task", () => {
    const under = { now: null as string | null };
    const p = pointer(under);
    p.click(1);
    under.now = "card";
    p.click(2);
    p.doubled();
    expect(p.opened).toEqual([]);
    expect(p.selected).toEqual([null, "card"]);
  });

  it("opens nothing after a drag", () => {
    const p = pointer({ now: "card" });
    p.click(1);
    p.click(2, true);
    p.doubled();
    expect(p.opened).toEqual([]);
  });
});

describe("single clicks", () => {
  it("act at once and open nothing", () => {
    const p = pointer({ now: "card" });
    p.click(1);
    expect(p.selected).toEqual(["card"]);
    expect(p.opened).toEqual([]);
  });

  it("on two tasks one after the other select both, and a double click then opens the second", () => {
    const under = { now: "a" as string | null };
    const p = pointer(under);
    p.click(1);
    under.now = "b";
    p.click(1);
    expect(p.selected).toEqual(["a", "b"]);
    p.click(2);
    p.doubled();
    expect(p.selected).toEqual(["a", "b"]);
    expect(p.opened).toEqual(["b"]);
  });
});
