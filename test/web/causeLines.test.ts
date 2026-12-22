import { describe, it, expect } from "vitest";
import { causesLeftOut, hunkWindow, outOfViewText, rowWindow } from "../../src/web/flow/causeLines";
import { splitRows } from "../../src/web/flow/splitRows";
import { hunk, hunkAt } from "../helpers/sessionView";

/** `n` lines that the edit kept, numbered from `start` on. */
const kept = (n: number, start = 1) => hunk(start, ...Array.from({ length: n }, (_, i) => ` line ${start + i}`));
const CLOSED = { above: false, below: false };
/** [from, to], and the cause lines behind them when there are any. */
const of = (...args: Parameters<typeof hunkWindow>) => {
  const { from, to, causesBelow } = hunkWindow(...args);
  return causesBelow.length > 0 ? [from, to, causesBelow] : [from, to];
};

describe("R160: hunkWindow", () => {
  it("R160: a hunk of up to 80 lines is there as a whole", () => {
    expect(of(kept(80), [80], CLOSED)).toEqual([0, 80]);
    expect(of(kept(3), [], CLOSED)).toEqual([0, 3]);
  });

  it("R160: of a longer one the first 80, when no cause is in it or the first one is among them", () => {
    expect(of(kept(200), [], CLOSED)).toEqual([0, 80]);
    expect(of(kept(200), [500], CLOSED)).toEqual([0, 80]);
    expect(of(kept(200), [80], CLOSED)).toEqual([0, 80]); // index 79, the last that fits
  });

  it("R160: otherwise 80 lines from 20 lines before the first cause", () => {
    expect(of(kept(200), [81], CLOSED)).toEqual([60, 140]); // index 80
    expect(of(kept(200), [150, 101], CLOSED)).toEqual([80, 160]);
  });

  it("R160: near the end the window starts earlier, so that it still has 80 lines", () => {
    expect(of(kept(200), [195], CLOSED)).toEqual([120, 200]);
    expect(of(kept(90), [90], CLOSED)).toEqual([10, 90]);
  });

  it("R160: a cause behind the window is named, from the first line that is not shown on", () => {
    expect(of(kept(400), [10, 80], CLOSED)).toEqual([0, 80]);
    expect(of(kept(400), [10, 81], CLOSED)).toEqual([0, 80, [81]]);
    expect(of(kept(400), [10, 300, 301], CLOSED)).toEqual([0, 80, [300, 301]]);
    expect(of(kept(400), [101, 300], CLOSED)).toEqual([80, 160, [300]]);
  });

  it("R160: each side is opened for itself", () => {
    expect(of(kept(400), [101, 300], { above: true, below: false })).toEqual([0, 160, [300]]);
    expect(of(kept(400), [101, 300], { above: false, below: true })).toEqual([80, 400]);
    expect(of(kept(400), [101, 300], { above: true, below: true })).toEqual([0, 400]);
  });

  it("R160: in a hunk the server cut, the numbers count from its own head", () => {
    expect(of(kept(1000, 901), [1001], CLOSED)).toEqual([80, 160]);
    expect(of(kept(1000, 901), [101], CLOSED)).toEqual([0, 80]); // a line in front of it
  });

  it("R160: a cause is found by its number before the edit: added lines have none", () => {
    const added = hunkAt(60, [" a", ...Array.from({ length: 100 }, () => "+new"), " b", " c"], 70);
    expect(of(added, [61], CLOSED)).toEqual([23, 103]); // " b" is index 101; only 103 lines are there
    expect(of(added, [60], CLOSED)).toEqual([0, 80]);
    expect(of(added, [60, 62], CLOSED)).toEqual([0, 80, [62]]);
  });

  it("R160: a removed line counts, as the line it was", () => {
    const removed = hunkAt(1, [...Array.from({ length: 90 }, () => "-old"), " a"]);
    expect(of(removed, [90], CLOSED)).toEqual([11, 91]);
  });
});

describe("R256: rowWindow", () => {
  /** 100 lines were replaced, then 100 were kept: 200 rows, 300 lines. */
  const replaced = splitRows(hunk(1, ...Array.from({ length: 100 }, () => "-old"), ...Array.from({ length: 100 }, () => "+new"), ...Array.from({ length: 100 }, () => " a")));

  it("R256: 80 rows, not lines, from the top or around the first cause", () => {
    expect(replaced).toHaveLength(200);
    expect(rowWindow(replaced, [], CLOSED)).toEqual({ from: 0, to: 80, causesBelow: [] });
    expect(rowWindow(replaced, [101, 190], CLOSED)).toEqual({ from: 80, to: 160, causesBelow: [190] });
    expect(rowWindow(replaced, [101, 190], { above: true, below: true })).toEqual({ from: 0, to: 200, causesBelow: [] });
  });

  it("R256: a row without a line before the edit holds no cause", () => {
    expect(rowWindow(splitRows(hunk(1, ...Array.from({ length: 90 }, () => "+new"), " a")), [1], CLOSED)).toEqual({ from: 11, to: 91, causesBelow: [] });
  });
});

describe("R160: causesLeftOut", () => {
  it("R160: the cause lines that no hunk holds", () => {
    expect(causesLeftOut([kept(5, 10), kept(5, 30)], [10, 14, 15, 29, 34, 35])).toEqual([15, 29, 35]);
    expect(causesLeftOut([hunk(10, "+new")], [10])).toEqual([10]);
    expect(causesLeftOut([kept(5)], [])).toEqual([]);
  });
});

describe("R160, R161: outOfViewText", () => {
  it("R160: one line, several, and nothing for none", () => {
    expect(outOfViewText([12], "수정 전 ")).toBe("원인 줄(수정 전 12번 줄)은 지금 보이지 않는 줄에 있음");
    expect(outOfViewText([12, 40], "수정 전 ")).toBe("원인 줄(수정 전 12번, 40번 줄)은 지금 보이지 않는 줄에 있음");
    expect(outOfViewText([600])).toBe("원인 줄(600번 줄)은 지금 보이지 않는 줄에 있음");
    expect(outOfViewText([])).toBeNull();
    expect(outOfViewText([40, 12, 40])).toBe("원인 줄(12번, 40번 줄)은 지금 보이지 않는 줄에 있음"); // two causes on one line
  });
});
