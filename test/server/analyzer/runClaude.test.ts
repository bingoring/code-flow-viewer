import { describe, it, expect, afterEach } from "vitest";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { installFakeClaude, readFakeClaudeLast } from "../../helpers/fakeClaude";
import { waitFor } from "../../helpers/wait";
import { isAlive, killAll } from "../../helpers/proc";
import { ENV_ALLOWLIST } from "../../../src/server/env";
import { buildClaudeArgs, runClaude, withTail, type AnalyzerCall } from "../../../src/server/analyzer/runClaude";

const SCHEMA = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
let t: TestHome;
// Every home a test made, not only the last one in `t`: some tests make one per call.
const homes: TestHome[] = [];
const home = (): TestHome => {
  const h = makeTestHome();
  homes.push(h);
  return h;
};
afterEach(async () => {
  for (const h of homes.splice(0)) {
    const last = readFakeClaudeLast(h);
    if (last) await killAll({ pids: [last.pid, ...(last.childPid ? [last.childPid] : [])] });
    h.cleanup();
  }
});
const call = (over: Partial<AnalyzerCall> = {}): AnalyzerCall => ({ prompt: "hello", jsonSchema: SCHEMA, cwd: t.home, timeoutMs: 10_000, ...over });
const fakeGone = () => { const l = readFakeClaudeLast(t); return l !== null && !isAlive(l.pid); };

describe("runClaude", () => {
  it("builds the fixed argument list (R26)", () => {
    t = home();
    expect(buildClaudeArgs(call({ addDirs: ["/a", "/b"], model: "m", maxTurns: 3 }))).toEqual([
      "-p", "--restricted", "--safe-mode", "--strict-mcp-config", "--tools", "Read,Grep,Glob",
      "--no-session-persistence", "--output-format", "stream-json", "--verbose",
      "--json-schema", JSON.stringify(SCHEMA), "--add-dir", "/a", "--add-dir", "/b", "--model", "m", "--max-turns", "3",
    ]);
  });

  it("returns structured output, counts tools, filters env, tolerates stderr (R4, R29, R30)", async () => {
    t = home(); const fake = installFakeClaude(t); const spawned: number[] = [];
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
    t = home(); const fake = installFakeClaude(t, { name: "bad-init" });
    const out = await runClaude(call(), { claudePath: fake, env: t.env });
    expect(out).toMatchObject({ ok: false, failure: "start_check_failed" });
    expect(await waitFor(fakeGone, 5000)).toBe(true);
  });

  it("rejects a result that came without system/init (R28)", async () => {
    t = home(); const fake = installFakeClaude(t, { name: "no-init" });
    const out = await runClaude(call(), { claudePath: fake, env: t.env });
    expect(out).toMatchObject({ ok: false, failure: "start_check_failed" });
    expect(!out.ok && out.detail).toContain("system/init");
  });

  it("times out and cancels (R30, R31)", async () => {
    t = home(); const fake = installFakeClaude(t, { name: "hang" });
    expect(await runClaude(call({ timeoutMs: 2000 }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "timeout" });
    expect(await waitFor(fakeGone, 5000)).toBe(true);
    const ac = new AbortController(); setTimeout(() => ac.abort(), 1000);
    expect(await runClaude(call({ signal: ac.signal }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "cancelled" });
  });

  it("R30: an answer is not lost when the process does not end after it, or something else holds its output", async () => {
    const INIT = '{"type":"system","subtype":"init","tools":["Read","Grep","Glob","StructuredOutput"],"mcp_servers":[]}';
    const good = JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, structured_output: { ok: true } });
    const bad = JSON.stringify({ type: "result", subtype: "error_max_turns", is_error: true });
    const linger = (line: string, how: "stays" | "leaves a holder") => {
      t = home();
      return installFakeClaude(t, { name: "script", stdout: `${INIT}\n${line}\n`, after: how === "stays" ? "hang" : "holder" });
    };
    for (const how of ["stays", "leaves a holder"] as const) {
      const fake = linger(good, how);
      expect(await runClaude(call({ timeoutMs: 5000, resultGraceMs: 300 }), { claudePath: fake, env: t.env })).toMatchObject({ ok: true, structuredOutput: { ok: true } });
      if (how === "stays") expect(await waitFor(fakeGone, 5000)).toBe(true);
    }
    // The time limit comes before the grace ends: the answer still counts.
    expect(await runClaude(call({ timeoutMs: 1500, resultGraceMs: 60_000 }), { claudePath: linger(good, "stays"), env: t.env })).toMatchObject({ ok: true });
    expect(await runClaude(call({ timeoutMs: 5000, resultGraceMs: 300 }), { claudePath: linger(bad, "stays"), env: t.env })).toMatchObject({ ok: false, failure: "schema_mismatch" });
    // A stop still wins.
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 1500);
    expect(await runClaude(call({ signal: ac.signal, resultGraceMs: 60_000 }), { claudePath: linger(good, "stays"), env: t.env })).toMatchObject({ ok: false, failure: "cancelled" });
  });

  it("R30: a process that ended without an answer is not waited for because something else holds its output", async () => {
    t = home();
    const fake = installFakeClaude(t, { name: "script", stdout: "", exitCode: 1, after: "holder" });
    const started = Date.now();
    expect(await runClaude(call({ timeoutMs: 5500, resultGraceMs: 300 }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "process_exit", detail: "끝 코드 1" });
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("R350: a second answer gets the whole grace again", async () => {
    t = home();
    const INIT = '{"type":"system","subtype":"init","tools":["Read","Grep","Glob","StructuredOutput"],"mcp_servers":[]}';
    const good = JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, structured_output: { ok: true } });
    const script = join(t.home, "claude-twice");
    writeFileSync(script, `#!/bin/sh\necho '${INIT}'\necho '${good}'\nsleep 0.7\necho '${good}'\nsleep 0.7\necho '${good.replace("true}}", "false}}")}'\nsleep 20\n`);
    chmodSync(script, 0o755);
    expect(await runClaude(call({ timeoutMs: 15_000, resultGraceMs: 1200 }), { claudePath: script, env: t.env })).toMatchObject({ ok: true, structuredOutput: { ok: false } });
  });

  it("kills the whole process group and escalates to SIGKILL (R27, R31)", async () => {
    t = home(); const fake = installFakeClaude(t, { name: "stubborn" });
    expect(await runClaude(call({ timeoutMs: 2000 }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "timeout" });
    const last = readFakeClaudeLast(t)!;
    expect(await waitFor(() => !isAlive(last.pid) && !isAlive(last.childPid!), 6000)).toBe(true);
  });

  it("does not spawn when already aborted, and reports spawn errors (R30)", async () => {
    t = home(); const fake = installFakeClaude(t);
    const ac = new AbortController(); ac.abort();
    expect(await runClaude(call({ signal: ac.signal }), { claudePath: fake, env: t.env })).toMatchObject({ ok: false, failure: "cancelled" });
    expect(readFakeClaudeLast(t)).toBeNull();
    const missing = await runClaude(call(), { claudePath: `${t.home}/no-such-claude`, env: t.env });
    expect(missing).toMatchObject({ ok: false, failure: "process_exit" });
    expect(!missing.ok && missing.detail).toContain("ENOENT");
  });

  it("separates process exit from schema mismatch (R30)", async () => {
    t = home(); const fake = installFakeClaude(t, { name: "exit1" });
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
    t = home(); const fake = installFakeClaude(t);
    const out = await runClaude(call({ cwd: fake }), { claudePath: fake, env: t.env });
    expect(out).toMatchObject({ ok: false, failure: "process_exit" });
    expect(!out.ok && out.detail).toContain("ENOTDIR");
  });

  it("resolves process_exit and kills the group when onSpawn throws (R30)", async () => {
    t = home(); const fake = installFakeClaude(t, { name: "hang" }); let pid = 0;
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

  describe("stdout lines (R82)", () => {
    const INIT = '{"type":"system","subtype":"init","tools":["Read","Grep","Glob","StructuredOutput"],"mcp_servers":[]}';
    const RESULT = (so: unknown) => JSON.stringify({ type: "result", subtype: "success", is_error: false, num_turns: 1, structured_output: so });
    const script = (stdout: string, exitCode = 0) => { const fake = installFakeClaude(t, { name: "script", stdout, exitCode }); return fake; };

    it("R82: keeps a JSON line containing U+2028/U+2029 intact and flushes trailing line without newline", async () => {
      t = home();
      const text = "a\u2028b\u2029c";
      const fake = script(`${INIT}\n${RESULT({ text })}`); // no newline after the result
      const out = await runClaude(call(), { claudePath: fake, env: t.env });
      expect(out).toMatchObject({ ok: true, structuredOutput: { text } });
    });

    it("R82: drops an oversized stdout line past maxLineBytes and keeps reading", async () => {
      t = home();
      const big = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(2000) }] } });
      const fake = script(`${INIT}\n${big}\n${RESULT({ ok: true })}\n`);
      expect(await runClaude(call({ maxLineBytes: 500 }), { claudePath: fake, env: t.env })).toMatchObject({ ok: true, structuredOutput: { ok: true } });
      // an oversized last line without newline is dropped too, not parsed
      const fake2 = script(`${INIT}\n${RESULT({ ok: true })}\n${big}`);
      expect(await runClaude(call({ maxLineBytes: 500 }), { claudePath: fake2, env: t.env })).toMatchObject({ ok: true });
      // the result line itself over the limit is lost: no result at all
      const fake3 = script(`${INIT}\n${RESULT({ pad: "y".repeat(2000) })}\n`);
      expect(await runClaude(call({ maxLineBytes: 500 }), { claudePath: fake3, env: t.env })).toMatchObject({ ok: false, failure: "process_exit" });
    });

    it("R82: ignores exceptions thrown by onProgress", async () => {
      t = home(); const fake = installFakeClaude(t);
      let calls = 0;
      const out = await runClaude(call({ onProgress: () => { calls++; throw new Error("ui down"); } }), { claudePath: fake, env: t.env });
      expect(out).toMatchObject({ ok: true, toolCalls: 2 });
      expect(calls).toBe(2);
    });
  });

  describe("failure classification (R83)", () => {
    const INIT = '{"type":"system","subtype":"init","tools":["Read","Grep","Glob","StructuredOutput"],"mcp_servers":[]}';
    const j = (o: object) => JSON.stringify(o);
    const asst = (extra: object) => j({ type: "assistant", message: { content: [{ type: "text", text: "x" }] }, ...extra });
    const errResult = (extra: object = {}) => j({ type: "result", subtype: "success", is_error: true, ...extra });
    const run = async (lines: string[], exitCode = 1, withInit = true) => {
      t = home();
      const fake = installFakeClaude(t, { name: "script", stdout: [...(withInit ? [INIT] : []), ...lines].join("\n") + "\n", exitCode });
      return runClaude(call(), { claudePath: fake, env: t.env });
    };

    it("R83: classifies assistant error authentication_failed (and api_error_status 401), startup_failure_reason org_signin_ended, and api_retry auth errors as auth_failed", async () => {
      // the real CLI shape (stage doc, plan check 1)
      const real = [
        asst({ error: "authentication_failed", is_api_error_message: true }),
        errResult({ result: "Not logged in · Please run /login", terminal_reason: "api_error" }),
      ];
      expect(await run(real)).toMatchObject({ ok: false, failure: "auth_failed" });
      for (const e of ["oauth_org_not_allowed", "account_on_hold", "verification_required", "cloud_credential_error"]) {
        expect(await run([asst({ error: e }), errResult()])).toMatchObject({ failure: "auth_failed" });
      }
      expect(await run([errResult({ api_error_status: 401 })])).toMatchObject({ failure: "auth_failed" });
      expect(await run([asst({ api_error_status: 401 }), errResult()])).toMatchObject({ failure: "auth_failed" });
      expect(await run([errResult({ result: "Invalid API key · Fix external API key" })])).toMatchObject({ failure: "auth_failed" });
      expect(await run([errResult({ startup_failure_reason: "org_signin_ended" })], 1, false)).toMatchObject({ failure: "auth_failed" });
      expect(await run([j({ type: "system", subtype: "api_retry", error: "authentication_failed", error_status: 401 }), errResult()])).toMatchObject({ failure: "auth_failed" });
      // a result without success text and without a signal stays schema_mismatch
      expect(await run([errResult({ result: "something else" })])).toMatchObject({ failure: "schema_mismatch" });
    });

    it("R83: classifies rate_limit_event rejected, rate_limit assistant error, and blocking_limit terminal_reason as usage_limit (resetting rejected on subsequent allowed)", async () => {
      expect(await run([j({ type: "rate_limit_event", status: "rejected" }), errResult()])).toMatchObject({ ok: false, failure: "usage_limit" });
      expect(await run([j({ type: "rate_limit_event", overageStatus: "rejected" }), errResult()])).toMatchObject({ failure: "usage_limit" });
      expect(await run([j({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } }), errResult()])).toMatchObject({ failure: "usage_limit" });
      expect(await run([asst({ error: "rate_limit" }), errResult()])).toMatchObject({ failure: "usage_limit" });
      expect(await run([asst({ error: "billing_error" }), errResult()])).toMatchObject({ failure: "usage_limit" });
      expect(await run([j({ type: "system", subtype: "api_retry", error: "rate_limit", error_status: 429 }), errResult()])).toMatchObject({ failure: "usage_limit" });
      for (const r of ["blocking_limit", "rapid_refill_breaker", "budget_exhausted"]) {
        expect(await run([errResult({ terminal_reason: r })])).toMatchObject({ failure: "usage_limit" });
      }
      expect(await run([errResult({ api_error_status: 429 })])).toMatchObject({ failure: "usage_limit" });
      expect(await run([errResult({ result: "5-hour usage limit reached" })])).toMatchObject({ failure: "usage_limit" });
      // rejected, then allowed: the rejection is cleared
      const cleared = await run([j({ type: "rate_limit_event", status: "rejected" }), j({ type: "rate_limit_event", status: "allowed" }), errResult({ result: "other" })]);
      expect(cleared).toMatchObject({ failure: "schema_mismatch" });
      // auth wins over usage when both are present
      expect(await run([asst({ error: "rate_limit" }), asst({ error: "authentication_failed" }), errResult()])).toMatchObject({ failure: "auth_failed" });
      // a rejected event does not turn a successful result into a failure
      const ok = await run([j({ type: "rate_limit_event", status: "rejected" }), j({ type: "result", subtype: "success", is_error: false, structured_output: { ok: true } })], 0);
      expect(ok).toMatchObject({ ok: true });
    });

    it("R83: an event that says the call is allowed is no limit, whatever it says about extra usage", async () => {
      for (const status of ["allowed", "allowed_warning"]) {
        const event = j({ type: "rate_limit_event", rate_limit_info: { status, rateLimitType: "five_hour", overageStatus: "rejected", overageDisabledReason: "org_level_disabled", isUsingOverage: false } });
        expect(await run([event, errResult({ subtype: "error_max_structured_output_retries" })])).toMatchObject({ failure: "schema_mismatch" });
        expect(await run([event, errResult({ api_error_status: 529, result: "API Error: 529 overloaded" })])).toMatchObject({ failure: "process_exit" });
        // It also ends an earlier rejection.
        expect(await run([j({ type: "rate_limit_event", rate_limit_info: { status: "rejected" } }), event, errResult({ result: "other" })])).toMatchObject({ failure: "schema_mismatch" });
      }
    });

    it("R351: a call that goes on with extra usage has met no limit", async () => {
      const event = (info: Record<string, unknown>) => j({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", ...info } });
      const wrong = errResult({ subtype: "error_max_structured_output_retries" });
      for (const info of [{ overageStatus: "allowed", isUsingOverage: true }, { overageStatus: "allowed_warning", isUsingOverage: true }, { isUsingOverage: true }]) {
        expect(await run([event(info), wrong])).toMatchObject({ failure: "schema_mismatch" });
      }
      for (const info of [{ overageStatus: "allowed", isUsingOverage: false }, { overageStatus: "rejected", isUsingOverage: true }, {}]) {
        expect(await run([event(info), wrong])).toMatchObject({ failure: "usage_limit" });
      }
    });

    it("R328: an answer that is an API error is process_exit with its status, not an answer of a wrong shape", async () => {
      const text = "API Error: 529 overloaded";
      expect(await run([errResult({ api_error_status: 529, result: text })])).toMatchObject({ ok: false, failure: "process_exit", detail: `API 오류(529): ${text}` });
      expect(await run([errResult({ terminal_reason: "api_error" })])).toMatchObject({ failure: "process_exit", detail: "API 오류" });
      expect(await run([errResult({ result: "API Error: Connection error." })])).toMatchObject({ failure: "process_exit", detail: "API 오류: API Error: Connection error." });
      expect(await run([j({ type: "system", subtype: "api_retry", error: "overloaded_error", error_status: 529 }), errResult({ result: "x" })])).toMatchObject({ failure: "process_exit", detail: "API 오류(앞선 시도 529): x" });
      // Turned down because of what was asked: the other batches can still be answered.
      const tooMuch = "API Error: Claude's response exceeded the 32000 output token maximum.";
      for (const r of [{ api_error_status: 400, result: "API Error: 400 invalid_request_error" }, { api_error_status: 413 }, { api_error_status: 422 }, { result: "API Error: 400 invalid_request_error" }, { result: tooMuch }, { terminal_reason: "api_error", result: "Prompt is too long" }]) {
        expect(await run([errResult(r)])).toMatchObject({ failure: "schema_mismatch" });
      }
      // How an earlier try ended does not say how the last one did.
      expect(await run([j({ type: "system", subtype: "api_retry", error_status: 413 }), errResult({ result: "API Error: Connection error." })])).toMatchObject({ failure: "process_exit", detail: "API 오류(앞선 시도 413): API Error: Connection error." });
      // The words alone do not make an error, and an analyzer that ran out of turns did answer.
      expect(await run([j({ type: "result", subtype: "success", is_error: false, result: text })], 0)).toMatchObject({ failure: "schema_mismatch" });
      expect(await run([errResult({ subtype: "error_max_turns" })])).toMatchObject({ failure: "schema_mismatch" });
    });

    it("R83: a later assistant message without error clears earlier api_retry / assistant error signals", async () => {
      const noStructured = j({ type: "result", subtype: "success", is_error: false, num_turns: 1 });
      // api_retry rate_limit/429, then a clean assistant turn, then a non-success result: not usage_limit
      expect(await run([j({ type: "system", subtype: "api_retry", error: "rate_limit", error_status: 429 }), asst({}), noStructured], 0)).toMatchObject({ failure: "schema_mismatch" });
      expect(await run([asst({ error: "rate_limit" }), asst({}), noStructured], 0)).toMatchObject({ failure: "schema_mismatch" });
      expect(await run([j({ type: "system", subtype: "api_retry", error: "authentication_failed", error_status: 401 }), asst({}), errResult({ result: "other" })])).toMatchObject({ failure: "schema_mismatch" });
      // a clean assistant turn followed by an exit without result: process_exit, not a stale 429
      expect(await run([j({ type: "system", subtype: "api_retry", error: "rate_limit", error_status: 429 }), asst({})])).toMatchObject({ failure: "process_exit" });
      // the same message's own api_error_status still counts
      expect(await run([j({ type: "system", subtype: "api_retry", error: "rate_limit", error_status: 429 }), asst({ api_error_status: 401 }), errResult()])).toMatchObject({ failure: "auth_failed" });
    });

    it("R83: classifies auth_failed/usage_limit even when process exits before result, and keeps no-init as start_check_failed", async () => {
      expect(await run([asst({ error: "authentication_failed" })])).toMatchObject({ failure: "auth_failed" });
      expect(await run([j({ type: "rate_limit_event", status: "rejected" })])).toMatchObject({ failure: "usage_limit" });
      expect(await run([asst({ error: "rate_limit" })])).toMatchObject({ failure: "usage_limit" });
      expect(await run([j({ type: "rate_limit_event", status: "rejected" }), j({ type: "rate_limit_event", status: "allowed" })])).toMatchObject({ failure: "process_exit" });
      expect(await run([], 1)).toMatchObject({ failure: "process_exit" });
      // a result with no system/init and no auth/limit signal is the start check failure (2-1 R28)
      const noInit = await run([j({ type: "result", subtype: "success", is_error: false, structured_output: { ok: true } })], 0, false);
      expect(noInit).toMatchObject({ ok: false, failure: "start_check_failed" });
    });

    it("R83: passes CLAUDE_CODE_MAX_OUTPUT_TOKENS when maxOutputTokens is set", async () => {
      t = home(); const fake = installFakeClaude(t);
      await runClaude(call({ maxOutputTokens: 64000 }), { claudePath: fake, env: { ...t.env, CLAUDE_CODE_MAX_OUTPUT_TOKENS: "1" } });
      expect(readFakeClaudeLast(t)!.maxOutputTokens).toBe("64000");
      await runClaude(call(), { claudePath: fake, env: { ...t.env, CLAUDE_CODE_MAX_OUTPUT_TOKENS: "1" } });
      expect(readFakeClaudeLast(t)!.maxOutputTokens).toBeNull();
    });
  });
});
