import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { installFakeClaude, readFakeClaudeLast, readFakeClaudeVersionPid, setFakeScenario } from "../../helpers/fakeClaude";
import { waitFor } from "../../helpers/wait";
import { isAlive, killAll } from "../../helpers/proc";
import { ProbeRunner, ProbeBusyError, PROBE_PROMPT, PROBE_SCHEMA } from "../../../src/server/analyzer/probe";
import type { AnalyzerLogin, ProbeResult, ServerEvent } from "../../../src/shared/api";

let t: TestHome;
afterEach(async () => {
  const pids = t ? [readFakeClaudeLast(t)?.pid, readFakeClaudeVersionPid(t)].filter((p): p is number => !!p) : [];
  if (pids.length > 0) await killAll({ pids });
  t?.cleanup();
});
const runner = (env = t.env) => { const runsDir = join(t.home, "runs"); mkdirSync(runsDir, { recursive: true }); return { runsDir, p: new ProbeRunner({ runsDir, env, claudeFallbacks: [] }) }; };

describe("ProbeRunner (R32)", () => {
  it("runs one probe in runs/probe-<uuid>, records the result and cleans up", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t); const { runsDir, p } = runner();
    const r = await p.run();
    expect(r).toMatchObject({ outcome: "ok", claudePath: fake, claudeVersion: "2.1.330", toolCalls: 2, detail: null });
    expect(p.last).toEqual(r);
    expect(readdirSync(runsDir)).toEqual([]);
    const last = readFakeClaudeLast(t)!;
    expect(last.cwd.startsWith(join(runsDir, "probe-"))).toBe(true);
    expect(last.argv.slice(-2)).toEqual(["--max-turns", "3"]);
    expect(PROBE_PROMPT).toBe("Reply via StructuredOutput with ok=true. Do not use any other tool.");
    expect(PROBE_SCHEMA).toEqual({ type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] });
    expect(last.stdin).toBe(PROBE_PROMPT);
    expect(last.argv[last.argv.indexOf("--json-schema") + 1]).toBe(JSON.stringify(PROBE_SCHEMA));
  });

  it("R316: carries the login; without waiting for it when the probe is cancelled or never starts the analyzer", async () => {
    t = makeTestHome(); installFakeClaude(t); const { runsDir } = runner();
    const signedOut = { state: "signed_out" } as const;
    const probe = (login: () => Promise<AnalyzerLogin>) => new ProbeRunner({ runsDir, env: t.env, claudeFallbacks: [], login });
    expect(await probe(async () => signedOut).run()).toMatchObject({ outcome: "ok", login: signedOut });

    setFakeScenario(t, { name: "hang" });
    const p = probe(() => new Promise(() => {}));
    const pending = p.run();
    expect(await waitFor(() => readFakeClaudeLast(t)?.stdin === PROBE_PROMPT, 5000)).toBe(true);
    p.cancel();
    expect(await pending).toMatchObject({ outcome: "cancelled", login: null });

    let asked = 0;
    setFakeScenario(t, { name: "success", version: "1.0.0" });
    expect(await probe(async () => (asked++, signedOut)).run()).toMatchObject({ outcome: "start_check_failed", login: null });
    expect(asked).toBe(0);
  });

  it("rejects a second probe while one is running, and cancels", async () => {
    t = makeTestHome(); installFakeClaude(t, { name: "hang" }); const { p } = runner();
    const first = p.run();
    await expect(p.run()).rejects.toBeInstanceOf(ProbeBusyError);
    expect(p.running).toBe(true);
    p.cancel();
    expect((await first).outcome).toBe("cancelled");
    expect(p.running).toBe(false);
  });

  it("cancels after the analyzer started and leaves no process", async () => {
    t = makeTestHome(); installFakeClaude(t, { name: "hang" }); const { runsDir, p } = runner();
    const first = p.run();
    expect(await waitFor(() => readFakeClaudeLast(t) !== null, 5000)).toBe(true);
    p.cancel();
    expect((await first).outcome).toBe("cancelled");
    const last = readFakeClaudeLast(t)!;
    expect(await waitFor(() => !isAlive(last.pid), 5000)).toBe(true);
    expect(readdirSync(runsDir)).toEqual([]);
    expect(p.running).toBe(false);
  });

  it("cancelling during the claude --version stage ends that process at once (R11)", async () => {
    t = makeTestHome(); installFakeClaude(t, { name: "success", versionDelayMs: 30_000 }); const { p } = runner();
    const first = p.run();
    expect(await waitFor(() => (readFakeClaudeVersionPid(t) ?? 0) > 0, 5000, 20)).toBe(true);
    const t0 = Date.now();
    p.cancel();
    expect((await first).outcome).toBe("cancelled");
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(await waitFor(() => !isAlive(readFakeClaudeVersionPid(t)!), 2000, 20)).toBe(true);
    expect(readFakeClaudeLast(t)).toBeNull();
  });

  it("refuses new probes once the server began to stop, without starting any process (R11)", async () => {
    t = makeTestHome(); installFakeClaude(t); const { runsDir, p } = runner();
    p.shutdown();
    expect(await p.run()).toMatchObject({ outcome: "cancelled", claudePath: null, claudeVersion: null, toolCalls: 0 });
    expect(p.running).toBe(false);
    expect(readFakeClaudeVersionPid(t)).toBeNull();
    expect(readFakeClaudeLast(t)).toBeNull();
    expect(readdirSync(runsDir)).toEqual([]);
  });

  it("shutdown cancels a running probe too (R11)", async () => {
    t = makeTestHome(); installFakeClaude(t, { name: "hang" }); const { p } = runner();
    const first = p.run();
    expect(await waitFor(() => readFakeClaudeLast(t) !== null, 5000)).toBe(true);
    p.shutdown();
    expect((await first).outcome).toBe("cancelled");
  });

  it("reports a missing or too old claude as start_check_failed (R24, R25)", async () => {
    t = makeTestHome(); installFakeClaude(t, { name: "success", version: "2.1.100" });
    const old = await runner().p.run();
    expect(old.outcome).toBe("start_check_failed");
    expect(old.detail).toContain("2.1.248");
    const none = await runner({ ...t.env, PATH: "/usr/bin:/bin" }).p.run();
    expect(none).toMatchObject({ outcome: "start_check_failed", claudePath: null });
    expect(none.detail).toContain("찾지 못했습니다");
  });

  it("R181: a probe sends status at its start and at its end; the end one already sees the result and running false", async () => {
    t = makeTestHome(); installFakeClaude(t);
    const runsDir = join(t.home, "runs"); mkdirSync(runsDir, { recursive: true });
    const seen: Array<{ e: ServerEvent; running: boolean; last: ProbeResult | null }> = [];
    let throwing = false;
    const p: ProbeRunner = new ProbeRunner({
      runsDir, env: t.env, claudeFallbacks: [],
      notify: (e) => { seen.push({ e, running: p.running, last: p.last }); if (throwing) throw new Error("listener failed"); },
    });
    const r = await p.run();
    expect(r.outcome).toBe("ok");
    expect(seen).toEqual([
      { e: { kind: "status", data: {} }, running: true, last: null },
      { e: { kind: "status", data: {} }, running: false, last: r },
    ]);

    // A failing listener does not break the probe; a busy refusal changes nothing and sends nothing.
    seen.length = 0; throwing = true;
    const second = await p.run();
    expect(second.outcome).toBe("ok");
    expect(seen).toHaveLength(2);
    throwing = false;
    installFakeClaude(t, { name: "hang" });
    seen.length = 0;
    const hanging = p.run();
    await expect(p.run()).rejects.toBeInstanceOf(ProbeBusyError);
    p.cancel();
    expect((await hanging).outcome).toBe("cancelled");
    expect(seen.map((s) => s.running)).toEqual([true, false]);

    // After stop no probe starts, but the stored result changes: one status.
    seen.length = 0;
    p.shutdown();
    const refused = await p.run();
    expect(refused.outcome).toBe("cancelled");
    expect(seen).toEqual([{ e: { kind: "status", data: {} }, running: false, last: refused }]);
  });
});
