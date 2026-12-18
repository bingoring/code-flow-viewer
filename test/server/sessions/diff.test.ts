import { afterEach, describe, expect, it } from "vitest";
import { join } from "node:path";
import { makeTestHome } from "../../helpers/testHome";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { scanSession } from "../../../src/server/sessions/readSession";
import { collectActivities } from "../../../src/server/sessions/activities";
import { buildFileEdits } from "../../../src/server/sessions/fileEdits";
import { DIFF_MAX_INPUT_LENGTH, diffContents } from "../../../src/server/sessions/diff";
import type { Hunk } from "../../../src/shared/api";
import { afterRangesOf } from "../../../src/shared/hunks";

const homes: { cleanup(): void }[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) h.cleanup();
});

const T = (s: number) => new Date(Date.parse("2026-02-01T00:00:00.000Z") + s * 1000).toISOString();
const lines = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`);

async function fileEditsOf(s: SessionBuilder, home: string, diffBudgetMs?: number, diffMaxInputLength?: number) {
  const { file } = s.write();
  const scan = await scanSession(home, file);
  const activities = collectActivities(scan.uses, scan.results, scan.instructions, scan.summary.startedAt);
  return buildFileEdits({
    home,
    sessionId: scan.summary.id,
    uses: scan.uses,
    results: scan.results,
    backups: scan.backups,
    activities,
    diffBudgetMs,
    diffMaxInputLength,
  });
}

function setup() {
  const t = makeTestHome();
  homes.push(t);
  const w = join(t.home, "w");
  const s = new SessionBuilder({ home: t.home, cwd: w });
  s.user("go");
  return { home: t.home, w, s };
}

describe("diffContents", () => {
  it("R74: one changed line in a 10-line file gives one hunk with 3 context lines and both numberings", () => {
    const before = lines("l", 10).join("\n") + "\n";
    const after = before.replace("l5\n", "L5\n");
    expect(diffContents(before, after)).toEqual({
      hunks: [
        { oldStart: 2, oldLines: 7, newStart: 2, newLines: 7, lines: [" l2", " l3", " l4", "-l5", "+L5", " l6", " l7", " l8"] },
      ],
      timedOut: false,
    });
  });

  it("R74: null before diffs as an empty file", () => {
    expect(diffContents(null, "a\nb\n")).toEqual({
      hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 2, lines: ["+a", "+b"] }],
      timedOut: false,
    });
    expect(diffContents("a\n", null).hunks).toEqual([{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 0, lines: ["-a"] }]);
    expect(diffContents("same\n", "same\n")).toEqual({ hunks: [], timedOut: false });
  });

  it("R74: '\\ No newline at end of file' lines are left out of hunk lines", () => {
    expect(diffContents("a\nb", "a\nc").hunks).toEqual([
      { oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [" a", "-b", "+c"] },
    ]);
  });

  it("R74: a diff over the time limit returns hunks null and timedOut true", () => {
    const before = lines("old-", 20000).join("\n");
    const after = lines("new-", 20000).join("\n");
    expect(diffContents(before, after, { timeoutMs: 1 })).toEqual({ hunks: null, timedOut: true });
  });

  it("R74: after the session diff budget is spent the remaining files get diffTimedOut", async () => {
    const { home, w, s } = setup();
    const big = (p: string) => lines(p, 3000).join("\n") + "\n";
    for (const [i, n] of ["a", "b", "c"].entries()) {
      s.toolUse(
        "Write",
        { file_path: `${w}/${n}.ts`, content: big(`new-${n}-`) },
        { timestamp: T(2 * i + 1), resultTimestamp: T(2 * i + 2), toolUseResult: { type: "update", originalFile: big(`old-${n}-`) } },
      );
    }
    const { fileEdits } = await fileEditsOf(s, home, 1);
    expect(fileEdits.map((e) => e.path)).toEqual([`${w}/a.ts`, `${w}/b.ts`, `${w}/c.ts`]);
    for (const e of fileEdits.slice(1)) {
      expect(e).toMatchObject({
        before: { state: "known" },
        after: { state: "known" },
        source: "edit_input",
        hunks: null,
        diffTimedOut: true,
        afterRanges: [{ start: 1, end: 3000 }], // R75 fallback: the last op is a Write
      });
    }
  });

  it("R74: before and after longer than the cap in all (8,000,000 UTF-16 units; 10 here) are not diffed", () => {
    expect(DIFF_MAX_INPUT_LENGTH).toBe(8_000_000);
    expect(diffContents("abcde\n", "abcdef\n", { maxInputLength: 10 })).toEqual({ hunks: null, timedOut: true });
    // exactly at the cap is diffed; null counts as 0
    expect(diffContents("abcd\n", null, { maxInputLength: 5 })).toEqual({
      hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 0, lines: ["-abcd"] }],
      timedOut: false,
    });
  });

  it("R74: a file over the input cap gets diffTimedOut without a diff; the next file is still diffed", async () => {
    const { home, w, s } = setup();
    s.toolUse(
      "Write",
      { file_path: `${w}/a.ts`, content: "new a line\n".repeat(3) },
      { timestamp: T(1), resultTimestamp: T(2), toolUseResult: { type: "update", originalFile: "old a line\n".repeat(3) } },
    );
    s.toolUse(
      "Write",
      { file_path: `${w}/b.ts`, content: "b2\n" },
      { timestamp: T(3), resultTimestamp: T(4), toolUseResult: { type: "update", originalFile: "b1\n" } },
    );
    const { fileEdits } = await fileEditsOf(s, home, undefined, 20);
    expect(fileEdits[0]).toMatchObject({ path: `${w}/a.ts`, hunks: null, diffTimedOut: true, afterRanges: [{ start: 1, end: 3 }] });
    expect(fileEdits[1]).toMatchObject({
      path: `${w}/b.ts`,
      hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-b1", "+b2"] }],
      diffTimedOut: false,
    });
  });
});

describe("afterRangesOf", () => {
  it("R75: added runs become ranges, a pure deletion maps to the following line, adjacent ranges merge", () => {
    const hunk: Hunk = {
      oldStart: 1,
      oldLines: 7,
      newStart: 1,
      newLines: 7,
      lines: ["-x", " a", "+b", " c", "-d", "-e", " f", "+g", "+h", " i"],
    };
    // -x -> line 1 (a), +b -> 2; -d -e -> line 4 (f), +g +h -> 5..6
    expect(afterRangesOf([hunk])).toEqual([
      { start: 1, end: 2 },
      { start: 4, end: 6 },
    ]);
    // a replaced line inside a block counts only its added lines
    expect(afterRangesOf([{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [" a", "-b", "+B", " c"] }])).toEqual([
      { start: 2, end: 2 },
    ]);
    const before = lines("", 20).join("\n") + "\n";
    const after = before.replace("3\n", "three\n").replace("15\n", "");
    expect(afterRangesOf(diffContents(before, after).hunks!)).toEqual([
      { start: 3, end: 3 },
      { start: 15, end: 15 },
    ]);
  });

  it("R75: a pure deletion at the end of the file maps to the last line; an empty after gives no range", () => {
    expect(afterRangesOf(diffContents("a\nb\nc\n", "a\nb\n").hunks!)).toEqual([{ start: 2, end: 2 }]);
    expect(afterRangesOf(diffContents("a\nb\n", "").hunks!)).toEqual([]);
    expect(afterRangesOf(diffContents("a\n", null).hunks!)).toEqual([]);
    expect(afterRangesOf([])).toEqual([]);
  });

  it("R75: without hunks a new_string found once gives its range; a last Write gives the whole file", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const b = `${w}/b.ts`;
    const sub = s.subagent("writer");
    // a: the base is unknown (a subagent Write over an existing file), so there is no diff
    sub.toolUse(
      "Write",
      { file_path: a, content: "l1\nl2\nl3\nl4\n" },
      { timestamp: T(1), resultTimestamp: T(2), resultText: `The file ${a} has been updated successfully.` },
    );
    sub.toolUse("Edit", { file_path: a, old_string: "l3", new_string: "L3a\nL3b" }, { timestamp: T(3), resultTimestamp: T(4) });
    sub.toolUse("Edit", { file_path: a, old_string: "l1", new_string: "l2" }, { timestamp: T(5), resultTimestamp: T(6) }); // "l2" twice: no range
    sub.toolUse("Write", { file_path: b, content: "x\ny\n" }, { timestamp: T(7), resultTimestamp: T(8) });
    const { fileEdits } = await fileEditsOf(s, home);
    expect(fileEdits[0]).toMatchObject({
      path: a,
      after: { state: "known", text: "l2\nl2\nL3a\nL3b\nl4\n" },
      hunks: null,
      diffTimedOut: false,
      afterRanges: [{ start: 3, end: 4 }],
    });
    expect(fileEdits[1]).toMatchObject({ path: b, hunks: null, afterRanges: [{ start: 1, end: 2 }] });
  });
});
