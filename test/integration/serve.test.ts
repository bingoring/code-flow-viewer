import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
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
import { isAlive, killAll } from "../helpers/proc";
import { installFakeClaude, readFakeClaudeLast, readFakeClaudeVersionPid, setFakeScenario, type FakeScenario } from "../helpers/fakeClaude";
import { dataDirPaths, type DataDir } from "../../src/server/dataDir";
import { readServerInfo, writeServerInfo } from "../../src/server/lifecycle/serverInfo";
import { startServer } from "../../src/server/serve";
import { ensureDataDir } from "../../src/server/dataDir";
import { migrate, openDatabase } from "../../src/server/store/db";
import { materializeShop } from "../helpers/exampleRepos";
import { SessionBuilder } from "../helpers/sessionBuilder";
import { insertWorkspace } from "../../src/server/store/workspaceStore";

let bundle: string; let bundleDir: string; let t: TestHome; let d: DataDir; let child: ChildProcess | undefined; let stdout = "";
const homes: TestHome[] = [];
const mk = (): TestHome => { const h = makeTestHome(); homes.push(h); return h; };
beforeAll(async () => { bundleDir = mkdtempSync(join(tmpdir(), "cfv-b1-")); bundle = await buildServerBundle(bundleDir, "20261210000001", { web: true }); });
afterAll(() => { rmSync(bundleDir, { recursive: true, force: true }); });
afterEach(async () => {
  child?.kill("SIGKILL"); await killAll({ pattern: bundle });
  for (const h of homes.splice(0)) { await killAll({ pattern: h.home }); h.cleanup(); }
});
const sessionStart = (id: string) => JSON.stringify({ v: 1, type: "session-start", at: "2026-12-10T00:00:00Z", workspace: "/w", cwd: "/w", hookInput: { session_id: id }, repos: [] });

async function start(existing?: TestHome) {
  t = existing ?? mk(); installFakeClaude(t); d = dataDirPaths(t.home); stdout = "";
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
    t = mk();
    const blocker = createServer().listen(0, "127.0.0.1"); await once(blocker, "listening");
    const taken = (blocker.address() as AddressInfo).port;
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), preferredPort: taken, log: () => {} });
    try {
      expect(s.info.port).not.toBe(taken);
      expect(readServerInfo(dataDirPaths(t.home).serverJson)!.port).toBe(s.info.port);
    } finally { await s.stop("test"); blocker.close(); }
  });

  it("R47: server start rewrites the workspaces file from the table", async () => {
    t = mk();
    const dd = dataDirPaths(t.home);
    ensureDataDir(dd);
    const db = openDatabase(dd.db);
    migrate(db);
    insertWorkspace(db, { root: "/w/example", name: "example", registeredAt: "2026-12-10T00:00:00Z" });
    db.close();
    writeFileSync(dd.workspaces, "garbage\n");
    const srv = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), preferredPort: 0, log: () => {} });
    try {
      expect(readFileSync(dd.workspaces, "utf8")).toBe("/w/example\n");
    } finally { await srv.stop("test"); }
  });

  it("reads the inbox every few seconds while running (R35)", async () => {
    await start();
    const f = join(d.inbox, "session-start-9-9.json"); writeFileSync(f, sessionStart("s9"));
    expect(await waitFor(() => !existsSync(f), 8000)).toBe(true);
  });

  it("recovers runs/ and inbox on start (R13)", async () => {
    t = mk(); d = dataDirPaths(t.home);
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

  it("stops once when /cli/stop is followed by SIGTERM (R11)", async () => {
    const info = await start();
    const exited = new Promise<number | null>((r) => child!.on("exit", r));
    const res = await fetch(`http://127.0.0.1:${info.port}/cli/stop`, { method: "POST", headers: { "x-cfv-key": info.key } });
    expect(res.status).toBe(200); // the stop request reached the handler
    child!.kill("SIGTERM");
    expect(await exited).toBe(0);
    expect(existsSync(d.serverJson)).toBe(false);
    expect(stdout).toContain("POST /cli/stop 200");
    expect(stdout.match(/stopping:/g)).toHaveLength(1);
  });

  it("ends with code 0 when SIGTERM keeps coming until it is gone after /cli/stop (R11)", async () => {
    // Node closes its signal watchers a few milliseconds before a process that ends on its own is gone. A SIGTERM in
    // that gap ended the server by signal although the stop had run. One every millisecond until the exit hits the gap.
    for (let round = 0; round < 3; round++) {
      const info = await start();
      let gone = false;
      const exited = new Promise<number | null>((r) => child!.on("exit", (code) => { gone = true; r(code); }));
      const res = await fetch(`http://127.0.0.1:${info.port}/cli/stop`, { method: "POST", headers: { "x-cfv-key": info.key } });
      expect(res.status).toBe(200);
      while (!gone && child!.kill("SIGTERM")) await new Promise((r) => setTimeout(r, 1));
      expect(await exited).toBe(0);
      expect(stdout.match(/stopping:/g)).toHaveLength(1);
    }
  });

  it("exits well under 10 s when stopped during the claude --version stage (R11)", async () => {
    const info = await start();
    setFakeScenario(t, { name: "success", versionDelayMs: 30_000 });
    const base = `http://127.0.0.1:${info.port}`;
    const tok = (await (await fetch(`${base}/cli/open-token`, { method: "POST", headers: { "x-cfv-key": info.key } })).json()) as { url: string };
    const cookie = (await fetch(tok.url, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0]!;
    const pending = fetch(`${base}/api/analyzer/probe`, { method: "POST", headers: { cookie, origin: base } });
    expect(await waitFor(() => (readFakeClaudeVersionPid(t) ?? 0) > 0, 5000, 20)).toBe(true);
    const exited = new Promise<number | null>((r) => child!.on("exit", r));
    const t0 = Date.now();
    await fetch(`${base}/cli/stop`, { method: "POST", headers: { "x-cfv-key": info.key } });
    expect(await exited).toBe(0);
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(((await (await pending).json()) as { outcome: string }).outcome).toBe("cancelled");
    expect(isAlive(readFakeClaudeVersionPid(t)!)).toBe(false);
  });

  it("rejects an unknown subcommand with exit code 1", async () => {
    t = mk();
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

  it("2-1 R11: stop closes the database (no -wal file left)", async () => {
    t = mk();
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), preferredPort: 0, log: () => {} });
    const dd = dataDirPaths(t.home);
    try {
      expect(existsSync(dd.db + "-wal")).toBe(true); // open: the database is in WAL mode
      await s.stop("test");
      expect(existsSync(dd.db + "-wal")).toBe(false);
    } finally { await s.stop("cleanup"); }
  });

  it("stops promptly while an idle keep-alive connection is open (R11)", async () => {
    t = mk();
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), preferredPort: 0, log: () => {} });
    const agent = new Agent({ keepAlive: true });
    try {
      expect(await keepAliveGet(s.info.port, s.info.key, agent)).toBe(200);
      const t0 = Date.now();
      await s.stop("test");
      await s.done;
      expect(Date.now() - t0).toBeLessThan(2000);
    } finally { agent.destroy(); await s.stop("cleanup"); }
  });

  it("stops promptly even with a half-sent request holding a connection (R11)", async () => {
    t = mk();
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), preferredPort: 0, log: () => {} });
    const sock = createConnection({ host: "127.0.0.1", port: s.info.port });
    try {
      sock.on("error", () => {});
      await once(sock, "connect");
      sock.write(`GET /cli/health HTTP/1.1\r\nHost: 127.0.0.1:${s.info.port}\r\n`);
      await new Promise((r) => setTimeout(r, 100));
      const t0 = Date.now();
      await s.stop("test");
      expect(Date.now() - t0).toBeLessThan(2000);
    } finally { sock.destroy(); await s.stop("cleanup"); }
  });

  it("runs the stop sequence once for concurrent and repeated calls (R11)", async () => {
    t = mk();
    const lines: string[] = [];
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), preferredPort: 0, log: (l) => lines.push(l) });
    const a = s.stop("first"); const b = s.stop("second");
    expect(b).toBe(a);
    await a; await s.stop("third"); await s.done;
    expect(lines.filter((l) => l.startsWith("stopping:"))).toEqual(["stopping: first"]);
    expect(lines.filter((l) => l.includes("failed"))).toEqual([]);
    expect(existsSync(dataDirPaths(t.home).serverJson)).toBe(false);
  });

  it("logs one line and keeps serving when the periodic inbox read throws (R35)", async () => {
    t = mk(); d = dataDirPaths(t.home);
    const lines: string[] = [];
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), preferredPort: 0, inboxIntervalMs: 30, log: (l) => lines.push(l) });
    try {
      rmSync(d.inbox, { recursive: true, force: true });
      expect(await waitFor(() => lines.some((l) => l.startsWith("inbox read failed:")), 3000)).toBe(true);
      const res = await fetch(`http://127.0.0.1:${s.info.port}/cli/health`, { headers: { "x-cfv-key": s.info.key } });
      expect(res.status).toBe(200);
    } finally { await s.stop("test"); }
  });
  it("R102/R103: health reports busy=true during analysis, stop cancels and awaits cleanup before closing db, next start recovers unfinished runs", async () => {
    t = mk(); installFakeClaude(t, { name: "analyzer", steps: { flow: ["hang"] } });
    const dd = dataDirPaths(t.home);
    const base = join(t.home, "ws-root");
    mkdirSync(base);
    const shop = materializeShop(base, t.env);
    const sb = new SessionBuilder({ home: t.home, cwd: shop.api, branch: "main" });
    sb.user("고쳐 줘");
    sb.toolUse("Read", { file_path: join(shop.api, "src/app.ts") });
    sb.assistant("done");
    const sessionId = sb.write().sessionId;
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), preferredPort: 0, log: () => {} });
    const url = `http://127.0.0.1:${s.info.port}`;
    let stopped = false;
    try {
      const tok = (await (await fetch(`${url}/cli/open-token`, { method: "POST", headers: { "x-cfv-key": s.info.key } })).json()) as { url: string };
      const cookie = (await fetch(tok.url, { redirect: "manual" })).headers.get("set-cookie")!.split(";")[0]!;
      const api = (path: string, body: unknown) => fetch(`${url}${path}`, { method: "POST", headers: { cookie, origin: url, "content-type": "application/json" }, body: JSON.stringify(body) });
      const busy = async () => ((await (await fetch(`${url}/cli/health`, { headers: { "x-cfv-key": s.info.key } })).json()) as { busy: boolean }).busy;
      expect(await busy()).toBe(false);
      const ws = (await (await api("/api/workspaces", { path: base })).json()) as { workspace: { id: number } };
      const started = await api(`/api/workspaces/${ws.workspace.id}/analyses`, { sessionId });
      expect(started.status).toBe(202);
      const runId = ((await started.json()) as { analysis: { id: string } }).analysis.id;
      expect(await busy()).toBe(true);
      expect(await waitFor(() => readFakeClaudeLast(t) !== null, 15_000, 20)).toBe(true);
      const pid = readFakeClaudeLast(t)!.pid;

      await s.stop("test"); stopped = true;
      // The row is terminal by the time stop resolves, and the analyzer process and run folders are gone.
      const db = openDatabase(dd.db);
      try {
        expect(db.prepare("SELECT status, failure_code FROM analysis_runs WHERE id = ?").get(runId)).toMatchObject({ status: "cancelled", failure_code: "cancelled" });
        expect(readdirSync(dd.runs)).toEqual([]);
        expect(await waitFor(() => !isAlive(pid), 5000, 50)).toBe(true);
        // Simulate a crash: an unfinished row left behind.
        db.prepare("UPDATE analysis_runs SET status = 'analyzing', failure_code = NULL, failure_detail = NULL, finished_at = NULL WHERE id = ?").run(runId);
      } finally { db.close(); }
    } finally { if (!stopped) await s.stop("cleanup"); }

    const again = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), preferredPort: 0, log: () => {} });
    try {
      const db = openDatabase(dd.db);
      try {
        expect(db.prepare("SELECT status, failure_code FROM analysis_runs").all()).toMatchObject([{ status: "failed", failure_code: "server_restart" }]);
      } finally { db.close(); }
    } finally { await again.stop("test"); }
  });

  describe("stop while a probe runs (R11, R31)", () => {
    const saved = { HOME: process.env.HOME, PATH: process.env.PATH };
    afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

    // The in-process server hands process.env to the analyzer, so point it at the temp HOME and fake claude.
    async function probeWhileStopping(scenario: FakeScenario, ready: (busy: () => Promise<boolean>) => boolean | Promise<boolean>) {
      t = mk(); installFakeClaude(t, scenario);
      process.env.HOME = t.home; process.env.PATH = t.env.PATH;
      const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), preferredPort: 0, log: () => {} });
      const base = `http://127.0.0.1:${s.info.port}`;
      try {
        const tok = (await (await fetch(`${base}/cli/open-token`, { method: "POST", headers: { "x-cfv-key": s.info.key } })).json()) as { url: string };
        const opened = await fetch(tok.url, { redirect: "manual" });
        const cookie = opened.headers.get("set-cookie")!.split(";")[0]!;
        const pending = fetch(`${base}/api/analyzer/probe`, { method: "POST", headers: { cookie, origin: base } });
        const busy = async () => ((await (await fetch(`${base}/cli/health`, { headers: { "x-cfv-key": s.info.key } })).json()) as { busy: boolean }).busy;
        expect(await waitFor(() => ready(busy), 5000, 20)).toBe(true);
        const t0 = Date.now();
        await s.stop("test");
        const stopMs = Date.now() - t0;
        const res = await pending; // must be an answer, not a connection error
        return { body: (await res.json()) as { outcome: string }, stopMs };
      } finally { await s.stop("cleanup"); }
    }

    // The --version answer would take 30 s: stop must end that process instead of waiting for it.
    it("answers cancelled when stopped during the claude --version stage, ending that process", async () => {
      const r = await probeWhileStopping({ name: "success", versionDelayMs: 30_000 }, () => (readFakeClaudeVersionPid(t) ?? 0) > 0);
      expect(r.body.outcome).toBe("cancelled");
      expect(r.stopMs).toBeLessThan(2000);
      expect(await waitFor(() => !isAlive(readFakeClaudeVersionPid(t)!), 2000, 20)).toBe(true);
    });

    it("answers cancelled and ends the analyzer process group when stopped during the run", async () => {
      const r = await probeWhileStopping({ name: "hang" }, () => readFakeClaudeLast(t) !== null);
      expect(r.body.outcome).toBe("cancelled");
      expect(r.stopMs).toBeLessThan(3500);
      const pid = readFakeClaudeLast(t)!.pid;
      expect(await waitFor(() => !isAlive(pid), 4000, 50)).toBe(true);
      let groupAlive = true;
      try { process.kill(-pid, 0); } catch (e) { groupAlive = (e as NodeJS.ErrnoException).code !== "ESRCH"; }
      expect(groupAlive).toBe(false);
    });
  });
});
