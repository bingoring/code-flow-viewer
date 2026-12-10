import { describe, it, expect, afterEach } from "vitest";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { installFakeClaude, readFakeClaudeLast } from "../../helpers/fakeClaude";
import { waitFor } from "../../helpers/wait";
import { isAlive, killAll } from "../../helpers/proc";
import { ENV_ALLOWLIST } from "../../../src/server/env";
import { buildClaudeArgs, runClaude, withTail, type AnalyzerCall } from "../../../src/server/analyzer/runClaude";

const SCHEMA = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
let t: TestHome;
afterEach(async () => {
  const last = t ? readFakeClaudeLast(t) : null;
  if (last) await killAll({ pids: [last.pid, ...(last.childPid ? [last.childPid] : [])] });
  t?.cleanup();
});
const call = (over: Partial<AnalyzerCall> = {}): AnalyzerCall => ({ prompt: "hello", jsonSchema: SCHEMA, cwd: t.home, timeoutMs: 10_000, ...over });
const fakeGone = () => { const l = readFakeClaudeLast(t); return l !== null && !isAlive(l.pid); };

describe("runClaude", () => {
  it("builds the fixed argument list (R26)", () => {
    t = makeTestHome();
    expect(buildClaudeArgs(call({ addDirs: ["/a", "/b"], model: "m", maxTurns: 3 }))).toEqual([
      "-p", "--restricted", "--safe-mode", "--strict-mcp-config", "--tools", "Read,Grep,Glob",
      "--no-session-persistence", "--output-format", "stream-json", "--verbose",
      "--json-schema", JSON.stringify(SCHEMA), "--add-dir", "/a", "--add-dir", "/b", "--model", "m", "--max-turns", "3",
    ]);
  });

  it("returns structured output, counts tools, filters env, tolerates stderr (R4, R29, R30)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t); const spawned: number[] = [];
    const out = await runClaude(call({ onSpawn: (pid) => spawned.push(pid) }), { claudePath: fake, env: { ...t.env, CFV_SENTINEL: "1", CLAUDECODE: "1" } });
    expect(out).toMatchObject({ ok: true, structuredOutput: { ok: true }, numTurns: 2, toolCalls: 2 });
    const last = readFakeClaudeLast(t)!;
    expect(spawned).toEqual([last.pid]);
    expect(last.stdin).toBe("hello");
    // macOS CoreFoundation adds __CF_USER_TEXT_ENCODING in the child; it is not inherited from the parent.
    const keys = last.envKeys.filter((k) => k !== "__CF_USER_TEXT_ENCODING");
    for (const k of keys) expect(ENV_ALLOWLIST as readonly string[]).toContain(k);
    expect(keys).toEqual(expect.arrayContaining(["HOME", "PATH"]));
    expect(keys).not.toContain("CFV_SENTINEL");
    expect(keys).not.toContain("CLAUDECODE");
  });

  it("fails the start check and kills the process group (R28, R31)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "bad-init" });
    const out = await runClaude(call(), { claudePath: fake, env: t.env });
    expect(out).toMatchObject({ ok: false, failure: "start_check_failed" });
    expect(await waitFor(fakeGone, 5000)).toBe(true);
  });

  it("rejects a result that came without system/init (R28)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "no-init" });
    const out = await runClaude(call(), { claudePath: fake, env: t.env });
    expect(out).toMatchObject({ ok: false, failure: "start_check_failed" });
    expect(!out.ok && out.detail).toContain("system/init");
  });

  it("times out and cancels (R30, R31)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "hang" });
    expect(await runClaude(call({ timeoutMs: 2000 }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "timeout" });
    expect(await waitFor(fakeGone, 5000)).toBe(true);
    const ac = new AbortController(); setTimeout(() => ac.abort(), 1000);
    expect(await runClaude(call({ signal: ac.signal }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "cancelled" });
  });

  it("kills the whole process group and escalates to SIGKILL (R27, R31)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "stubborn" });
    expect(await runClaude(call({ timeoutMs: 2000 }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "timeout" });
    const last = readFakeClaudeLast(t)!;
    expect(await waitFor(() => !isAlive(last.pid) && !isAlive(last.childPid!), 6000)).toBe(true);
  });

  it("does not spawn when already aborted, and reports spawn errors (R30)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t);
    const ac = new AbortController(); ac.abort();
    expect(await runClaude(call({ signal: ac.signal }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "cancelled" });
    expect(readFakeClaudeLast(t)).toBeNull();
    const missing = await runClaude(call(), { claudePath: `${t.home}/no-such-claude`, env: t.env });
    expect(missing).toMatchObject({ ok: false, failure: "process_exit" });
    expect(!missing.ok && missing.detail).toContain("ENOENT");
  });

  it("separates process exit from schema mismatch (R30)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "exit1" });
    const exit = await runClaude(call(), { claudePath: fake, env: t.env });
    expect(exit).toMatchObject({ ok: false, failure: "process_exit" });
    expect(!exit.ok && exit.detail).toContain("boom");
    installFakeClaude(t, { name: "no-structured" });
    expect(await runClaude(call(), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "schema_mismatch" });
    installFakeClaude(t, { name: "error-result" });
    const err = await runClaude(call(), { claudePath: fake, env: t.env });
    expect(!err.ok && err.detail).toContain("error_max_turns");
  });

  it("resolves process_exit when spawn throws synchronously (R30)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t);
    const out = await runClaude(call({ cwd: fake }), { claudePath: fake, env: t.env });
    expect(out).toMatchObject({ ok: false, failure: "process_exit" });
    expect(!out.ok && out.detail).toContain("ENOTDIR");
  });

  it("resolves process_exit and kills the group when onSpawn throws (R30)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "hang" }); let pid = 0;
    const out = await runClaude(call({ onSpawn: (p) => { pid = p; throw new Error("db down"); } }), { claudePath: fake, env: t.env });
    expect(out).toMatchObject({ ok: false, failure: "process_exit" });
    expect(await waitFor(() => !isAlive(pid), 6000)).toBe(true);
    const last = readFakeClaudeLast(t);
    if (last) expect(await waitFor(() => !isAlive(last.pid), 6000)).toBe(true);
  });

  it("keeps the latest stderr within 500 chars (R30)", () => {
    const d = withTail("끝 코드 1", "x".repeat(2000) + "END");
    expect(d.length).toBeLessThanOrEqual(500);
    expect(d.endsWith("END")).toBe(true);
    expect(d.startsWith("끝 코드 1 ")).toBe(true);
  });
});
