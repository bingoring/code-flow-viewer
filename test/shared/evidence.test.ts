import { describe, it, expect } from "vitest";
import { NODE_KINDS } from "../../src/shared/analyzerSchema";
import { usesNoEvidence } from "../../src/shared/evidence";

describe("R113, R158: usesNoEvidence", () => {
  it("R113: a send inside its function, and a handler that a start point registers by name", () => {
    expect(NODE_KINDS.filter((to) => usesNoEvidence("contain", to))).toEqual(NODE_KINDS);
    expect(NODE_KINDS.filter((to) => usesNoEvidence("register", to)).sort()).toEqual(["db_query", "external_call", "function"]);
  });

  it("R113: every other link is judged by a line", () => {
    for (const kind of ["call", "boundary"] as const) expect(NODE_KINDS.filter((to) => usesNoEvidence(kind, to))).toEqual([]);
  });
});
