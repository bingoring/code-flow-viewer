import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../helpers/testHome";
import { buildServerBundle } from "../helpers/bundle";
import { waitFor } from "../helpers/wait";
import { isAlive, killAll, runProcess } from "../helpers/proc";
import { installFakeClaude, readFakeClaudeLast } from "../helpers/fakeClaude";
import { dataDirPaths, ensureDataDir, type DataDir } from "../../src/server/dataDir";
import { ENV_ALLOWLIST } from "../../src/server/env";
import { readServerInfo, writeServerInfo } from "../../src/server/lifecycle/serverInfo";
import { health } from "../../src/server/lifecycle/serverHealth";
import { openCommand } from "../../src/server/cli/open";
import { screenHeadersOf, type ScreenHeaders } from "../helpers/appSession";
import { stopCommand } from "../../src/server/cli/stop";

// macOS adds this key to every process on its own; it is not passed by us.
const OS_INJECTED = new Set(["__CF_USER_TEXT_ENCODING"]);
const URL_LINE = /^code-flow-viewer 화면: (http:\/\/127\.0\.0\.1:\d+\/open\?token=[A-Za-z0-9_-]{43})$/m;

let bundleDir: string;
let b1: string;
let b2: string;
let t: TestHome;
let d: DataDir;
let lastIssuedToken = "";

beforeAll(async () => {
  bundleDir = mkdtempSync(join(realpathSync(tmpdir()), "cfv-bundles-"));
  b1 = await buildServerBundle(join(bundleDir, "b1"), "20261210000001", { web: true });
  b2 = await buildServerBundle(join(bundleDir, "b2"), "20261210000002", { web: true });
});
afterAll(() => rmSync(bundleDir, { recursive: true, force: true }));

beforeEach(() => {
  t = makeTestHome();
  installFakeClaude(t);
  d = dataDirPaths(t.home);
  ensureDataDir(d);
  lastIssuedToken = "";
});
afterEach(async () => {
  await killAll({ pattern: b1 });
  await killAll({ pattern: b2 });
  await killAll({ pattern: t.home });
  t.cleanup();
});

const run = (bundle: string, ...args: string[]) => runProcess(process.execPath, [bundle, ...args], { env: t.env });

async function openAndLogin(bundle: string, extraEnv: NodeJS.ProcessEnv = {}): Promise<ScreenHeaders> {
  const r = await runProcess(process.execPath, [bundle, "open"], { env: { ...t.env, ...extraEnv } });
  const url = r.stdout.match(URL_LINE)![1]!;
  lastIssuedToken = new URL(url).searchParams.get("token")!;
  const res = await fetch(url, { redirect: "manual" });
  return screenHeadersOf(res);
}

async function postProbe(screen: ScreenHeaders): Promise<Response> {
  const info = readServerInfo(d.serverJson)!;
  const origin = `http://127.0.0.1:${info.port}`;
  return fetch(`${origin}/api/analyzer/probe`, { method: "POST", headers: { ...screen, origin } });
}

describe("open and stop", () => {
  it("opens from cold and the URL logs in once (R7, R10, R18, R38)", async () => {
    const r = await run(b1, "open");
    expect(r.code).toBe(0);
    const url = r.stdout.split("\n")[0]!.match(URL_LINE)![1]!;
    const firstInstanceId = readServerInfo(d.serverJson)!.instanceId;
    const res = await fetch(url, { redirect: "manual" });
    expect(res.status).toBe(200);
    const screen = await screenHeadersOf(res);
    expect(await (await fetch(new URL("/", url), { headers: { ...screen } })).text()).toContain("<title>fixture</title>");
    const again = await run(b1, "open");
    expect(readServerInfo(d.serverJson)!.instanceId).toBe(firstInstanceId);
    expect(again.stdout).toMatch(URL_LINE);
  });

  it("the commands reach the server also when the environment sends requests through a proxy (R6)", async () => {
    const env = { ...t.env, NODE_USE_ENV_PROXY: "1", HTTP_PROXY: "http://127.0.0.1:9", HTTPS_PROXY: "http://127.0.0.1:9", http_proxy: "http://127.0.0.1:9" };
    const lines: string[] = [];
    for (const command of ["open", "status", "stop"]) {
      const r = await runProcess(process.execPath, [b1, command], { env });
      expect([command, r.code]).toEqual([command, 0]);
      lines.push(r.stdout);
    }
    expect(lines[0]).toMatch(URL_LINE);
    expect(lines[2]).toContain("멈췄습니다");
  });

  it("two concurrent opens start exactly one server (R5)", async () => {
    const [a, b] = await Promise.all([run(b1, "open"), run(b1, "open")]);
    expect([a.code, b.code]).toEqual([0, 0]);
    expect(new URL(a.stdout.match(URL_LINE)![1]!).port).toBe(new URL(b.stdout.match(URL_LINE)![1]!).port);
    const ps = await runProcess("/bin/ps", ["-axo", "command="], { env: t.env });
    expect(ps.stdout.split("\n").filter((l) => l.includes(`${b1} serve`)).length).toBe(1);
  });

  it("replaces an idle server of another version (R7)", async () => {
    await run(b1, "open");
    const old = readServerInfo(d.serverJson)!;
    expect((await run(b2, "open")).code).toBe(0);
    const now = readServerInfo(d.serverJson)!;
    expect(now.instanceId).not.toBe(old.instanceId);
    expect(now.version.endsWith("+20261210000002")).toBe(true);
    expect(isAlive(old.pid)).toBe(false);
  });

  it("R383: keeps an idle server of a later version", async () => {
    await run(b2, "open");
    const later = readServerInfo(d.serverJson)!;
    const r = await run(b1, "open");
    expect([r.code, r.stdout]).toEqual([0, expect.stringContaining(`더 새 버전의 서버(${later.version})가 켜져 있어 그대로 씁니다.`)]);
    expect(r.stdout).toMatch(URL_LINE);
    expect(readServerInfo(d.serverJson)!.instanceId).toBe(later.instanceId);
    expect((await run(b1, "stop")).stdout).toContain("서버를 멈췄습니다.");
  });

  it("keeps a busy server of another version and stop needs --force (R7, R11, R38)", async () => {
    installFakeClaude(t, { name: "hang" });
    const screen = await openAndLogin(b1);
    const info = readServerInfo(d.serverJson)!;
    void postProbe(screen).catch(() => {});
    expect(await waitFor(async () => (await health(info))?.busy === true, 5000)).toBe(true);
    // busy is true from the --version stage on; wait until the analyzer process itself has started.
    expect(await waitFor(() => readFakeClaudeLast(t) !== null, 5000)).toBe(true);
    const r = await run(b2, "open");
    expect(r.stdout).toContain("분석 중이라 그대로 씁니다");
    expect(readServerInfo(d.serverJson)!.instanceId).toBe(info.instanceId);
    const stop = await run(b1, "stop");
    expect(stop.code).toBe(3);
    expect(stop.stdout).toContain("stop --force");
    const forced = await run(b1, "stop", "--force");
    expect(forced.stdout).toContain("서버를 멈췄습니다.");
    expect(await waitFor(() => !isAlive(readFakeClaudeLast(t)!.pid), 10000)).toBe(true);
  });

  it("passes only allowlisted env to the analyzer through a real server (R4)", async () => {
    const screen = await openAndLogin(b1, { CFV_SENTINEL: "1", CLAUDECODE: "1" });
    const res = await postProbe(screen);
    expect(res.status).toBe(200);
    for (const k of readFakeClaudeLast(t)!.envKeys.filter((k) => !OS_INJECTED.has(k))) expect(ENV_ALLOWLIST as readonly string[]).toContain(k);
  });

  it("spawns the server with only allowlisted env (R4)", async () => {
    const dump = join(t.home, "envdump.mjs");
    const out = join(t.home, "server-env.json");
    writeFileSync(dump, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(out)}, JSON.stringify(Object.keys(process.env))); process.exit(1);`);
    await openCommand({ d, version: "x", serverScript: dump, env: { ...t.env, CFV_SENTINEL: "1", CLAUDECODE: "1" }, out: () => {} });
    for (const k of (JSON.parse(readFileSync(out, "utf8")) as string[]).filter((k) => !OS_INJECTED.has(k))) expect(ENV_ALLOWLIST as readonly string[]).toContain(k);
  });

  it("replaces a stale server.json whose port answers with another program (R6)", async () => {
    const other = http.createServer((_q, s) => { s.writeHead(404); s.end(); }).listen(0, "127.0.0.1");
    await once(other, "listening");
    try {
      writeServerInfo(d.serverJson, { app: "code-flow-viewer", version: "0.1.0+1", instanceId: "gone", pid: 999999, port: (other.address() as AddressInfo).port, key: "k".repeat(43), startedAt: "2026-01-01T00:00:00Z" });
      expect((await run(b1, "open")).code).toBe(0);
      expect(readServerInfo(d.serverJson)!.instanceId).not.toBe("gone");
    } finally {
      other.close();
    }
  });

  it("fails fast when the server exits before it is ready (R10)", async () => {
    const dead = join(t.home, "dead.mjs");
    writeFileSync(dead, "process.exit(1)");
    const lines: string[] = [];
    const started = Date.now();
    const code = await openCommand({ d, version: "x", serverScript: dead, env: t.env, out: (l) => lines.push(l) });
    expect(code).toBe(1);
    expect(Date.now() - started).toBeLessThan(5000);
    expect(lines.join("\n")).toContain("서버가 시작하지 않았습니다");
  });

  it("stop with no server says so (R38)", async () => {
    const r = await run(b1, "stop");
    expect([r.code, r.stdout.trim()]).toEqual([0, "서버가 꺼져 있습니다."]);
  });

  it("status prints health JSON, or says the server is off", async () => {
    expect((await run(b1, "status")).stdout.trim()).toBe("서버가 꺼져 있습니다.");
    await run(b1, "open");
    const s = await run(b1, "status");
    expect(s.code).toBe(0);
    expect(JSON.parse(s.stdout)).toMatchObject({ app: "code-flow-viewer", busy: false });
  });

  it("server log has no key, token or cookie (R23)", async () => {
    const screen = await openAndLogin(b1);
    const info = readServerInfo(d.serverJson)!;
    await run(b1, "stop");
    const log = readFileSync(d.serverLog, "utf8");
    for (const s of [info.key, screen.cookie.split("=")[1]!, screen["x-cfv-page"], lastIssuedToken]) expect(log).not.toContain(s);
  });

  it("prints a Korean error when the data folder cannot be made (R38)", async () => {
    rmSync(d.root, { recursive: true, force: true });
    writeFileSync(d.root, "not a folder");
    for (const command of ["open", "stop", "status"]) {
      const r = await run(b1, command);
      expect([command, r.code, r.stdout, r.stderr]).toEqual([command, 1, "code-flow-viewer 오류: 데이터 폴더를 만들지 못했습니다(EEXIST).\n", ""]);
    }
  });
});

describe("timeouts", () => {
  // A stand-in old server in this process: answers health with a given version and 200 to stop, but keeps running.
  async function fakeOldServer(version: string): Promise<http.Server> {
    const srv = http.createServer((q, s) => {
      s.setHeader("content-type", "application/json");
      if (q.url === "/cli/health") {
        s.end(JSON.stringify({ app: "code-flow-viewer", version, instanceId: "old", pid: process.pid, port: (srv.address() as AddressInfo).port, startedAt: "s", busy: false }));
        return;
      }
      s.end('{"stopping":true}');
    }).listen(0, "127.0.0.1");
    await once(srv, "listening");
    writeServerInfo(d.serverJson, { app: "code-flow-viewer", version, instanceId: "old", pid: process.pid, port: (srv.address() as AddressInfo).port, key: "k".repeat(43), startedAt: "2026-01-01T00:00:00Z" });
    return srv;
  }

  it("2-1 R10: a server that never becomes ready is sent SIGTERM", async () => {
    const pidFile = join(t.home, "pid");
    const sleeper = join(t.home, "sleeper.mjs");
    writeFileSync(sleeper, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setTimeout(() => {}, 60000);`);
    const lines: string[] = [];
    // Long enough for the child Node process to start and write its pid on a loaded machine, so the
    // SIGTERM reaches a running process; still far below the real ready timeout.
    const readyMs = 2000;
    const code = await openCommand({ d, version: "x", serverScript: sleeper, env: t.env, out: (l) => lines.push(l), timeouts: { readyMs } });
    expect(code).toBe(1);
    expect(lines[0]).toMatch(/^code-flow-viewer 오류: 서버가 시작하지 않았습니다\. 로그: /);
    expect(await waitFor(() => existsSync(pidFile), 3000, 20)).toBe(true);
    expect(await waitFor(() => !isAlive(Number(readFileSync(pidFile, "utf8"))), 3000)).toBe(true);
  });

  it("2-1 R7: an old server that ignores stop ends open with the stuck-server error", async () => {
    const srv = await fakeOldServer("0.0.0+old");
    try {
      const lines: string[] = [];
      const code = await openCommand({ d, version: "1.0.0+new", serverScript: join(t.home, "unused.mjs"), env: t.env, out: (l) => lines.push(l), timeouts: { stopMs: 300 } });
      expect(code).toBe(1);
      expect(lines).toContain("code-flow-viewer 오류: 옛 서버가 멈추지 않습니다.");
    } finally {
      srv.close();
      srv.closeAllConnections();
    }
  });

  it("2-1 W3: stop reports a server that does not stop in time", async () => {
    const srv = await fakeOldServer("0.0.0+old");
    try {
      const lines: string[] = [];
      const code = await stopCommand({ d, force: false, launcherPath: "cfv", out: (l) => lines.push(l), timeoutMs: 300 });
      expect(code).toBe(1);
      expect(lines).toContain("code-flow-viewer 오류: 서버가 10초 안에 멈추지 않았습니다.");
    } finally {
      srv.close();
      srv.closeAllConnections();
    }
  });
});

describe("replacing a server of another version (R7)", () => {
  const OLD = "0.0.1+old";
  const oldInfo = (port: number, pid: number) => ({ app: "code-flow-viewer" as const, version: OLD, instanceId: "old", pid, port, key: "k".repeat(43), startedAt: "2026-01-01T00:00:00Z" });

  it("starts a new server when the old one ends while its stop request is in flight", async () => {
    const gonePid = spawnSync(process.execPath, ["-e", ""], { env: t.env }).pid; // a process that has ended
    const old = http.createServer((q, s) => {
      if (q.url === "/cli/health") {
        s.setHeader("content-type", "application/json");
        s.end(JSON.stringify({ app: "code-flow-viewer", version: OLD, instanceId: "old", pid: gonePid, port: 1, startedAt: "s", busy: false }));
        return;
      }
      // The old server ends right here: the stop request's socket drops and nothing answers any more.
      q.socket.destroy();
      old.close();
      old.closeAllConnections();
    }).listen(0, "127.0.0.1");
    await once(old, "listening");
    try {
      writeServerInfo(d.serverJson, oldInfo((old.address() as AddressInfo).port, gonePid));
      const r = await run(b1, "open");
      expect([r.code, r.stderr]).toEqual([0, ""]);
      expect(r.stdout).toMatch(URL_LINE);
      expect(readServerInfo(d.serverJson)!.instanceId).not.toBe("old");
    } finally {
      if (old.listening) old.close();
    }
  });

  it("starts the new server only after the old server's process has ended", async () => {
    const ready = join(t.home, "old-ready.json");
    const exited = join(t.home, "old-exited");
    const started = join(t.home, "new-started");
    const oldScript = join(t.home, "old-server.mjs");
    // Answers stop, stops answering health at once, but its process lingers 1.5 s before it ends.
    writeFileSync(oldScript, `
import http from "node:http";
import { renameSync, writeFileSync } from "node:fs";
const srv = http.createServer((q, s) => {
  s.setHeader("content-type", "application/json");
  if (q.url === "/cli/health") {
    s.end(JSON.stringify({ app: "code-flow-viewer", version: ${JSON.stringify(OLD)}, instanceId: "old", pid: process.pid, port: srv.address().port, startedAt: "s", busy: false }));
    return;
  }
  s.setHeader("connection", "close");
  s.end('{"stopping":true}', () => {
    srv.close();
    srv.closeAllConnections();
    setTimeout(() => { writeFileSync(${JSON.stringify(exited)}, String(Date.now())); process.exit(0); }, 1500);
  });
}).listen(0, "127.0.0.1", () => {
  writeFileSync(${JSON.stringify(ready)} + ".tmp", JSON.stringify({ port: srv.address().port, pid: process.pid }));
  renameSync(${JSON.stringify(ready)} + ".tmp", ${JSON.stringify(ready)});
});
`);
    const newScript = join(t.home, "new-server.mjs");
    writeFileSync(newScript, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(started)}, String(Date.now())); process.exit(1);`);
    spawn(process.execPath, [oldScript], { env: t.env, stdio: "ignore" });
    expect(await waitFor(() => existsSync(ready), 5000, 20)).toBe(true);
    const { port, pid } = JSON.parse(readFileSync(ready, "utf8")) as { port: number; pid: number };
    writeServerInfo(d.serverJson, oldInfo(port, pid));
    const lines: string[] = [];
    const code = await openCommand({ d, version: "0.0.1+new", serverScript: newScript, env: t.env, out: (l) => lines.push(l) });
    expect(code).toBe(1); // the stand-in new server exits at once
    expect(lines[0]).toContain("서버가 시작하지 않았습니다");
    expect(await waitFor(() => existsSync(exited), 5000, 20)).toBe(true);
    expect(Number(readFileSync(started, "utf8"))).toBeGreaterThanOrEqual(Number(readFileSync(exited, "utf8")));
  });
});
