import { afterEach, describe, expect, it } from "vitest";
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
});
