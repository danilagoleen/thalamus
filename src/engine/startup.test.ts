import { describe, expect, it, vi } from "vitest";
import { startWith } from "./startup";

describe("the first board of the window", () => {
  it("opens the demo only when no board was ever chosen", async () => {
    const demo = vi.fn(async () => {});
    const board = vi.fn(async () => null);
    expect(await startWith(null, board, demo)).toEqual({ shown: "demo" });
    expect(demo).toHaveBeenCalledOnce();
    expect(board).not.toHaveBeenCalled();
  });

  it("opens the chosen board", async () => {
    const demo = vi.fn(async () => {});
    expect(await startWith("/b.db", async () => null, demo)).toEqual({ shown: "board" });
    expect(demo).not.toHaveBeenCalled();
  });

  it("never puts the demo in place of a chosen board: it names the board and the reason", async () => {
    const demo = vi.fn(async () => {});
    const start = await startWith("/b.db", async () => "file not found: /b.db", demo);
    expect(start).toEqual({ shown: "failure", path: "/b.db", reason: "file not found: /b.db" });
    expect(demo).not.toHaveBeenCalled();
  });
});
