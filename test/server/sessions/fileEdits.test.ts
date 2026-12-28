import { afterEach, describe, expect, it } from "vitest";
import { closeSync, constants as fsConstants, mkdirSync, openSync, renameSync, symlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { makeTestHome } from "../../helpers/testHome";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { scanSession } from "../../../src/server/sessions/readSession";
import { collectActivities } from "../../../src/server/sessions/activities";
import { buildFileEdits } from "../../../src/server/sessions/fileEdits";
import type { FileEdit } from "../../../src/shared/api";

const homes: { cleanup(): void }[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) h.cleanup();
});

function setup() {
  const t = makeTestHome();
  homes.push(t);
  const w = join(t.home, "w");
  const s = new SessionBuilder({ home: t.home, cwd: w });
  s.user("go");
  return { home: t.home, w, s };
}

const T = (s: number) => new Date(Date.parse("2026-02-01T00:00:00.000Z") + s * 1000).toISOString();

async function run(
  home: string,
  s: SessionBuilder,
  opts: { originalFileBudgetBytes?: number; backupFileMaxBytes?: number; backupTotalMaxBytes?: number } = {},
) {
  const { file } = s.write();
  const scan = await scanSession(home, file, { originalFileBudgetBytes: opts.originalFileBudgetBytes });
  const activities = collectActivities(scan.uses, scan.results, scan.instructions, scan.summary.startedAt);
  const built = await buildFileEdits({
    home,
    sessionId: scan.summary.id,
    uses: scan.uses,
    results: scan.results,
    backups: scan.backups,
    activities,
    backupFileMaxBytes: opts.backupFileMaxBytes,
    backupTotalMaxBytes: opts.backupTotalMaxBytes,
  });
  return { ...built, scan, activities };
}

/** An Edit of path whose v1 backup (name) sits between its call and its result, with originalFile "orig\n" as the fallback base. */
function editWithV1(s: SessionBuilder, path: string, name: string, base: number): void {
  s.toolUse(
    "Edit",
    { file_path: path, old_string: "orig", new_string: "next" },
    { timestamp: T(base), resultTimestamp: T(base + 1), toolUseResult: { type: "update", originalFile: "orig\n" } },
  );
  s.delta({ path, version: 1, backupFileName: name, backupTime: T(base + 0.5) });
}

function at(edits: FileEdit[], path: string): FileEdit {
  const e = edits.find((x) => x.path === path);
  if (!e) throw new Error(`no file edit for ${path}`);
  return e;
}

describe("buildFileEdits", () => {
  it("R70: before comes from the v1 backup; backupFileName null means the file was absent", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const b = `${w}/b.ts`;
    s.toolUse("Edit", { file_path: a, old_string: "one", new_string: "two" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.delta({ path: a, version: 1, backupFileName: "aaaa@v1", backupTime: T(1.5) });
    s.backupFile("aaaa@v1", "one\n");
    s.toolUse("Write", { file_path: b, content: "new\n" }, { timestamp: T(3), resultTimestamp: T(4) });
    s.delta({ path: b, version: 1, backupFileName: null, backupTime: T(3.5) });
    const { fileEdits, unusableBackups } = await run(home, s);
    expect(fileEdits.map((e) => e.path)).toEqual([a, b]);
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "known", text: "one\n" },
      after: { state: "known", text: "two\n" },
      source: "checkpoint",
    });
    expect(at(fileEdits, b)).toMatchObject({
      before: { state: "known", text: null },
      after: { state: "known", text: "new\n" },
      source: "checkpoint",
    });
    expect(unusableBackups).toBe(0);
  });

  it("R70: without a backup, before is the first op's originalFile", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse(
      "Edit",
      { file_path: a, old_string: "x", new_string: "y" },
      { timestamp: T(1), resultTimestamp: T(2), toolUseResult: { type: "update", originalFile: "x = 1\n" } },
    );
    s.toolUse(
      "Edit",
      { file_path: a, old_string: "1", new_string: "2" },
      { timestamp: T(3), resultTimestamp: T(4), toolUseResult: { type: "update", originalFile: "y = 1\n" } },
    );
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "known", text: "x = 1\n" },
      after: { state: "known", text: "y = 2\n" },
      source: "edit_input",
    });
  });

  it("R70/R71: a subagent Edit that finished before the v1 backup is not applied twice", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const sub = s.subagent("helper");
    sub.toolUse(
      "Edit",
      { file_path: a, old_string: "start\n", new_string: "start\nadded\n" },
      { timestamp: T(1), resultTimestamp: T(2) },
    );
    s.toolUse("Edit", { file_path: a, old_string: "end", new_string: "END" }, { timestamp: T(3), resultTimestamp: T(4) });
    // v1 is taken for the main Edit and already holds the subagent's line
    s.delta({ path: a, version: 1, backupFileName: "f1@v1", backupTime: T(3.5) });
    s.backupFile("f1@v1", "start\nadded\nend\n");
    const { fileEdits } = await run(home, s);
    const e = at(fileEdits, a);
    expect(e.before).toEqual({ state: "unknown", reason: "no_base" });
    expect(e.after).toEqual({ state: "known", text: "start\nadded\nEND\n" });
    expect((e.after as { text: string }).text.split("added").length - 1).toBe(1);
    expect(e.source).toBe("edit_input");
    expect(e.activitySeqs).toEqual([1, 2]);
  });

  it("R70: a subagent Write whose result starts with 'File created successfully' has before null", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const b = `${w}/b.ts`;
    const sub = s.subagent("writer");
    sub.toolUse(
      "Write",
      { file_path: a, content: "fresh\n" },
      { timestamp: T(1), resultTimestamp: T(2), resultText: `File created successfully at: ${a}` },
    );
    sub.toolUse(
      "Write",
      { file_path: b, content: "replaced\n" },
      { timestamp: T(3), resultTimestamp: T(4), resultText: `The file ${b} has been updated successfully.` },
    );
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "known", text: null },
      after: { state: "known", text: "fresh\n" },
      source: "edit_input",
      hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ["+fresh"] }],
      afterRanges: [{ start: 1, end: 1 }],
    });
    expect(at(fileEdits, b)).toMatchObject({
      before: { state: "unknown", reason: "no_base" },
      after: { state: "known", text: "replaced\n" },
      source: "edit_input",
      hunks: null,
      diffTimedOut: false,
    });
  });

  it("R70/R71/R73: a subagent Edit with no base is unknown no_base with source none", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.subagent("editor").toolUse(
      "Edit",
      { file_path: a, old_string: "p", new_string: "q" },
      { timestamp: T(1), resultTimestamp: T(2) },
    );
    const { fileEdits } = await run(home, s);
    expect(fileEdits).toEqual([
      {
        path: a,
        activitySeqs: [1],
        before: { state: "unknown", reason: "no_base" },
        after: { state: "unknown", reason: "no_base" },
        source: "none",
        hunks: null,
        afterRanges: null,
        shellMentionAfterLastEdit: false,
        diffTimedOut: false,
      },
    ]);
  });

  it("R71: Write then Edit, replace_all and MultiEdit replay to the final text; '$&' in new_string stays literal", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse(
      "Write",
      { file_path: a, content: "a a a\nb\n" },
      { timestamp: T(1), resultTimestamp: T(2), toolUseResult: { type: "create" } },
    );
    s.toolUse(
      "Edit",
      { file_path: a, old_string: "a", new_string: "<$&>", replace_all: true },
      { timestamp: T(3), resultTimestamp: T(4) },
    );
    s.toolUse(
      "MultiEdit",
      {
        file_path: a,
        edits: [
          { old_string: "b", new_string: "$1$'" },
          { old_string: "<$&> <$&>", new_string: "y" },
        ],
      },
      { timestamp: T(5), resultTimestamp: T(6) },
    );
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "known", text: null },
      after: { state: "known", text: "y <$&>\n$1$'\n" },
      source: "edit_input",
      afterRanges: [{ start: 1, end: 2 }],
    });
  });

  it.each([
    ["takes the line out", "f();\n  audit();\n  save();\n", { old_string: "  audit();", new_string: "" }, "f();\n  save();\n"],
    ["and every one of them", "a();\nb();\na();\n", { old_string: "a();", new_string: "", replace_all: true }, "b();\n"],
    ["but not from a line that goes on", "a(); b();\n", { old_string: "a(); ", new_string: "" }, "b();\n"],
    ["nor a line end that old_string has itself", "a();\n\nb();\n", { old_string: "a();\n", new_string: "" }, "\nb();\n"],
    ["nor one that is not there", "a();\nb();", { old_string: "b();", new_string: "" }, "a();\n"],
    ["and text that is replaced leaves it", "a();\nb();\n", { old_string: "a();", new_string: "c();" }, "c();\nb();\n"],
  ])("R375: an Edit that takes text out takes its line end too, as Claude Code does: %s", async (_, originalFile, input, text) => {
    const { home, w, s } = setup();
    s.toolUse("Edit", { file_path: `${w}/a.ts`, ...input }, { toolUseResult: { type: "update", originalFile } });
    const e = at((await run(home, s)).fileEdits, `${w}/a.ts`);
    expect(e.after).toEqual({ state: "known", text });
  });

  it("R375: where the result says that something else was applied than the input says, the result counts", async () => {
    const { home, w, s } = setup();
    s.toolUse("Write", { file_path: `${w}/a.ts`, content: "send('a');\n" }, { toolUseResult: { type: "create", content: "send('b');\n", userModified: true, originalFile: null } });
    s.toolUse("Edit", { file_path: `${w}/b.ts`, old_string: "one", new_string: "two" }, { toolUseResult: { type: "update", oldString: "one", newString: "three", userModified: true, originalFile: "one one\n" } });
    s.toolUse("Edit", { file_path: `${w}/c.ts`, old_string: "one", new_string: "two" }, { toolUseResult: { oldString: "one", newString: "two", originalFile: "one\n" } });
    const { fileEdits } = await run(home, s);
    expect(["a", "b", "c"].map((n) => at(fileEdits, `${w}/${n}.ts`).after)).toEqual(["send('b');\n", "three one\n", "two\n"].map((text) => ({ state: "known", text })));
  });

  it("R375: the result counts for the text that was looked for, for replace_all and for the edits of a MultiEdit too", async () => {
    const { home, w, s } = setup();
    const originalFile = "x = 1\nx = 1\ny = 1\n";
    s.toolUse("Edit", { file_path: `${w}/a.ts`, old_string: "z = 1", new_string: "z = 2" }, { toolUseResult: { oldString: "y = 1", newString: "z = 2", replaceAll: false, originalFile } });
    s.toolUse("Edit", { file_path: `${w}/b.ts`, old_string: "x = 1", new_string: "x = 2", replace_all: true }, { toolUseResult: { oldString: "x = 1", newString: "x = 3", replaceAll: false, originalFile } });
    s.toolUse("Edit", { file_path: `${w}/c.ts`, old_string: "x = 1", new_string: "x = 2" }, { toolUseResult: { oldString: "x = 1", newString: "x = 2", replaceAll: true, originalFile } });
    const edits = [{ old_string: "y = 1", new_string: "y = 2" }];
    s.toolUse("MultiEdit", { file_path: `${w}/d.ts`, edits }, { toolUseResult: { edits: [{ old_string: "y = 1", new_string: "y = 3", replace_all: false }, { old_string: "x = 1", new_string: "", replace_all: true }], originalFile } });
    s.toolUse("MultiEdit", { file_path: `${w}/e.ts`, edits }, { toolUseResult: { edits: [{ old_string: "y = 1" }], originalFile } });
    const { fileEdits } = await run(home, s);
    const texts = ["x = 1\nx = 1\nz = 2\n", "x = 3\nx = 1\ny = 1\n", "x = 2\nx = 2\ny = 1\n", "y = 3\n", "x = 1\nx = 1\ny = 2\n"];
    expect(["a", "b", "c", "d", "e"].map((n) => at(fileEdits, `${w}/${n}.ts`).after)).toEqual(texts.map((text) => ({ state: "known", text })));
  });

  it("R376: a file with CRLF line ends is replayed as one with LF, whichever of the two the record holds", async () => {
    const { home, w, s } = setup();
    const p = `${w}/a.ts`;
    s.toolUse("Edit", { file_path: p, old_string: "one\ntwo", new_string: "one\n2\n3" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.delta({ path: p, version: 1, backupFileName: "aaaa@v1", backupTime: T(1.5) });
    s.backupFile("aaaa@v1", "one\r\ntwo\r\n");
    s.toolUse("Edit", { file_path: p, old_string: "3\r\n", new_string: "4\r\n" }, { timestamp: T(3), resultTimestamp: T(4) });
    const e = at((await run(home, s)).fileEdits, p);
    expect([e.before, e.after]).toEqual([{ state: "known", text: "one\ntwo\n" }, { state: "known", text: "one\n2\n4\n" }]);
    expect(e.afterRanges).toEqual([{ start: 2, end: 3 }]);
  });

  it("R71: an Edit with an empty old_string on a file that did not exist gives new_string and a diff from empty", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse("Edit", { file_path: a, old_string: "", new_string: "hello\n" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.delta({ path: a, version: 1, backupFileName: null, backupTime: T(1.5) });
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "known", text: null },
      after: { state: "known", text: "hello\n" },
      source: "checkpoint",
      hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ["+hello"] }],
      afterRanges: [{ start: 1, end: 1 }],
    });
  });

  it("R71: an empty old_string on known empty text gives new_string, and a MultiEdit goes on after it", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const b = `${w}/b.ts`;
    s.toolUse(
      "Edit",
      { file_path: a, old_string: "", new_string: "x\n" },
      { timestamp: T(1), resultTimestamp: T(2), toolUseResult: { type: "update", originalFile: "" } },
    );
    s.toolUse(
      "MultiEdit",
      { file_path: b, edits: [{ old_string: "", new_string: "a\nb\n" }, { old_string: "b", new_string: "B" }] },
      { timestamp: T(3), resultTimestamp: T(4) },
    );
    s.delta({ path: b, version: 1, backupFileName: null, backupTime: T(3.5) });
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({ before: { state: "known", text: "" }, after: { state: "known", text: "x\n" } });
    expect(at(fileEdits, b)).toMatchObject({ before: { state: "known", text: null }, after: { state: "known", text: "a\nB\n" } });
  });

  it("R71: an empty old_string on known non-empty text gives unknown old_string_missing", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse(
      "Edit",
      { file_path: a, old_string: "", new_string: "new\n" },
      { timestamp: T(1), resultTimestamp: T(2), toolUseResult: { type: "update", originalFile: "existing\n" } },
    );
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "known", text: "existing\n" },
      after: { state: "unknown", reason: "old_string_missing" },
      source: "none",
      hunks: null,
      afterRanges: null,
    });
  });

  it("R71: replace_all with an empty old_string follows the same rule", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const b = `${w}/b.ts`;
    s.toolUse(
      "Edit",
      { file_path: a, old_string: "", new_string: "X\n", replace_all: true },
      { timestamp: T(1), resultTimestamp: T(2) },
    );
    s.delta({ path: a, version: 1, backupFileName: null, backupTime: T(1.5) });
    s.toolUse(
      "Edit",
      { file_path: b, old_string: "", new_string: "X", replace_all: true },
      { timestamp: T(3), resultTimestamp: T(4), toolUseResult: { type: "update", originalFile: "ab\n" } },
    );
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a).after).toEqual({ state: "known", text: "X\n" });
    expect(at(fileEdits, b).after).toEqual({ state: "unknown", reason: "old_string_missing" });
  });

  it("R71: a v2 backup between two ops re-anchors the replay", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse("Edit", { file_path: a, old_string: "one", new_string: "two" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.delta({ path: a, version: 1, backupFileName: "r1@v1", backupTime: T(1.5) });
    s.backupFile("r1@v1", "one\n");
    // a shell command added a line; the next instruction's snapshot holds it
    s.snapshot({ [a]: { backupFileName: "r1@v2", version: 2, backupTime: T(5) } });
    s.backupFile("r1@v2", "two\nshell\n");
    s.toolUse("Edit", { file_path: a, old_string: "shell", new_string: "SHELL" }, { timestamp: T(6), resultTimestamp: T(7) });
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "known", text: "one\n" },
      after: { state: "known", text: "two\nSHELL\n" },
      source: "checkpoint",
    });
  });

  it("R71: a backup after the last op is not used for after", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse("Edit", { file_path: a, old_string: "one", new_string: "two" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.delta({ path: a, version: 1, backupFileName: "l1@v1", backupTime: T(1.5) });
    s.backupFile("l1@v1", "one\n");
    s.snapshot({ [a]: { backupFileName: "l1@v2", version: 2, backupTime: T(5) } });
    s.backupFile("l1@v2", "other\n");
    s.snapshot({ [a]: { backupFileName: null, version: 3, backupTime: T(6) } }); // worktree removed
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a).after).toEqual({ state: "known", text: "two\n" });
  });

  it("R71: a missing old_string makes after unknown old_string_missing; a later Write makes it known again", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const b = `${w}/b.ts`;
    for (const [i, p] of [a, b].entries()) {
      s.toolUse(
        "Edit",
        { file_path: p, old_string: "beta", new_string: "gamma" },
        { timestamp: T(10 * i + 1), resultTimestamp: T(10 * i + 2), toolUseResult: { type: "update", originalFile: "alpha\n" } },
      );
    }
    s.toolUse("Write", { file_path: b, content: "w\n" }, { timestamp: T(20), resultTimestamp: T(21) });
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "known", text: "alpha\n" },
      after: { state: "unknown", reason: "old_string_missing" },
      source: "none",
      hunks: null,
      afterRanges: null,
    });
    expect(at(fileEdits, b)).toMatchObject({
      after: { state: "known", text: "w\n" },
      source: "edit_input",
    });
  });

  it("R71: after an op becomes unknown, the backup window still advances (an old v2 backup is not reused for a later op)", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.delta({ path: a, version: 1, backupFileName: "k@v1", backupTime: T(0.5) });
    s.backupFile("k@v1", "base\n");
    s.snapshot({ [a]: { backupFileName: "k@v2", version: 2, backupTime: T(1) } });
    s.backupFile("k@v2", "X marker\n");
    s.toolUse("Edit", { file_path: a, old_string: "nothere", new_string: "z" }, { timestamp: T(2), resultTimestamp: T(3) });
    s.toolUse("Edit", { file_path: a, old_string: "marker", new_string: "MARKER" }, { timestamp: T(4), resultTimestamp: T(5) });
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "known", text: "base\n" },
      after: { state: "unknown", reason: "old_string_missing" },
      source: "none",
    });
  });

  it("R70/R71: a first edit with a missing result keeps v1 as before, and after is unknown no_result", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse("Edit", { file_path: a, old_string: "one", new_string: "two" }, { timestamp: T(1), result: "missing" });
    s.delta({ path: a, version: 1, backupFileName: "m@v1", backupTime: T(1.5) });
    s.backupFile("m@v1", "one\n");
    const { fileEdits } = await run(home, s);
    expect(fileEdits).toEqual([
      {
        path: a,
        activitySeqs: [1],
        before: { state: "known", text: "one\n" },
        after: { state: "unknown", reason: "no_result" },
        source: "none",
        hunks: null,
        afterRanges: null,
        shellMentionAfterLastEdit: false,
        diffTimedOut: false,
      },
    ]);
  });

  it("R71: after a missing edit, a backup taken before the next edit's call is not that edit's anchor; the backup taken for it is", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const b = `${w}/b.ts`;
    // a: the backup sits between the missing edit and the next edit's call
    s.toolUse("Edit", { file_path: a, old_string: "zero", new_string: "one" }, { timestamp: T(1), result: "missing" });
    s.snapshot({ [a]: { backupFileName: "pa@v2", version: 2, backupTime: T(2) } });
    s.backupFile("pa@v2", "anchor\n");
    s.toolUse("Edit", { file_path: a, old_string: "anchor", new_string: "done" }, { timestamp: T(3), resultTimestamp: T(4) });
    // b: the backup sits between the next edit's call and its result
    s.toolUse("Edit", { file_path: b, old_string: "zero", new_string: "one" }, { timestamp: T(5), result: "missing" });
    s.toolUse("Edit", { file_path: b, old_string: "anchor", new_string: "done" }, { timestamp: T(6), resultTimestamp: T(7) });
    s.snapshot({ [b]: { backupFileName: "pb@v2", version: 2, backupTime: T(6.5) } });
    s.backupFile("pb@v2", "anchor\n");
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a).after).toEqual({ state: "unknown", reason: "no_result" });
    expect(at(fileEdits, b).after).toEqual({ state: "known", text: "done\n" });
  });

  it("R70/R71: a backup whose time equals an edit's doneAt is not before; it is the next edit's anchor", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse("Edit", { file_path: a, old_string: "one", new_string: "two" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.delta({ path: a, version: 1, backupFileName: "eq@v1", backupTime: T(2) });
    s.backupFile("eq@v1", "two\n");
    s.toolUse("Edit", { file_path: a, old_string: "two", new_string: "three" }, { timestamp: T(3), resultTimestamp: T(4) });
    // b: a backup at the last edit's doneAt already holds that edit, so it is not its anchor
    const b = `${w}/b.ts`;
    s.toolUse("Edit", { file_path: b, old_string: "one", new_string: "two" }, { timestamp: T(5), resultTimestamp: T(6) });
    s.delta({ path: b, version: 1, backupFileName: "eqb@v1", backupTime: T(5.5) });
    s.backupFile("eqb@v1", "one\n");
    s.snapshot({ [b]: { backupFileName: "eqb@v2", version: 2, backupTime: T(6) } });
    s.backupFile("eqb@v2", "two\n");
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "unknown", reason: "no_base" },
      after: { state: "known", text: "three\n" },
      source: "edit_input",
    });
    expect(at(fileEdits, b)).toMatchObject({
      before: { state: "known", text: "one\n" },
      after: { state: "known", text: "two\n" },
    });
  });

  it("R71: equal doneAt replays in seq order; a result without a timestamp uses the edit's time", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse(
      "Edit",
      { file_path: a, old_string: "one", new_string: "two" },
      { timestamp: T(1), resultTimestamp: T(4), toolUseResult: { type: "update", originalFile: "one\n" } },
    );
    s.toolUse("Edit", { file_path: a, old_string: "two", new_string: "three" }, { timestamp: T(2), resultTimestamp: T(4) });
    s.toolUse("Edit", { file_path: a, old_string: "three", new_string: "four" }, { timestamp: T(5), resultTimestamp: null });
    s.toolUse("Edit", { file_path: a, old_string: "four", new_string: "five" }, { timestamp: T(6), resultTimestamp: T(7) });
    const { fileEdits, activities } = await run(home, s);
    expect(activities[2]!.resultAt).toBeNull();
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "known", text: "one\n" },
      after: { state: "known", text: "five\n" },
      activitySeqs: [1, 2, 3, 4],
    });
  });

  it("R71: after an ok result without a timestamp, the next edit's window starts at its own call time", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse(
      "Edit",
      { file_path: a, old_string: "one", new_string: "two" },
      { timestamp: T(1), resultTimestamp: null, toolUseResult: { type: "update", originalFile: "one\nx\n" } },
    );
    // v1 holds the content before the first edit; it was taken after that edit's call time (its doneAt)
    s.delta({ path: a, version: 1, backupFileName: "nt@v1", backupTime: T(1.5) });
    s.backupFile("nt@v1", "one\nx\n");
    s.toolUse("Edit", { file_path: a, old_string: "x", new_string: "y" }, { timestamp: T(3), resultTimestamp: T(4) });
    const { fileEdits, activities } = await run(home, s);
    expect(activities[0]!.resultAt).toBeNull();
    expect(at(fileEdits, a)).toMatchObject({
      before: { state: "known", text: "one\nx\n" },
      after: { state: "known", text: "two\ny\n" },
    });
  });

  it("R84: keeps earlier untimed edit when a later-done op was called earlier", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    // op2 is called first (T2) but finishes last (T12); op1 has no result time, so its doneAt is its call (T10)
    s.toolUse("Edit", { file_path: a, old_string: "two", new_string: "three" }, { timestamp: T(2), resultTimestamp: T(12) });
    s.toolUse(
      "Edit",
      { file_path: a, old_string: "one", new_string: "two" },
      { timestamp: T(10), resultTimestamp: null, toolUseResult: { type: "update", originalFile: "one\n" } },
    );
    // a stale v2 backup taken between op2's call and op1's doneAt must not replace op1's effect
    s.delta({ path: a, version: 2, backupFileName: "stale@v2", backupTime: T(5) });
    s.backupFile("stale@v2", "one\n");
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a).after).toEqual({ state: "known", text: "three\n" });
  });

  it("R69: a backupFileName with '/' or '..' is not read and is counted in unusableBackups", async () => {
    const { home, w, s } = setup();
    const [a, b, c, d] = ["a", "b", "c", "d"].map((n) => `${w}/${n}.ts`) as [string, string, string, string];
    s.snapshot({
      [a]: { backupFileName: "../evil@v1", version: 1, backupTime: T(0.5) },
      [b]: { backupFileName: "x/evil@v1", version: 1, backupTime: T(0.5) },
      [c]: { backupFileName: "gone@v1", version: 1, backupTime: T(0.5) }, // valid name, no file
      [d]: { backupFileName: "notes.txt", version: 1, backupTime: T(0.5) }, // in the folder, wrong name
    });
    s.backupFile("../evil@v1", "EVIL\n");
    s.backupFile("x/evil@v1", "EVIL\n");
    s.backupFile("notes.txt", "NOTES\n");
    for (const [i, p] of [a, b, c, d].entries()) {
      s.toolUse(
        "Edit",
        { file_path: p, old_string: "orig", new_string: "next" },
        { timestamp: T(10 * i + 1), resultTimestamp: T(10 * i + 2), toolUseResult: { type: "update", originalFile: "orig\n" } },
      );
    }
    const { fileEdits, unusableBackups } = await run(home, s);
    for (const p of [a, b, c, d]) {
      expect(at(fileEdits, p)).toMatchObject({
        before: { state: "known", text: "orig\n" },
        after: { state: "known", text: "next\n" },
        source: "edit_input",
      });
    }
    expect(unusableBackups).toBe(4);
  });

  it("R69: backups are read only from the session's own folder under file-history", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.delta({ path: a, version: 1, backupFileName: "dot@v1", backupTime: T(1.5) });
    s.backupFile("../../dot@v1", "DOT\n"); // <home>/.claude/dot@v1
    s.toolUse(
      "Edit",
      { file_path: a, old_string: "orig", new_string: "next" },
      { timestamp: T(1), resultTimestamp: T(2), toolUseResult: { type: "update", originalFile: "orig\n" } },
    );
    const { file } = s.write();
    const scan = await scanSession(home, file);
    const activities = collectActivities(scan.uses, scan.results, scan.instructions, scan.summary.startedAt);
    // a session id that climbs out of file-history must not reach <home>/.claude
    const r = await buildFileEdits({ home, sessionId: "..", uses: scan.uses, results: scan.results, backups: scan.backups, activities });
    expect(r.fileEdits[0]).toMatchObject({ before: { state: "known", text: "orig\n" }, source: "edit_input" });
    expect(r.unusableBackups).toBe(1);
  });

  it.each(["the backup", "the session's folder"])("R381: a backup is not read when %s is a link to another place", async (which) => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    editWithV1(s, a, "aaaa@v1", 1);
    s.backupFile("aaaa@v1", "OTHER\n");
    s.write();
    const dir = join(home, ".claude", "file-history", s.sessionId);
    const moved = which === "the backup" ? join(dir, "aaaa@v1") : dir;
    renameSync(moved, join(home, "elsewhere"));
    symlinkSync(join(home, "elsewhere"), moved);
    const { fileEdits, unusableBackups } = await run(home, s);
    expect(at(fileEdits, a).before).toEqual({ state: "known", text: "orig\n" });
    expect(unusableBackups).toBe(1);
  });

  it("R69: a FIFO or a folder at the backup path is not read and counts as unusable", async () => {
    const { home, w, s } = setup();
    const [a, b, c] = ["a", "b", "c"].map((n) => `${w}/${n}.ts`) as [string, string, string];
    editWithV1(s, a, "fifo@v1", 1);
    editWithV1(s, b, "dir@v1", 3);
    editWithV1(s, c, "plain@v1", 5);
    s.backupFile("plain@v1", "orig\n");
    const historyDir = join(home, ".claude", "file-history", s.sessionId);
    mkdirSync(join(historyDir, "dir@v1"), { recursive: true });
    let rescue: NodeJS.Timeout | undefined;
    try {
      execFileSync("mkfifo", [join(historyDir, "fifo@v1")]);
      // A reader blocked on the FIFO would hang the test: a writer that opens and closes it ends such a read with EOF.
      rescue = setInterval(() => {
        try {
          closeSync(openSync(join(historyDir, "fifo@v1"), fsConstants.O_WRONLY | fsConstants.O_NONBLOCK));
        } catch {
          // ENXIO: nobody is reading
        }
      }, 200);
    } catch {
      // no mkfifo on this platform: the folder and plain cases still run
    }
    try {
      const { fileEdits, unusableBackups } = await run(home, s);
      for (const p of [a, b]) {
        expect(at(fileEdits, p)).toMatchObject({ before: { state: "known", text: "orig\n" }, source: "edit_input" });
      }
      expect(at(fileEdits, c)).toMatchObject({ before: { state: "known", text: "orig\n" }, source: "checkpoint" });
      expect(unusableBackups).toBe(2);
    } finally {
      clearInterval(rescue);
    }
  });

  it("R69: a backup larger than the per-file cap is not read and counts as unusable", async () => {
    const { home, w, s } = setup();
    const [a, b] = ["a", "b"].map((n) => `${w}/${n}.ts`) as [string, string];
    editWithV1(s, a, "fits@v1", 1);
    s.backupFile("fits@v1", "orig\n"); // 5 bytes
    editWithV1(s, b, "big@v1", 3);
    s.backupFile("big@v1", "orig\nmore\n"); // 10 bytes
    const { fileEdits, unusableBackups } = await run(home, s, { backupFileMaxBytes: 5 });
    expect(at(fileEdits, a).source).toBe("checkpoint");
    expect(at(fileEdits, b)).toMatchObject({ before: { state: "known", text: "orig\n" }, source: "edit_input" });
    expect(unusableBackups).toBe(1);
  });

  it("R69: backups past the per-session total cap are not read and count as unusable", async () => {
    const { home, w, s } = setup();
    const [a, b, c] = ["a", "b", "c"].map((n) => `${w}/${n}.ts`) as [string, string, string];
    for (const [i, p] of [a, b, c].entries()) {
      editWithV1(s, p, `t${i}@v1`, 1 + 2 * i);
      s.backupFile(`t${i}@v1`, "orig\n"); // 5 bytes each; files are handled in path order
    }
    const { fileEdits, unusableBackups } = await run(home, s, { backupTotalMaxBytes: 10 });
    expect(at(fileEdits, a).source).toBe("checkpoint");
    expect(at(fileEdits, b).source).toBe("checkpoint"); // 10 bytes in all: at the cap, not over it
    expect(at(fileEdits, c)).toMatchObject({ before: { state: "known", text: "orig\n" }, source: "edit_input" });
    expect(unusableBackups).toBe(1);
  });

  it("R69/R71: an unreadable latest backup in the window gives way to the next readable one and is counted once", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse("Edit", { file_path: a, old_string: "one", new_string: "two" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.delta({ path: a, version: 1, backupFileName: "u@v1", backupTime: T(1.5) });
    s.backupFile("u@v1", "one\n");
    s.snapshot({ [a]: { backupFileName: "u@v2", version: 2, backupTime: T(3) } });
    s.backupFile("u@v2", "two\nshell\n");
    s.snapshot({ [a]: { backupFileName: "u@v3", version: 3, backupTime: T(4) } }); // no backup file
    s.toolUse("Edit", { file_path: a, old_string: "shell", new_string: "SHELL" }, { timestamp: T(5), resultTimestamp: T(6) });
    s.toolUse("Edit", { file_path: a, old_string: "SHELL", new_string: "Shell" }, { timestamp: T(7), resultTimestamp: T(8) });
    const { fileEdits, unusableBackups } = await run(home, s);
    expect(at(fileEdits, a).after).toEqual({ state: "known", text: "two\nShell\n" });
    expect(unusableBackups).toBe(1);
  });

  it("R69: the same file and version seen twice uses the last; a backup without a readable time is not used", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const b = `${w}/b.ts`;
    s.snapshot({ [a]: { backupFileName: "old@v1", version: 1, backupTime: T(0.5) } });
    s.backupFile("old@v1", "old\n");
    s.delta({ path: a, version: 1, backupFileName: "new@v1", backupTime: T(0.6) });
    s.backupFile("new@v1", "new\n");
    s.toolUse("Edit", { file_path: a, old_string: "new", new_string: "newer" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.record({
      type: "file-history-snapshot",
      timestamp: undefined,
      messageId: "snap-no-time",
      snapshot: { trackedFileBackups: { [b]: { backupFileName: "nt@v1", version: 1, backupTime: "not a time" } } },
    });
    s.backupFile("nt@v1", "untimed\n");
    s.toolUse(
      "Edit",
      { file_path: b, old_string: "orig", new_string: "next" },
      { timestamp: T(3), resultTimestamp: T(4), toolUseResult: { type: "update", originalFile: "orig\n" } },
    );
    const { fileEdits, unusableBackups } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({ before: { state: "known", text: "new\n" }, source: "checkpoint" });
    expect(at(fileEdits, b)).toMatchObject({ before: { state: "known", text: "orig\n" }, source: "edit_input" });
    expect(unusableBackups).toBe(0);
  });

  it("R68/R69: a file_path through a symlinked folder matches backups keyed by realParentDir", async () => {
    const { home, s } = setup();
    const real = join(home, "real", "src");
    mkdirSync(real, { recursive: true });
    symlinkSync(join(home, "real"), join(home, "link"));
    const viaLink = join(home, "link", "src", "a.ts");
    s.toolUse("Edit", { file_path: viaLink, old_string: "one", new_string: "two" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.snapshot({ "src/a.ts": { backupFileName: "sy@v1", version: 1, backupTime: T(1.5), realParentDir: real } });
    s.backupFile("sy@v1", "one\n");
    const { fileEdits } = await run(home, s);
    expect(fileEdits).toHaveLength(1);
    expect(fileEdits[0]).toMatchObject({
      path: join(real, "a.ts"),
      before: { state: "known", text: "one\n" },
      after: { state: "known", text: "two\n" },
      source: "checkpoint",
    });
  });

  it("R68: error results are skipped; a missing result makes after unknown no_result", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const b = `${w}/b.ts`;
    s.toolUse("Write", { file_path: a, content: "one\n" }, { timestamp: T(1), resultTimestamp: T(2), toolUseResult: { type: "create" } });
    s.toolUse("Edit", { file_path: a, old_string: "one", new_string: "bad" }, { timestamp: T(3), resultTimestamp: T(4), result: "error" });
    s.toolUse("Edit", { file_path: a, old_string: "one", new_string: "two" }, { timestamp: T(5), resultTimestamp: T(6) });
    s.toolUse("Write", { file_path: b, content: "x\n" }, { timestamp: T(7), resultTimestamp: T(8), toolUseResult: { type: "create" } });
    s.toolUse("Edit", { file_path: b, old_string: "x", new_string: "y" }, { timestamp: T(9), result: "missing" });
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a)).toMatchObject({ activitySeqs: [1, 3], after: { state: "known", text: "two\n" } });
    expect(at(fileEdits, b)).toMatchObject({
      activitySeqs: [4, 5],
      before: { state: "known", text: null },
      after: { state: "unknown", reason: "no_result" },
      source: "none",
    });
  });

  it("R76: a file whose only edit has a missing result is listed with after unknown no_result", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    s.toolUse("Write", { file_path: a, content: "x\n" }, { timestamp: T(1), result: "missing" });
    const { fileEdits } = await run(home, s);
    expect(fileEdits).toEqual([
      {
        path: a,
        activitySeqs: [1],
        before: { state: "unknown", reason: "no_base" },
        after: { state: "unknown", reason: "no_result" },
        source: "none",
        hunks: null,
        afterRanges: null,
        shellMentionAfterLastEdit: false,
        diffTimedOut: false,
      },
    ]);
  });

  it("R68: originalFile beyond the budget is dropped and counted", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const b = `${w}/b.ts`;
    s.toolUse(
      "Edit",
      { file_path: a, old_string: "short", new_string: "s" },
      { timestamp: T(1), resultTimestamp: T(2), toolUseResult: { type: "update", originalFile: "short\n" } },
    );
    s.toolUse(
      "Edit",
      { file_path: b, old_string: "long", new_string: "l" },
      { timestamp: T(3), resultTimestamp: T(4), toolUseResult: { type: "update", originalFile: "a much longer text\n" } },
    );
    const { fileEdits, scan } = await run(home, s, { originalFileBudgetBytes: 10 });
    expect(scan.info.droppedOriginalFiles).toBe(1);
    expect(at(fileEdits, a)).toMatchObject({ before: { state: "known", text: "short\n" }, after: { state: "known", text: "s\n" } });
    expect(at(fileEdits, b)).toMatchObject({
      before: { state: "unknown", reason: "no_base" },
      after: { state: "unknown", reason: "no_base" },
      source: "none",
    });
  });

  it("R68: a relative file_path resolves against the record cwd", async () => {
    const { home, w, s } = setup();
    const other = join(home, "other");
    s.toolUse(
      "Edit",
      { file_path: "src/a.ts", old_string: "one", new_string: "two" },
      { timestamp: T(1), resultTimestamp: T(2), toolUseResult: { type: "update", originalFile: "one\n" } },
    );
    s.record({
      type: "assistant",
      cwd: other,
      timestamp: T(3),
      message: { role: "assistant", content: [{ type: "tool_use", id: "rel-2", name: "Write", input: { file_path: "b.ts", content: "b\n" } }] },
    });
    s.record({
      type: "user",
      cwd: other,
      timestamp: T(4),
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "rel-2", content: "ok" }] },
    });
    const { fileEdits } = await run(home, s);
    expect(fileEdits.map((e) => e.path)).toEqual([join(other, "b.ts"), join(w, "src", "a.ts")]);
    expect(at(fileEdits, join(w, "src", "a.ts")).after).toEqual({ state: "known", text: "two\n" });
  });

  it("R72: a later Bash naming the file sets shellMentionAfterLastEdit; an earlier one does not", async () => {
    const { home, w, s } = setup();
    const a = `${w}/src/a.ts`;
    const b = `${w}/src/b.ts`;
    s.toolUse("Bash", { command: "cat src/a.ts src/b.ts" }, { timestamp: T(1), resultTimestamp: T(2) });
    for (const [i, p] of [a, b].entries()) {
      s.toolUse(
        "Edit",
        { file_path: p, old_string: "one", new_string: "two" },
        { timestamp: T(2 * i + 3), resultTimestamp: T(2 * i + 4), toolUseResult: { type: "update", originalFile: "one\n" } },
      );
    }
    s.toolUse("Bash", { command: "git status" }, { timestamp: T(7), resultTimestamp: T(8) });
    s.subagent("fmt").toolUse("Bash", { command: "sed -i '' s/two/2/ src/b.ts" }, { timestamp: T(9), resultTimestamp: T(10) });
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a).shellMentionAfterLastEdit).toBe(false);
    expect(at(fileEdits, b).shellMentionAfterLastEdit).toBe(true);
  });

  it("R73: source is checkpoint with a v1 backup and edit_input with originalFile", async () => {
    const { home, w, s } = setup();
    const a = `${w}/a.ts`;
    const b = `${w}/b.ts`;
    s.toolUse("Edit", { file_path: a, old_string: "one", new_string: "two" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.delta({ path: a, version: 1, backupFileName: "src@v1", backupTime: T(1.5) });
    s.backupFile("src@v1", "one\n");
    s.toolUse(
      "Edit",
      { file_path: b, old_string: "one", new_string: "two" },
      { timestamp: T(3), resultTimestamp: T(4), toolUseResult: { type: "update", originalFile: "one\n" } },
    );
    const { fileEdits } = await run(home, s);
    expect(at(fileEdits, a).source).toBe("checkpoint");
    expect(at(fileEdits, b).source).toBe("edit_input");
    for (const e of fileEdits) {
      expect(e.hunks).toEqual([{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-one", "+two"] }]);
      expect(e.afterRanges).toEqual([{ start: 1, end: 1 }]);
    }
  });

  it("R76: files with an ok or missing edit are listed (error-only files are not), sorted by path", async () => {
    const { home, w, s } = setup();
    s.toolUse("Write", { file_path: `${w}/z.ts`, content: "z\n" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.toolUse("Write", { file_path: `${w}/m.ts`, content: "m\n" }, { timestamp: T(3), resultTimestamp: T(4), result: "error" });
    s.toolUse("Write", { file_path: `${w}/a.ts`, content: "a\n" }, { timestamp: T(5), result: "missing" });
    s.toolUse("Read", { file_path: `${w}/r.ts` }, { timestamp: T(6), resultTimestamp: T(7) });
    const { fileEdits } = await run(home, s);
    expect(fileEdits.map((e) => e.path)).toEqual([`${w}/a.ts`, `${w}/z.ts`]);
  });
});
