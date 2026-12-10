import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { Agent, request as httpRequest } from "node:http";
import { createConnection, createServer, type AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../helpers/testHome";
import { buildServerBundle } from "../helpers/bundle";
import { waitFor } from "../helpers/wait";
import { killAll } from "../helpers/proc";
import { installFakeClaude } from "../helpers/fakeClaude";
import { dataDirPaths, type DataDir } from "../../src/server/dataDir";
import { readServerInfo, writeServerInfo } from "../../src/server/lifecycle/serverInfo";
import { startServer } from "../../src/server/serve";

let bundle: string; let t: TestHome; let d: DataDir; let child: ChildProcess | undefined; let stdout = "";
beforeAll(async () => { bundle = await buildServerBundle(mkdtempSync(join(tmpdir(), "cfv-b1-")), "20261210000001", { web: true }); });
afterEach(async () => { child?.kill("SIGKILL"); await killAll({ pattern: bundle }); if (t) await killAll({ pattern: t.home }); t?.cleanup(); });
const sessionStart = (id: string) => JSON.stringify({ v: 1, type: "session-start", at: "2026-12-10T00:00:00Z", workspace: "/w", cwd: "/w", hookInput: { session_id: id }, repos: [] });

async function start(existing?: TestHome) {
  t = existing ?? makeTestHome(); installFakeClaude(t); d = dataDirPaths(t.home); stdout = "";
  child = spawn(process.execPath, [bundle, "serve"], { env: t.env, cwd: t.home });
  child.stdout!.on("data", (b) => (stdout += b));
  expect(await waitFor(() => readServerInfo(d.serverJson) !== null, 10_000)).toBe(true);
  return readServerInfo(d.serverJson)!;
}

describe("serve", () => {
  it("writes server.json 0600 with the build version and answers health (R8, R9, R12)", async () => {
    const info = await start();
    expect(info.version).toBe("0.1.0+20261210000001");
    expect(statSync(d.serverJson).mode & 0o777).toBe(0o600);
    const res = await fetch(`http://127.0.0.1:${info.port}/cli/health`, { headers: { "x-cfv-key": info.key } });
    expect(await res.json()).toMatchObject({ instanceId: info.instanceId, busy: false });
    expect(stdout).not.toContain(info.key);
  });

  it("falls back to a free port when the preferred port is taken (R8)", async () => {
    t = makeTestHome();
    const blocker = createServer().listen(0, "127.0.0.1"); await once(blocker, "listening");
    const taken = (blocker.address() as AddressInfo).port;
    const s = await startServer({ home: t.home, version: "test", webDir: join(t.home, "no-web"), preferredPort: taken, log: () => {} });
    try {
      expect(s.info.port).not.toBe(taken);
      expect(readServerInfo(dataDirPaths(t.home).serverJson)!.port).toBe(s.info.port);
    } finally { await s.stop("test"); blocker.close(); }
  });

  it("reads the inbox every few seconds while running (R35)", async () => {
    await start();
    const f = join(d.inbox, "session-start-9-9.json"); writeFileSync(f, sessionStart("s9"));
    expect(await waitFor(() => !existsSync(f), 8000)).toBe(true);
  });

  it("recovers runs/ and inbox on start (R13)", async () => {
    t = makeTestHome(); d = dataDirPaths(t.home);
    mkdirSync(join(d.runs, "old"), { recursive: true }); mkdirSync(d.inbox, { recursive: true });
    writeFileSync(join(d.inbox, "session-start-1-1.json"), sessionStart("s"));
    await start(t);
    expect(readdirSync(d.runs)).toEqual([]);
    expect(readdirSync(d.inbox).filter((n) => n.endsWith(".json"))).toEqual([]);
  });

  it("stops on SIGTERM and removes only its own server.json (R11)", async () => {
    await start();
    const exited = new Promise<number | null>((r) => child!.on("exit", r));
    child!.kill("SIGTERM");
    expect(await exited).toBe(0);
    expect(existsSync(d.serverJson)).toBe(false);
    const info = await start();
    writeServerInfo(d.serverJson, { ...info, instanceId: "someone-else" });
    const exited2 = new Promise<number | null>((r) => child!.on("exit", r));
    child!.kill("SIGTERM");
    expect(await exited2).toBe(0);
    expect(readFileSync(d.serverJson, "utf8")).toContain("someone-else");
  });

  it("stops after POST /cli/stop with exit code 0 and removes server.json (R11)", async () => {
    const info = await start();
    const exited = new Promise<number | null>((r) => child!.on("exit", r));
    const res = await fetch(`http://127.0.0.1:${info.port}/cli/stop`, { method: "POST", headers: { "x-cfv-key": info.key } });
    expect(await res.json()).toEqual({ stopping: true });
    expect(await exited).toBe(0);
    expect(existsSync(d.serverJson)).toBe(false);
  });

  it("stops once even when SIGTERM and /cli/stop arrive together (R11)", async () => {
    const info = await start();
    const exited = new Promise<number | null>((r) => child!.on("exit", r));
    child!.kill("SIGTERM");
    await fetch(`http://127.0.0.1:${info.port}/cli/stop`, { method: "POST", headers: { "x-cfv-key": info.key } }).catch(() => {});
    expect(await exited).toBe(0);
    expect(existsSync(d.serverJson)).toBe(false);
    expect(stdout.match(/stopping:/g)).toHaveLength(1);
  });

  it("rejects an unknown subcommand with exit code 1", async () => {
    t = makeTestHome();
    child = spawn(process.execPath, [bundle, "bogus"], { env: t.env, cwd: t.home });
    let stderr = ""; child.stderr!.on("data", (b) => (stderr += b));
    expect(await new Promise((r) => child!.on("exit", r))).toBe(1);
    expect(stderr).toContain("code-flow-viewer 오류: 알 수 없는 명령입니다: bogus");
  });
});

describe("startServer (in process)", () => {
  const keepAliveGet = (port: number, key: string, agent: Agent) =>
    new Promise<number>((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path: "/cli/health", agent, headers: { "x-cfv-key": key } }, (res) => {
        res.resume(); res.on("end", () => resolve(res.statusCode ?? 0));
      });
      req.on("error", reject); req.end();
    });

  it("stops promptly while an idle keep-alive connection is open (R11)", async () => {
    t = makeTestHome();
    const s = await startServer({ home: t.home, version: "test", webDir: join(t.home, "no-web"), preferredPort: 0, log: () => {} });
    const agent = new Agent({ keepAlive: true });
    try {
      expect(await keepAliveGet(s.info.port, s.info.key, agent)).toBe(200);
      const t0 = Date.now();
      await s.stop("test");
      await s.done;
      expect(Date.now() - t0).toBeLessThan(2000);
    } finally { agent.destroy(); }
  });

  it("stops promptly even with a half-sent request holding a connection (R11)", async () => {
    t = makeTestHome();
    const s = await startServer({ home: t.home, version: "test", webDir: join(t.home, "no-web"), preferredPort: 0, log: () => {} });
    const sock = createConnection({ host: "127.0.0.1", port: s.info.port });
    sock.on("error", () => {});
    await once(sock, "connect");
    sock.write(`GET /cli/health HTTP/1.1\r\nHost: 127.0.0.1:${s.info.port}\r\n`);
    await new Promise((r) => setTimeout(r, 100));
    const t0 = Date.now();
    await s.stop("test");
    expect(Date.now() - t0).toBeLessThan(2000);
    sock.destroy();
  });

  it("runs the stop sequence once for concurrent and repeated calls (R11)", async () => {
    t = makeTestHome();
    const lines: string[] = [];
    const s = await startServer({ home: t.home, version: "test", webDir: join(t.home, "no-web"), preferredPort: 0, log: (l) => lines.push(l) });
    const a = s.stop("first"); const b = s.stop("second");
    expect(b).toBe(a);
    await a; await s.stop("third"); await s.done;
    expect(lines.filter((l) => l.startsWith("stopping:"))).toEqual(["stopping: first"]);
    expect(lines.filter((l) => l.includes("failed"))).toEqual([]);
    expect(existsSync(dataDirPaths(t.home).serverJson)).toBe(false);
  });

  it("logs one line and keeps serving when the periodic inbox read throws (R35)", async () => {
    t = makeTestHome(); d = dataDirPaths(t.home);
    const lines: string[] = [];
    const s = await startServer({ home: t.home, version: "test", webDir: join(t.home, "no-web"), preferredPort: 0, inboxIntervalMs: 30, log: (l) => lines.push(l) });
    try {
      rmSync(d.inbox, { recursive: true, force: true });
      expect(await waitFor(() => lines.some((l) => l.startsWith("inbox read failed:")), 3000)).toBe(true);
      const res = await fetch(`http://127.0.0.1:${s.info.port}/cli/health`, { headers: { "x-cfv-key": s.info.key } });
      expect(res.status).toBe(200);
    } finally { await s.stop("test"); }
  });
});
