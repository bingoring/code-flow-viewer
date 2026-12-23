import { describe, it, expect, afterEach } from "vitest";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { installFakeClaude, PRIVATE_MARKER, readFakeClaudeAuthRuns, setFakeScenario } from "../../helpers/fakeClaude";
import { waitFor } from "../../helpers/wait";
import { isAlive, killAll } from "../../helpers/proc";
import { LoginReader, loginOf } from "../../../src/server/analyzer/authStatus";
import { ENV_ALLOWLIST } from "../../../src/server/env";
import { loginText } from "../../../src/shared/labels";

let t: TestHome | null = null;
afterEach(async () => {
  const pids = t ? readFakeClaudeAuthRuns(t).map((r) => r.pid) : [];
  if (pids.length > 0) await killAll({ pids });
  t?.cleanup();
  t = null;
});

describe("loginOf (R315)", () => {
  const of = (o: unknown) => loginOf(JSON.stringify(o));

  it("takes only whether it is signed in, whether by subscription, and a plan it knows", () => {
    const account = { email: `${PRIVATE_MARKER}@example.com`, orgName: PRIVATE_MARKER };
    expect(of({ ...account, loggedIn: true, authMethod: "claude.ai", subscriptionType: "max" })).toEqual({ state: "signed_in", subscription: true, plan: "max" });
    expect(of({ ...account, loggedIn: true, authMethod: "claude.ai", subscriptionType: PRIVATE_MARKER })).toEqual({ state: "signed_in", subscription: true, plan: null });
    expect(of({ ...account, loggedIn: true, authMethod: "claude.ai" })).toEqual({ state: "signed_in", subscription: true, plan: null });
    expect(of({ ...account, loggedIn: true, authMethod: "api_key", subscriptionType: "max" })).toEqual({ state: "signed_in", subscription: false, plan: null });
    expect(of({ ...account, loggedIn: false, authMethod: "none" })).toEqual({ state: "signed_out" });
  });

  it("is unknown for anything else", () => {
    for (const o of [null, [], "x", 1, {}, { loggedIn: "true", authMethod: "claude.ai" }, { loggedIn: true }]) expect(of(o)).toEqual({ state: "unknown" });
    for (const text of ["", "error: unknown command 'auth'", '{"loggedIn": tr']) expect(loginOf(text)).toEqual({ state: "unknown" });
  });

  it("has a sentence for each", () => {
    expect(loginText({ state: "signed_in", subscription: true, plan: "max" })).toBe("분석기 로그인: Claude 구독(Max)");
    expect(loginText({ state: "signed_in", subscription: true, plan: null })).toBe("분석기 로그인: Claude 구독");
    expect(loginText({ state: "signed_in", subscription: false, plan: null })).toBe("분석기 로그인: Claude 구독이 아닌 방식");
    expect(loginText({ state: "signed_out" })).toBe("분석기가 로그인되어 있지 않습니다. 터미널에서 claude를 열어 로그인하세요.");
    expect(loginText({ state: "unknown" })).toBe("분석기 로그인을 확인하지 못했습니다.");
  });
});

describe("LoginReader (R314, R316)", () => {
  it("asks claude with the analyzer's environment, once for calls that overlap", async () => {
    t = makeTestHome();
    installFakeClaude(t, { name: "success", auth: { delayMs: 100 } });
    const reader = new LoginReader({ env: { ...t.env, ANTHROPIC_API_KEY: "x" }, claudeFallbacks: [] });
    const answers = await Promise.all([reader.read(), reader.read()]);
    expect(answers).toEqual(Array.from({ length: 2 }, () => ({ state: "signed_in", subscription: true, plan: "max" })));
    const runs = readFakeClaudeAuthRuns(t);
    expect(runs.map((r) => r.argv)).toEqual([["auth", "status", "--json"]]);
    expect(runs[0]!.envKeys.filter((k) => !(ENV_ALLOWLIST as readonly string[]).includes(k) && !k.startsWith("__CF"))).toEqual([]);
    await reader.read();
    expect(readFakeClaudeAuthRuns(t)).toHaveLength(2);
  });

  it("reads the answer of a claude that is signed out, whose exit code is not 0", async () => {
    t = makeTestHome();
    installFakeClaude(t, { name: "success", auth: { stdout: '{"loggedIn":false,"authMethod":"none"}', exitCode: 1 } });
    const reader = new LoginReader({ env: t.env, claudeFallbacks: [] });
    expect(await reader.read()).toEqual({ state: "signed_out" });
    setFakeScenario(t, { name: "success", auth: { stdout: "error: unknown option '--json'", exitCode: 1 } });
    expect(await reader.read()).toEqual({ state: "unknown" });
  });

  it("is unknown without a claude, past the time limit and once the server stops, and leaves no process", async () => {
    t = makeTestHome();
    expect(await new LoginReader({ env: t.env, claudeFallbacks: [] }).read()).toEqual({ state: "unknown" });
    installFakeClaude(t, { name: "success", auth: { delayMs: 30_000 } });
    expect(await new LoginReader({ env: t.env, claudeFallbacks: [], timeoutMs: 700 }).read()).toEqual({ state: "unknown" });

    const reader = new LoginReader({ env: t.env, claudeFallbacks: [] });
    const before = readFakeClaudeAuthRuns(t).length;
    const pending = reader.read();
    expect(await waitFor(() => readFakeClaudeAuthRuns(t!).length > before, 5000, 20)).toBe(true);
    reader.shutdown();
    expect(await pending).toEqual({ state: "unknown" });
    for (const { pid } of readFakeClaudeAuthRuns(t)) expect(await waitFor(() => !isAlive(pid), 5000, 20)).toBe(true);
    const runs = readFakeClaudeAuthRuns(t).length;
    expect(await reader.read()).toEqual({ state: "unknown" });
    expect(readFakeClaudeAuthRuns(t)).toHaveLength(runs);
  });
});
