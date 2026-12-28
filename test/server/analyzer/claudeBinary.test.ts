import { describe, it, expect, afterEach } from "vitest";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { installFakeClaude, readFakeClaudeVersionPid } from "../../helpers/fakeClaude";
import { waitFor } from "../../helpers/wait";
import { isAlive, killAll } from "../../helpers/proc";
import { captureClaude, findClaude, claudeVersion, isVersionAtLeast, DEFAULT_CLAUDE_FALLBACKS } from "../../../src/server/analyzer/claudeBinary";

let t: TestHome;
afterEach(async () => {
  const pid = t ? readFakeClaudeVersionPid(t) : null;
  if (pid) await killAll({ pids: [pid] });
  t?.cleanup();
});

it("ends claude --version at once when its signal aborts (R11)", async () => {
  t = makeTestHome(); const fake = installFakeClaude(t, { name: "success", versionDelayMs: 30_000 });
  const ac = new AbortController();
  const pending = claudeVersion(fake, t.env as Record<string, string>, ac.signal);
  expect(await waitFor(() => (readFakeClaudeVersionPid(t) ?? 0) > 0, 5000, 20)).toBe(true);
  const t0 = Date.now();
  ac.abort();
  expect(await pending).toBeNull();
  expect(Date.now() - t0).toBeLessThan(2000);
  expect(await waitFor(() => !isAlive(readFakeClaudeVersionPid(t)!), 2000, 20)).toBe(true);
});

it("R82: escalates to SIGKILL when claude --version ignores SIGTERM", async () => {
  t = makeTestHome(); const fake = installFakeClaude(t, { name: "success", versionDelayMs: 60_000, versionStubborn: true });
  const ac = new AbortController();
  const pending = claudeVersion(fake, t.env as Record<string, string>, ac.signal);
  expect(await waitFor(() => (readFakeClaudeVersionPid(t) ?? 0) > 0, 5000, 20)).toBe(true);
  const pid = readFakeClaudeVersionPid(t)!;
  ac.abort();
  expect(await pending).toBeNull();
  expect(isAlive(pid)).toBe(true); // SIGTERM alone does not end it
  expect(await waitFor(() => !isAlive(pid), 6000, 50)).toBe(true); // SIGKILL after the 3 second grace
});

describe("claudeBinary", () => {
  it("R314: keeps no more of what a command prints than it was told to", async () => {
    t = makeTestHome();
    const print = (n: number) => captureClaude(process.execPath, ["-e", `process.stdout.write("x".repeat(${n}))`], {}, { timeoutMs: 10_000, maxChars: 1000 });
    expect(await print(200_000)).toEqual({ stdout: "x".repeat(1000), code: 0 });
    expect(await print(999)).toEqual({ stdout: "x".repeat(999), code: 0 });
  });

  it("R350: an answer counts once the command has ended, also when what it left behind holds its stdout", async () => {
    t = makeTestHome();
    const pidFile = join(t.home, "left");
    const run = (code: number) => captureClaude("/bin/sh", ["-c", `echo 2.1.300; sleep 20 & echo $! > "${pidFile}"; exit ${code}`], { PATH: "/usr/bin:/bin" }, { timeoutMs: 10_000, maxChars: 1000 });
    for (const code of [0, 3]) {
      const at = Date.now();
      expect(await run(code)).toEqual({ stdout: "2.1.300\n", code });
      expect(Date.now() - at).toBeLessThan(5000);
      process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
    }
  });

  it("R350: nobody holds the other end of the output any more once the answer is given", async () => {
    t = makeTestHome();
    const told = join(t.home, "told");
    const left = `trap '' PIPE; sleep 1; if /bin/echo late 2>/dev/null; then is=open; else is=closed; fi; echo $is > "${told}.tmp"; mv "${told}.tmp" "${told}"`;
    expect(await captureClaude("/bin/sh", ["-c", `echo 2.1.300; (${left}) & exit 0`], { PATH: "/usr/bin:/bin" }, { timeoutMs: 10_000, maxChars: 1000 })).toEqual({ stdout: "2.1.300\n", code: 0 });
    expect(await waitFor(() => existsSync(told), 10_000, 20)).toBe(true);
    expect(readFileSync(told, "utf8")).toBe("closed\n");
  });

  it("finds claude on PATH first, then <HOME>/.local/bin (R24)", () => {
    t = makeTestHome(); const fake = installFakeClaude(t);
    expect(findClaude({ PATH: t.env.PATH, HOME: t.home }, [])).toBe(fake);
    expect(findClaude({ PATH: "/usr/bin:/bin", HOME: t.home }, [])).toBeNull();
    mkdirSync(join(t.home, ".local/bin"), { recursive: true });
    copyFileSync(fake, join(t.home, ".local/bin/claude"));
    expect(findClaude({ PATH: "/usr/bin:/bin", HOME: t.home }, [])).toBe(join(t.home, ".local/bin/claude"));
    expect(DEFAULT_CLAUDE_FALLBACKS).toEqual(["/opt/homebrew/bin/claude", "/usr/local/bin/claude"]);
  });

  it("reads the version and compares it (R25)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "success", version: "2.1.100" });
    expect(await claudeVersion(fake, t.env as Record<string, string>)).toBe("2.1.100");
    expect(isVersionAtLeast("2.1.248", "2.1.248")).toBe(true);
    expect(isVersionAtLeast("2.1.247", "2.1.248")).toBe(false);
    expect(isVersionAtLeast("2.2.0", "2.1.248")).toBe(true);
    expect(isVersionAtLeast("10.0.0", "2.1.248")).toBe(true);
  });
});
