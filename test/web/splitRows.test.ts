import { describe, it, expect } from "vitest";
import type { Hunk } from "../../src/shared/api";
import { splitRows, type SplitCell } from "../../src/web/flow/splitRows";
import { hunk, hunkAt } from "../helpers/sessionView";

/** Each row as [before, after], with "=" behind the rows of kept lines. */
const of = (h: Hunk) => {
  const side = (cell: SplitCell | null) => cell && `${cell.n} ${cell.text}`;
  return splitRows(h).map((r) => [side(r.before), side(r.after), ...(r.changed ? [] : ["="])]);
};

describe("R255: splitRows", () => {
  it("R255: a kept line is on both sides, with the number of each", () => {
    expect(of(hunkAt(60, [" a", " b"], 70))).toEqual([["60 a", "70 a", "="], ["61 b", "71 b", "="]]);
  });

  it("R255: in a run of changes the n-th removed line is beside the n-th added one", () => {
    expect(of(hunk(10, " a", "-old 1", "-old 2", "+new 1", "+new 2", " b"))).toEqual([["10 a", "10 a", "="], ["11 old 1", "11 new 1"], ["12 old 2", "12 new 2"], ["13 b", "13 b", "="]]);
  });

  it("R255: the side with fewer lines is empty at the end, and the numbers go on", () => {
    expect(of(hunk(10, "-old", "+new 1", "+new 2", " a"))).toEqual([["10 old", "10 new 1"], [null, "11 new 2"], ["11 a", "12 a", "="]]);
    expect(of(hunk(10, "-old 1", "-old 2", "+new"))).toEqual([["10 old 1", "10 new"], ["11 old 2", null]]);
  });

  it("R255: lines that were only added or only removed have an empty side", () => {
    expect(of(hunk(5, "+new"))).toEqual([[null, "5 new"]]);
    expect(of(hunk(5, "-old"))).toEqual([["5 old", null]]);
  });

  it("R255: changes with a kept line between them are two runs", () => {
    expect(of(hunk(1, "-a", " b", "+c"))).toEqual([["1 a", null], ["2 b", "1 b", "="], [null, "2 c"]]);
  });

  it("R255: an empty line and one that begins with a sign keep their text", () => {
    expect(of(hunk(1, " ", "--x", "++y"))).toEqual([["1 ", "1 ", "="], ["2 -x", "2 +y"]]);
  });
});
