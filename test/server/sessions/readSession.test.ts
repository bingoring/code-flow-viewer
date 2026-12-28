import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome } from "../../helpers/testHome";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { materializeShop } from "../../helpers/exampleRepos";
import { readSession, scanSession } from "../../../src/server/sessions/readSession";

const homes: { cleanup(): void }[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) h.cleanup();
});
function newHome() {
  const t = makeTestHome();
  homes.push(t);
  return t;
}
const CWD = "/work/acme/example-shop";
const T = (s: number) => new Date(Date.parse("2026-02-01T00:00:00.000Z") + s * 1000).toISOString();

describe("readSession", () => {
  it("R65: numbering with compaction and queued prompts", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("첫 지시");
    s.record({ type: "system", subtype: "compact_boundary" });
    s.record({ type: "user", isCompactSummary: true, message: { role: "user", content: "요약…" } });
    s.record({ type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", prompt: "<task-notification>done</task-notification>" } });
    s.queued("둘째 지시");
    s.user("<task-notification>끝</task-notification>");
    s.user("<command-name>/review</command-name><command-args>2-2</command-args>");
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.instructions.map((i) => [i.index, i.source, i.preview])).toEqual([
      [1, "user", "첫 지시"],
      [2, "queued", "둘째 지시"],
      [3, "user", "/review 2-2"],
    ]);
    expect(r.fileEdits).toEqual([]);
  });

  it("R65: Claude Code marker replies are not instructions; numbering and instructionIndex skip them", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.record({ type: "user", timestamp: T(1), message: { role: "user", content: "real" } });
    s.toolUse("Bash", { command: "one" }, { timestamp: T(2) });
    s.record({ type: "user", timestamp: T(3), message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] } });
    s.record({
      type: "user",
      timestamp: T(4),
      message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] },
    });
    s.toolUse("Bash", { command: "after-marker" }, { timestamp: T(5) });
    s.record({ type: "user", timestamp: T(6), message: { role: "user", content: "second" } });
    s.toolUse("Bash", { command: "after-second" }, { timestamp: T(7) });
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.instructions.map((i) => [i.index, i.text])).toEqual([
      [1, "real"],
      [2, "second"],
    ]);
    expect(r.summary.instructionCount).toBe(2);
    expect(r.activities.map((a) => a.instructionIndex)).toEqual([1, 1, 2]);
  });

  it("R66: main and subagent activities merge by time; ties go main, then agent id, then line and block order", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    const b = s.subagent("b-agent");
    const a = s.subagent("a-agent");
    const m1 = s.toolUse("Bash", { command: "m1" }, { timestamp: T(10) });
    const bTie = b.toolUse("Bash", { command: "b-tie" }, { timestamp: T(20) });
    const aTie = a.toolUse("Bash", { command: "a-tie" }, { timestamp: T(20) });
    const mTie = s.toolUse("Bash", { command: "m-tie" }, { timestamp: T(20) });
    const aEarly = a.toolUse("Bash", { command: "a-early" }, { timestamp: T(15) });
    // two blocks in one assistant record keep block order
    s.record({
      type: "assistant",
      timestamp: T(30),
      message: { role: "assistant", content: [
        { type: "tool_use", id: "blk-1", name: "Read", input: { n: 1 } },
        { type: "tool_use", id: "blk-2", name: "Read", input: { n: 2 } },
      ] },
    });
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.activities.map((x) => x.toolUseId)).toEqual([m1, aEarly, mTie, aTie, bTie, "blk-1", "blk-2"]);
    expect(r.activities.map((x) => x.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(r.activities[1]!.actor).toMatchObject({ kind: "subagent", agentId: "a-agent" });
    expect(r.activities[0]!.actor).toEqual({ kind: "main" });
  });

  it("R66: a repeated tool_use id keeps the first; tool_use inside api-request-blob is not an activity", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    const dup = { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "dup-1", name: "Bash", input: { command: "first" } }] } };
    s.record(dup);
    s.record({ ...dup, message: { role: "assistant", content: [{ type: "tool_use", id: "dup-1", name: "Bash", input: { command: "second" } }] } });
    s.record({ type: "api-request-blob", message: { role: "assistant", content: [{ type: "tool_use", id: "blob-1", name: "Bash", input: {} }] } });
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.activities.map((a) => a.toolUseId)).toEqual(["dup-1"]);
    expect(r.activities[0]!.input).toEqual({ command: "first" });
  });

  it("R66: result ok, error and missing; resultAt from the result record", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    s.toolUse("Bash", { command: "a" }, { timestamp: T(10), result: "ok" });
    s.toolUse("Bash", { command: "b" }, { timestamp: T(20), result: "error" });
    s.toolUse("Bash", { command: "c" }, { timestamp: T(30), result: "missing" });
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.activities.map((a) => a.result)).toEqual(["ok", "error", "missing"]);
    expect(r.activities[0]!.resultAt).not.toBeNull();
    expect(r.activities[0]!.resultAt).toBe("2026-01-01T00:00:01.000Z");
    expect(r.activities[2]!.resultAt).toBeNull();
  });

  it("R66: a tool use is paired only with a tool_result from its own file (main session or the same subagent file)", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    const sub = s.subagent("sa");
    const m = s.toolUse("Bash", { command: "main" }, { timestamp: T(1), result: "missing" });
    const x = sub.toolUse("Bash", { command: "sub" }, { timestamp: T(2), result: "error" });
    const resultFor = (id: string) => ({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "done" }] } });
    s.record(resultFor(x)); // an ok result for the subagent's tool use, in the main file
    sub.record(resultFor(m)); // an ok result for the main tool use, in the subagent file
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.activities.map((a) => [a.toolUseId, a.result])).toEqual([
      [m, "missing"],
      [x, "error"],
    ]);
  });

  it("R66: the same tool_use id in the main session and a subagent is one activity (the first) with the main file's result only", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    const sub = s.subagent("sa");
    const m = s.toolUse("Bash", { command: "main" }, { timestamp: T(1), result: "missing" });
    // The subagent file repeats the id with its own ok result.
    sub.record({ type: "assistant", timestamp: T(2), message: { role: "assistant", content: [{ type: "tool_use", id: m, name: "Bash", input: { command: "again" } }] } });
    sub.record({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: m, content: "done" }] } });
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.activities.map((a) => [a.toolUseId, a.actor.kind, a.input, a.result])).toEqual([[m, "main", { command: "main" }, "missing"]]);
  });

  it("R66: inputPreview is the input JSON cut at 200 code points; input keeps the whole object", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    const input = { command: "가".repeat(300) };
    s.toolUse("Bash", input);
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    const a = r.activities[0]!;
    expect(Array.from(a.inputPreview)).toHaveLength(200);
    expect(JSON.stringify(input).startsWith(a.inputPreview)).toBe(true);
    expect(a.input).toEqual(input);
  });

  it("R66: instructionIndex is the last instruction at or before the activity, else 0", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.toolUse("Bash", { command: "before" }, { timestamp: T(1) });
    s.record({ type: "user", timestamp: T(5), message: { role: "user", content: "one" } });
    s.toolUse("Bash", { command: "after-one" }, { timestamp: T(6) });
    s.record({ type: "user", timestamp: T(10), message: { role: "user", content: "two" } });
    s.toolUse("Bash", { command: "at-two" }, { timestamp: T(10) });
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.activities.map((a) => a.instructionIndex)).toEqual([0, 1, 2]);
  });

  it("R66: an activity without a timestamp takes the previous activity's time", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    s.toolUse("Bash", { command: "a" }, { timestamp: T(50) });
    s.record({ type: "assistant", timestamp: "not a time", message: { role: "assistant", content: [{ type: "tool_use", id: "no-ts", name: "Bash", input: {} }] } });
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.activities.map((a) => a.at)).toEqual([T(50), T(50)]);
  });

  it("R65/R66: an instruction without a timestamp takes the last earlier timestamp in the file; with none it counts as before every activity", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.record({ type: "user", timestamp: undefined, message: { role: "user", content: "no time at all" } });
    s.record({ type: "system", timestamp: T(7) });
    s.record({ type: "user", timestamp: undefined, message: { role: "user", content: "after system" } });
    s.toolUse("Bash", { command: "x" }, { timestamp: T(1) });
    const { file } = s.write();
    const scan = await scanSession(t.home, file);
    expect(scan.instructions.map((i) => i.at)).toEqual([null, T(7)]);
    const r = await readSession({ home: t.home, file });
    // the first instruction counts as before every activity; the second (T7) is after the T1 activity
    expect(r.activities[0]!.instructionIndex).toBe(1);
  });

  it("R67: subagent meta is read and cut; a missing meta gives nulls; subagent user records are not instructions", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    const a = s.subagent("a1", { agentType: "x".repeat(50), description: "설".repeat(100) });
    a.user("subagent prompt");
    a.toolUse("Bash", { command: "a" });
    const b = s.subagent("b1");
    b.toolUse("Bash", { command: "b" });
    const { file } = s.write();
    const { rmSync } = await import("node:fs");
    rmSync(file.replace(/\.jsonl$/, "") + "/subagents/agent-b1.meta.json");
    const r = await readSession({ home: t.home, file });
    expect(r.instructions).toHaveLength(1);
    expect(r.info.subagentFiles).toBe(2);
    expect(r.summary.hasSubagents).toBe(true);
    const actors = r.activities.map((x) => x.actor);
    expect(actors).toContainEqual({ kind: "subagent", agentId: "a1", agentType: "x".repeat(40), description: "설".repeat(80) });
    expect(actors).toContainEqual({ kind: "subagent", agentId: "b1", agentType: null, description: null });
  });

  it.each(["a link", "a FIFO"])("R381: a subagent's meta file that is %s gives nulls and does not hold the read up", async (kind) => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    s.subagent("a1", { agentType: "Explore", description: "d" }).toolUse("Bash", { command: "a" });
    const { file } = s.write();
    const meta = `${file.replace(/\.jsonl$/, "")}/subagents/agent-a1.meta.json`;
    renameSync(meta, join(t.home, "elsewhere.json"));
    if (kind === "a link") symlinkSync(join(t.home, "elsewhere.json"), meta);
    else execFileSync("mkfifo", [meta]);
    const r = await readSession({ home: t.home, file });
    expect(r.activities.map((x) => x.actor)).toEqual([{ kind: "subagent", agentId: "a1", agentType: null, description: null }]);
  }, 5000);

  it("R57/R67: a subagent only in a nested workflow folder is read with its meta, and its activities appear", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    const wf = s.subagent("wf1", { agentType: "Explore", description: "look around" }, { folder: "workflows/run-1" });
    wf.user("workflow step");
    wf.toolUse("Bash", { command: "nested" });
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.summary.hasSubagents).toBe(true);
    expect(r.info.subagentFiles).toBe(1);
    expect(r.instructions).toHaveLength(1);
    expect(r.activities.map((a) => [a.actor, (a.input as { command: string }).command])).toEqual([
      [{ kind: "subagent", agentId: "wf1", agentType: "Explore", description: "look around" }, "nested"],
    ]);
  });

  it("R68: originalFile is kept up to the budget; the rest is dropped and counted", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    const a = s.toolUse("Edit", { file_path: "/x/a.ts" }, { toolUseResult: { type: "update", originalFile: "aaaa" } });
    const b = s.toolUse("Edit", { file_path: "/x/b.ts" }, { toolUseResult: { type: "update", originalFile: "bbbbbb" } });
    const { file } = s.write();
    const scan = await scanSession(t.home, file, { originalFileBudgetBytes: 5 });
    expect(scan.results.get(a)!.toolUseResult).toEqual({ type: "update", originalFile: "aaaa" });
    expect(scan.results.get(b)!.toolUseResult).toEqual({ type: "update" });
    expect(scan.info.droppedOriginalFiles).toBe(1);
    expect(scan.results.get(a)!.textHead).toBe("done");
  });

  it("R93: scanSession collects bounded resultTexts when resultTextLimitBytes is specified", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    const a = s.toolUse("Read", { file_path: "/x/a.ts" }, { resultText: "abcdefgh" });
    const b = s.toolUse("Read", { file_path: "/x/b.ts" }, { resultText: "설설" });
    const c = s.toolUse("Read", { file_path: "/x/c.ts" }, { resultText: "short" });
    const { file } = s.write();
    // default: no resultTexts at all
    expect((await scanSession(t.home, file)).resultTexts).toBeUndefined();
    // per-result limit in bytes, cut on a character boundary
    const lim = await scanSession(t.home, file, { resultTextLimitBytes: 4 });
    expect(lim.resultTexts!.get(a)).toBe("abcd");
    expect(lim.resultTexts!.get(b)).toBe("설");
    expect(lim.resultTexts!.get(c)).toBe("shor");
    expect(lim.results.get(a)!.textHead).toBe("abcdefgh"); // textHead is unchanged
    // total budget: the result that crosses it is cut, later ones are dropped once it is used up
    const part = await scanSession(t.home, file, { resultTextLimitBytes: 5, resultTextBudgetBytes: 7 });
    expect(part.resultTexts!.get(a)).toBe("abcde");
    expect(part.resultTexts!.get(b)).toBe(""); // 2 bytes left: not enough for one character
    expect(part.resultTexts!.get(c)).toBe("sh");
    const used = await scanSession(t.home, file, { resultTextLimitBytes: 5, resultTextBudgetBytes: 5 });
    expect([...used.resultTexts!.keys()]).toEqual([a]);
  });

  it("R68: a user record with several tool_result blocks attaches its toolUseResult to none of them", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("go");
    s.record({
      type: "assistant",
      timestamp: T(1),
      message: { role: "assistant", content: [
        { type: "tool_use", id: "pair-1", name: "Edit", input: { file_path: `${CWD}/a.ts`, old_string: "x", new_string: "y" } },
        { type: "tool_use", id: "pair-2", name: "Edit", input: { file_path: `${CWD}/b.ts`, old_string: "x", new_string: "y" } },
      ] },
    });
    // one record-level toolUseResult cannot be told apart between the two blocks
    s.record({
      type: "user",
      timestamp: T(2),
      message: { role: "user", content: [
        { type: "tool_result", tool_use_id: "pair-1", content: "done" },
        { type: "tool_result", tool_use_id: "pair-2", content: "done" },
      ] },
      toolUseResult: { type: "update", originalFile: "x1234\n" },
    });
    const c = s.toolUse("Edit", { file_path: `${CWD}/c.ts`, old_string: "x", new_string: "y" }, {
      timestamp: T(3),
      resultTimestamp: T(4),
      toolUseResult: { type: "update", originalFile: "x5678\n" },
    });
    const { file } = s.write();
    // the budget fits one originalFile: the shared one must not use it up
    const scan = await scanSession(t.home, file, { originalFileBudgetBytes: 6 });
    expect(scan.results.get("pair-1")!.toolUseResult).toBeNull();
    expect(scan.results.get("pair-2")!.toolUseResult).toBeNull();
    expect(scan.results.get("pair-1")!.isError).toBe(false);
    expect(scan.results.get(c)!.toolUseResult).toEqual({ type: "update", originalFile: "x5678\n" });
    expect(scan.info.droppedOriginalFiles).toBe(0);
    const r = await readSession({ home: t.home, file });
    expect(r.fileEdits.map((e) => [e.path, e.before.state])).toEqual([
      [`${CWD}/a.ts`, "unknown"],
      [`${CWD}/b.ts`, "unknown"],
      [`${CWD}/c.ts`, "known"],
    ]);
  });

  it("R59: info counts unknown types and bad lines and lists cliVersions", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD, version: "2.1.334" });
    s.user("go");
    s.record({ type: "brand-new-kind" });
    s.record({ type: "brand-new-kind" });
    s.rawLine("{oops");
    s.record({ type: "user", version: "2.1.340", message: { role: "user", content: "again" } });
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.info).toMatchObject({
      cliVersions: ["2.1.334", "2.1.340"],
      unknownRecords: 2,
      unknownTypes: { "brand-new-kind": 2 },
      badLines: 1,
      oversizedLines: 0,
      subagentFiles: 0,
    });
  });

  it("domain-model §12: the worker debugging session reads as one instruction and two activities", async () => {
    const t = newHome();
    const shop = materializeShop(t.home);
    const s = new SessionBuilder({ home: t.home, cwd: shop.worker });
    s.user("결제가 가끔 실패해요");
    s.toolUse("Bash", { command: "sed -n 1,40p src/gateway-response.ts" });
    s.toolUse("Edit", { file_path: `${shop.worker}/src/gateway-response.ts`, old_string: "a", new_string: "b" }, { toolUseResult: { type: "update", originalFile: "a" } });
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.instructions).toHaveLength(1);
    expect(r.activities.map((a) => a.toolName)).toEqual(["Bash", "Edit"]);
    expect(r.activities[0]!.inputPreview).toContain("gateway-response.ts");
  });

  it("domain-model §12: the parseGatewayResponse fix has before from the repo, the fixed after, a hunk with the new line, source checkpoint", async () => {
    const t = newHome();
    const shop = materializeShop(t.home);
    const target = `${shop.worker}/src/gateway-response.ts`;
    const original = readFileSync(target, "utf8");
    const fixed = original.replace("body.status === 'APPROVED'", "body.status === 'approved'");
    const s = new SessionBuilder({ home: t.home, cwd: shop.worker });
    s.user("결제가 가끔 실패해요");
    s.toolUse("Bash", { command: "sed -n 1,40p src/gateway-response.ts" }, { timestamp: T(1), resultTimestamp: T(2) });
    s.toolUse(
      "Edit",
      { file_path: target, old_string: "body.status === 'APPROVED'", new_string: "body.status === 'approved'" },
      { timestamp: T(3), resultTimestamp: T(4), toolUseResult: { type: "update", originalFile: original } },
    );
    s.delta({ path: target, version: 1, backupFileName: "5b2c7e19a0d4f6c3@v1", backupTime: T(3.5) });
    s.backupFile("5b2c7e19a0d4f6c3@v1", original);
    const { file } = s.write();
    const r = await readSession({ home: t.home, file });
    expect(r.info.unusableBackups).toBe(0);
    expect(r.fileEdits).toHaveLength(1);
    const e = r.fileEdits[0]!;
    expect(e).toMatchObject({
      path: target,
      activitySeqs: [2],
      before: { state: "known", text: original },
      after: { state: "known", text: fixed },
      source: "checkpoint",
      afterRanges: [{ start: 3, end: 3 }],
      shellMentionAfterLastEdit: false,
      diffTimedOut: false,
    });
    expect(e.hunks).toHaveLength(1);
    expect(e.hunks![0]!.lines).toContain("-  if (body.status === 'APPROVED') {");
    expect(e.hunks![0]!.lines).toContain("+  if (body.status === 'approved') {");
  });
});

describe("scanSession collectUuids", () => {
  it("R58: collects user and assistant uuids in file order for the main session and each subagent", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("one");
    s.assistant("two");
    s.record({ type: "system", subtype: "compact_boundary" });
    const sub = s.subagent("ag1");
    sub.user("s1");
    sub.assistant("s2");
    const { file } = s.write();
    const lines = (p: string) => readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { type: string; uuid: string });
    const want = lines(file).filter((r) => r.type === "user" || r.type === "assistant").map((r) => r.uuid);
    const wantSub = lines(file.replace(/\.jsonl$/, "/subagents/agent-ag1.jsonl")).filter((r) => r.type === "user" || r.type === "assistant").map((r) => r.uuid);
    const scan = await scanSession(t.home, file, { collectUuids: true });
    expect(scan.uuids?.main).toEqual(want);
    expect(scan.uuids?.subagents.get("ag1")).toEqual(wantSub);
    expect((await scanSession(t.home, file)).uuids).toBeUndefined();
  });
});
