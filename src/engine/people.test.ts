import { describe, expect, it } from "vitest";
import { peopleOf } from "./people";

describe("author and executor", () => {
  it("are told apart, also when they are the same", () => {
    expect(peopleOf({ created_by: "Commander", assigned_to: "Beta" })).toEqual({ author: "Commander", executor: "Beta" });
    expect(peopleOf({ created_by: "Zeta", assigned_to: "Zeta" })).toEqual({ author: "Zeta", executor: "Zeta" });
  });

  it("a missing author is unknown and never taken from the executor, and the other way round", () => {
    for (const created_by of [undefined, null, "", "  ", "unknown", "Unknown"])
      expect(peopleOf({ created_by, assigned_to: "Beta" })).toEqual({ author: "unknown", executor: "Beta" });
    expect(peopleOf({ created_by: "Devin", assigned_to: "" })).toEqual({ author: "Devin", executor: "not assigned" });
  });

  it("machine authors stand as they are stored", () => {
    for (const created_by of ["nightly", "task_board", "Devin:sub"]) expect(peopleOf({ created_by }).author).toBe(created_by);
  });
});
