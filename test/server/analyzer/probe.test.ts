import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { installFakeClaude, readFakeClaudeLast } from "../../helpers/fakeClaude";
import { waitFor } from "../../helpers/wait";
import { isAlive, killAll } from "../../helpers/proc";
import { ProbeRunner, ProbeBusyError, PROBE_PROMPT, PROBE_SCHEMA } from "../../../src/server/analyzer/probe";

let t: TestHome;
afterEach(async () => {
  const last = t ? readFakeClaudeLast(t) : null;
  if (last) await killAll({ pids: [last.pid] });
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

  it("reports a missing or too old claude as start_check_failed (R24, R25)", async () => {
    t = makeTestHome(); installFakeClaude(t, { name: "success", version: "2.1.100" });
    const old = await runner().p.run();
    expect(old.outcome).toBe("start_check_failed");
    expect(old.detail).toContain("2.1.248");
    const none = await runner({ ...t.env, PATH: "/usr/bin:/bin" }).p.run();
    expect(none).toMatchObject({ outcome: "start_check_failed", claudePath: null });
    expect(none.detail).toContain("찾지 못했습니다");
  });
});
