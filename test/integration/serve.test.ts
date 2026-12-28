import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { Agent, createServer as createHttpServer, request as httpRequest } from "node:http";
import { createConnection, createServer, type AddressInfo } from "node:net";
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../helpers/testHome";
import { buildServerBundle } from "../helpers/bundle";
import { waitFor } from "../helpers/wait";
import { isAlive, killAll } from "../helpers/proc";
import { installFakeClaude, readFakeClaudeAuthRuns, readFakeClaudeLast, readFakeClaudeVersionPid, setFakeScenario, type FakeScenario } from "../helpers/fakeClaude";
import { dataDirPaths, type DataDir } from "../../src/server/dataDir";
import { readServerInfo, writeServerInfo } from "../../src/server/lifecycle/serverInfo";
import { KEPT_LOG_BYTES, MAX_LOG_BYTES } from "../../src/server/lifecycle/serverLog";
import { startServer } from "../../src/server/serve";
import { ensureDataDir } from "../../src/server/dataDir";
import { migrate, openDatabase } from "../../src/server/store/db";
import { materializeShop } from "../helpers/exampleRepos";
import { SessionBuilder } from "../helpers/sessionBuilder";
import { ANALYZER_VERSION } from "../../src/server/analysis/prompts";
import { insertAnalysisRun } from "../../src/server/store/analysisStore";
import { savePartialFlow } from "../../src/server/store/partialStore";
import { insertWorkspace, replaceRepos } from "../../src/server/store/workspaceStore";
import { AnalysisRunner } from "../../src/server/analysis/runner";
import { LoginReader } from "../../src/server/analyzer/authStatus";
import { ProbeRunner } from "../../src/server/analyzer/probe";
import { WorkspaceRegistry } from "../../src/server/workspaces/registry";
import { screenHeadersOf, type ScreenHeaders } from "../helpers/appSession";
import { openEventStream } from "../helpers/eventStream";

// R182: the stop steps that have no class to spy on (the hub, the app, the database) record their calls here while `on`.
const stopTrace = vi.hoisted(() => {
  const trace = { on: false, calls: [] as string[], add: (name: string): void => {
    if (trace.on) trace.calls.push(name);
  } };
  return trace;
});
vi.mock("../../src/server/http/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/http/events")>();
  return {
    ...actual,
    createEventHub: (...args: Parameters<typeof actual.createEventHub>) => {
      const hub = actual.createEventHub(...args);
      const close = hub.close;
      hub.close = () => {
        stopTrace.add("hub.close");
        close();
      };
      return hub;
    },
  };
});
vi.mock("../../src/server/http/app", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/http/app")>();
  return {
    ...actual,
    buildApp: (...args: Parameters<typeof actual.buildApp>) => {
      const app = actual.buildApp(...args);
      const close = app.close.bind(app) as () => Promise<undefined>;
      app.close = (() => {
        stopTrace.add("app.close");
        return close();
      }) as typeof app.close;
      return app;
    },
  };
});
vi.mock("../../src/server/store/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/store/db")>();
  return {
    ...actual,
    openDatabase: (...args: Parameters<typeof actual.openDatabase>) => {
      const db = actual.openDatabase(...args);
      const close = db.close.bind(db);
      db.close = () => {
        stopTrace.add("db.close");
        close();
      };
      return db;
    },
  };
});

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

  it("R382: a second server of the same data folder does not start, and leaves the work of the first alone", async () => {
    const info = await start();
    const dd = dataDirPaths(t.home);
    const db = openDatabase(dd.db);
    try {
      const ws = insertWorkspace(db, { root: "/w", name: "w", registeredAt: "t" });
      insertAnalysisRun(db, { id: "now", workspaceId: ws, sessionId: "s", sessionFile: "/f", analyzerVersion: ANALYZER_VERSION, model: null, batchSize: 1, concurrency: 1, startedAt: new Date().toISOString() });
      mkdirSync(join(dd.runs, "now"));
      const second = spawn(process.execPath, [bundle, "serve"], { env: t.env, cwd: t.home, stdio: ["ignore", "pipe", "ignore"] });
      let log = "";
      second.stdout!.on("data", (b) => (log += b));
      const [code] = (await once(second, "exit")) as [number | null];
      expect(code).not.toBe(0);
      expect(log).toContain("another server already runs with this data folder");
      expect(db.prepare("SELECT status FROM analysis_runs").all()).toEqual([{ status: "queued" }]);
      expect(readdirSync(dd.runs)).toEqual(["now"]);
      expect(readServerInfo(dd.serverJson)!.instanceId).toBe(info.instanceId);
    } finally { db.close(); }
  });

  it("R386: a server whose output cannot be written goes on", async () => {
    t = mk(); installFakeClaude(t); d = dataDirPaths(t.home);
    child = spawn(process.execPath, [bundle, "serve"], { env: t.env, cwd: t.home, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout!.destroy();
    child.stderr!.destroy();
    expect(await waitFor(() => readServerInfo(d.serverJson) !== null, 10_000)).toBe(true);
    const info = readServerInfo(d.serverJson)!;
    const ok = async (): Promise<boolean> => (await fetch(`http://127.0.0.1:${info.port}/cli/health`, { headers: { "x-cfv-key": info.key } }).catch(() => null))?.ok === true;
    for (let i = 0; i < 5; i++) {
      expect(await ok()).toBe(true); // each request writes a log line
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(child.exitCode).toBeNull();
  });

  it("R412: requests of someone who has not opened the screen cannot fill the disk", async () => {
    t = mk(); installFakeClaude(t); d = dataDirPaths(t.home);
    ensureDataDir(d);
    const old = "an older line\n";
    writeFileSync(d.serverLog, old.repeat(Math.ceil(MAX_LOG_BYTES / old.length)));
    const fd = openSync(d.serverLog, "a");
    child = spawn(process.execPath, [bundle, "serve"], { env: t.env, cwd: t.home, stdio: ["ignore", fd, fd] });
    closeSync(fd);
    expect(await waitFor(() => readServerInfo(d.serverJson) !== null, 10_000)).toBe(true);
    const res = await fetch(`http://127.0.0.1:${readServerInfo(d.serverJson)!.port}/${"a".repeat(15_000)}`);
    expect(res.status).toBe(401);
    expect(await waitFor(() => readFileSync(d.serverLog, "utf8").includes("GET /aaa"), 5000)).toBe(true);
    const lines = readFileSync(d.serverLog, "utf8").split("\n");
    expect(lines.join("\n").length).toBeLessThan(KEPT_LOG_BYTES + 2000);
    expect(lines[0]).toBe(old.trimEnd());
    expect(lines.filter((l) => l.includes("listening on"))).toHaveLength(1);
    expect(lines.find((l) => l.includes("GET /aaa"))!.length).toBeLessThan(300);
  });

  it("R387: git that hangs on what an earlier server left does not hold up the start, nor the stop", async () => {
    t = mk();
    const dd = dataDirPaths(t.home);
    ensureDataDir(dd);
    const repo = join(t.home, "ws", "api");
    mkdirSync(repo, { recursive: true });
    const seed = openDatabase(dd.db);
    try {
      migrate(seed);
      const ws = insertWorkspace(seed, { root: join(t.home, "ws"), name: "ws", registeredAt: "t" });
      replaceRepos(seed, ws, { repos: [{ key: "api", displayName: "api", defaultCopyPath: repo, defaultCopyBy: "auto", copies: [{ path: repo, kind: "checkout", branch: "main" }] }], skipped: [], truncated: false }, "t");
    } finally { seed.close(); }
    const bin = join(t.home, "hung-git");
    const called = join(t.home, "git-called");
    mkdirSync(bin);
    writeFileSync(join(bin, "git"), `#!/bin/sh\ncase "$*" in *git-common-dir*) echo x >> "${called}"; exec sleep 60 ;; esac\nexit 1\n`);
    chmodSync(join(bin, "git"), 0o755);
    const from = performance.now();
    const s = await startServer({ home: t.home, version: "test", env: { ...t.env, PATH: `${bin}:${t.env.PATH}` }, webDir: join(t.home, "no-web"), log: () => {} });
    try {
      expect(performance.now() - from).toBeLessThan(5000);
      expect(await waitFor(() => existsSync(called), 5000, 20)).toBe(true);
    } finally {
      const stopFrom = performance.now();
      await s.stop("test");
      expect(performance.now() - stopFrom).toBeLessThan(3000);
    }
  });

  it("takes another port when one is taken (R8), and one that cannot be known beforehand (R395)", async () => {
    t = mk();
    const blocker = createServer().listen(0, "127.0.0.1"); await once(blocker, "listening");
    const taken = (blocker.address() as AddressInfo).port;
    const ports = [taken, taken, 0];
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), pickPort: () => ports.shift()!, log: () => {} });
    try {
      expect(s.info.port).not.toBe(taken);
      expect(readServerInfo(dataDirPaths(t.home).serverJson)!.port).toBe(s.info.port);
    } finally { await s.stop("test"); blocker.close(); }
    const used: number[] = [];
    for (let i = 0; i < 4; i++) {
      const one = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
      used.push(one.info.port);
      await one.stop("test");
    }
    expect(used.every((p) => p >= 49152 && p <= 65535)).toBe(true);
    // The system's own choice is a few ports further each time.
    expect(Math.max(...used) - Math.min(...used)).toBeGreaterThan(100);
  });

  it("R396: writes server.json again when it is gone or names a server that ended, and leaves that of a running one", async () => {
    t = mk();
    const file = dataDirPaths(t.home).serverJson;
    const lines: string[] = [];
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), serverInfoIntervalMs: 20, log: (l) => lines.push(l) });
    const ours = (): boolean => readServerInfo(file)?.instanceId === s.info.instanceId;
    const ended = spawn(process.execPath, ["-e", ""]); await once(ended, "exit");
    try {
      rmSync(file);
      expect(await waitFor(ours, 2000, 10)).toBe(true);
      writeServerInfo(file, { ...s.info, instanceId: "other", pid: ended.pid! });
      expect(await waitFor(ours, 2000, 10)).toBe(true);
      // Its number was given to another program.
      writeServerInfo(file, { ...s.info, instanceId: "other", port: 1 });
      expect(await waitFor(ours, 2000, 10)).toBe(true);
      const other = createHttpServer((_req, res) => res.end(JSON.stringify({ app: "code-flow-viewer", instanceId: "other" }))).listen(0, "127.0.0.1");
      await once(other, "listening");
      writeServerInfo(file, { ...s.info, instanceId: "other", pid: ended.pid!, port: (other.address() as AddressInfo).port });
      await new Promise((r) => setTimeout(r, 200));
      expect(ours()).toBe(false);
      other.closeAllConnections(); other.close();
      rmSync(file); mkdirSync(join(file, "in-the-way"), { recursive: true });
      expect(await waitFor(() => lines.some((l) => l.includes("server.json")), 2000, 10)).toBe(true);
      await new Promise((r) => setTimeout(r, 200));
      expect(lines.filter((l) => l.includes("server.json"))).toHaveLength(1);
      rmSync(file, { recursive: true });
      expect(await waitFor(ours, 2000, 10)).toBe(true);
    } finally { await s.stop("test"); }
    await new Promise((r) => setTimeout(r, 100));
    expect(existsSync(file)).toBe(false);
  });

  it("R382, R396: a server whose lock file is gone ends, and writes nothing more into the data folder", async () => {
    for (const away of ["server.lock", "."] as const) {
      t = mk();
      const dd = dataDirPaths(t.home);
      const lines: string[] = [];
      const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), serverInfoIntervalMs: 20, log: (l) => lines.push(l) });
      try {
        await new Promise((r) => setTimeout(r, 100));
        expect(existsSync(dd.serverJson)).toBe(true);
        renameSync(join(dd.root, away), join(t.home, "away"));
        // Another server has begun with the folder.
        ensureDataDir(dd);
        writeFileSync(dd.instanceLock, "");
        await Promise.race([s.done, new Promise((_, no) => setTimeout(() => no(new Error("still runs")), 5000))]);
        expect(existsSync(dd.serverJson)).toBe(false);
        expect(lines.filter((l) => l.startsWith("stopping:"))).toEqual(["stopping: server.lock is another file now"]);
      } finally { await s.stop("test"); }
    }
  });

  it("R382: so it does when no other file has come in its place", async () => {
    t = mk();
    const dd = dataDirPaths(t.home);
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), serverInfoIntervalMs: 20, log: () => {} });
    try {
      rmSync(dd.instanceLock);
      await Promise.race([s.done, new Promise((_, no) => setTimeout(() => no(new Error("still runs")), 5000))]);
      expect(existsSync(dd.serverJson)).toBe(false);
    } finally { await s.stop("test"); }
  });

  it("R397: a server that ends gives no link, and is no server to a command", async () => {
    t = mk();
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
    const ask = (path: string, method: string): Promise<number> => fetch(`http://127.0.0.1:${s.info.port}${path}`, { method, headers: { "x-cfv-key": s.info.key } }).then((r) => r.status);
    const both = async (): Promise<number[]> => [await ask("/cli/health", "GET"), await ask("/cli/open-token", "POST")];
    expect(await both()).toEqual([200, 200]);
    let end!: () => void;
    const spy = vi.spyOn(AnalysisRunner.prototype, "shutdown").mockReturnValue(new Promise<void>((r) => (end = r)));
    try {
      const stopping = s.stop("test");
      expect(await both()).toEqual([503, 503]);
      end();
      await stopping;
    } finally {
      end();
      spy.mockRestore();
      await s.stop("cleanup");
    }
  });

  it("R387: a stop does not wait for the leftovers of an earlier server to be gone", async () => {
    t = mk();
    const dd = dataDirPaths(t.home);
    ensureDataDir(dd);
    for (let i = 0; i < 30; i++) {
      mkdirSync(join(dd.worktrees, "old-0", `d${i}`), { recursive: true });
      for (let k = 0; k < 1000; k++) writeFileSync(join(dd.worktrees, "old-0", `d${i}`, `f${k}`), "");
    }
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
    const left = (): number => readdirSync(join(dd.worktrees, "old-0")).length;
    await s.stop("test");
    expect(left()).toBeGreaterThan(0);
    const again = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
    try {
      expect(await waitFor(() => !existsSync(join(dd.worktrees, "old-0")), 20_000, 50)).toBe(true);
    } finally { await again.stop("test"); }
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
    const srv = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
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

  it("gives its stop away before a command can find it, so that no signal comes too early (R11)", async () => {
    let found: boolean | null = null;
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {}, onReady: () => (found = existsSync(d.serverJson)) });
    expect([found, existsSync(d.serverJson)]).toEqual([false, true]);
    await s.stop("test");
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
    const screen = await screenHeadersOf(await fetch(tok.url, { redirect: "manual" }));
    const pending = fetch(`${base}/api/analyzer/probe`, { method: "POST", headers: { ...screen, origin: base } });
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
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
    const dd = dataDirPaths(t.home);
    try {
      expect(existsSync(dd.db + "-wal")).toBe(true); // open: the database is in WAL mode
      await s.stop("test");
      expect(existsSync(dd.db + "-wal")).toBe(false);
    } finally { await s.stop("cleanup"); }
  });

  it("stops promptly while an idle keep-alive connection is open (R11)", async () => {
    t = mk();
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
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
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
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
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: (l) => lines.push(l) });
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
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), inboxIntervalMs: 30, log: (l) => lines.push(l) });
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
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
    const url = `http://127.0.0.1:${s.info.port}`;
    let stopped = false;
    try {
      const tok = (await (await fetch(`${url}/cli/open-token`, { method: "POST", headers: { "x-cfv-key": s.info.key } })).json()) as { url: string };
      const screen = await screenHeadersOf(await fetch(tok.url, { redirect: "manual" }));
      const api = (path: string, body: unknown) => fetch(`${url}${path}`, { method: "POST", headers: { ...screen, origin: url, "content-type": "application/json" }, body: JSON.stringify(body) });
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

    const again = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
    try {
      const db = openDatabase(dd.db);
      try {
        expect(db.prepare("SELECT status, failure_code FROM analysis_runs").all()).toMatchObject([{ status: "failed", failure_code: "server_restart" }]);
      } finally { db.close(); }
    } finally { await again.stop("test"); }
  });

  const screenFor = async (port: number, key: string): Promise<ScreenHeaders> => {
    const tok = (await (await fetch(`http://127.0.0.1:${port}/cli/open-token`, { method: "POST", headers: { "x-cfv-key": key } })).json()) as { url: string };
    return await screenHeadersOf(await fetch(tok.url, { redirect: "manual" }));
  };

  it("R182: with two event streams open, stop() ends within 1 s and both clients get a clean end of the stream", async () => {
    t = mk();
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
    const streams: Awaited<ReturnType<typeof openEventStream>>[] = [];
    try {
      const screen = await screenFor(s.info.port, s.info.key);
      for (let i = 0; i < 2; i++) streams.push(await openEventStream(s.info.port, screen));
      expect(streams.map((c) => c.status)).toEqual([200, 200]);
      expect(await waitFor(() => streams.every((c) => c.text() === "retry: 3000\n\n"), 2000, 5)).toBe(true);
      const t0 = Date.now();
      await s.stop("test");
      // Without the events step the open streams keep the in-flight count above 0 for the whole 3 s of R11,
      // and closeAllConnections then resets them (no clean end).
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(await Promise.all(streams.map((c) => c.ended))).toEqual([true, true]);
    } finally {
      for (const c of streams) c.destroy();
      await s.stop("cleanup");
    }
  });

  it("2-10 R306, R314: a start drops what another analyzer version kept, and a stop ends a login read that hangs", async () => {
    t = mk(); installFakeClaude(t, { name: "analyzer", auth: { delayMs: 60_000 } });
    const dd = dataDirPaths(t.home);
    ensureDataDir(dd);
    const seed = openDatabase(dd.db);
    const kept = (): string[] => {
      const db = openDatabase(dd.db);
      try { return (db.prepare("SELECT run_id FROM analysis_partials ORDER BY run_id").all() as { run_id: string }[]).map((r) => r.run_id); } finally { db.close(); }
    };
    let wsId: number;
    const root = join(t.home, "ws-root");
    mkdirSync(root);
    const sb = new SessionBuilder({ home: t.home, cwd: root, branch: "main" });
    sb.user("고쳐 줘");
    const sessionId = sb.write().sessionId;
    try {
      migrate(seed);
      wsId = insertWorkspace(seed, { root, name: "ws-root", registeredAt: "t" });
      for (const [id, analyzerVersion] of [["old", "0.0.1"], ["now", ANALYZER_VERSION]] as const) {
        insertAnalysisRun(seed, { id, workspaceId: wsId, sessionId, sessionFile: "/f", analyzerVersion, model: null, batchSize: 1, concurrency: 1, startedAt: "t" });
        savePartialFlow(seed, { workspaceId: wsId, sessionId: `${sessionId}-${id}` }, { runId: id, flow: { flows: [], truncatedFields: [], leftOut: 0 }, files: [], texts: [], copies: [], activityCount: 1, sessionGz: new Uint8Array(1), savedAt: "t" });
      }
    } finally { seed.close(); }
    expect(kept()).toEqual(["now", "old"]);

    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
    expect(kept()).toEqual(["now"]);
    const screen = await screenFor(s.info.port, s.info.key);
    const estimate = fetch(`http://127.0.0.1:${s.info.port}/api/workspaces/${wsId}/sessions/${sessionId}/estimate`, { headers: { ...screen } }).then((r) => r.status, () => null);
    expect(await waitFor(() => readFakeClaudeAuthRuns(t).length === 1, 10_000, 20)).toBe(true);
    const { pid } = readFakeClaudeAuthRuns(t)[0]!;
    const from = performance.now();
    await s.stop("test");
    expect(performance.now() - from).toBeLessThan(3000);
    expect(await waitFor(() => !isAlive(pid), 3000, 20)).toBe(true);
    await estimate;
  });

  it("R182, R225: stop runs the probe and login steps, the registry's refusal and abort, analysis, the wait for the registry, events, http, db", async () => {
    t = mk();
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const probeShutdown = ProbeRunner.prototype.shutdown;
    const loginShutdown = LoginReader.prototype.shutdown;
    const registryShutdown = WorkspaceRegistry.prototype.shutdown;
    const runnerShutdown = AnalysisRunner.prototype.shutdown;
    const spies = [
      vi.spyOn(ProbeRunner.prototype, "shutdown").mockImplementation(function (this: ProbeRunner) {
        stopTrace.add("probe.shutdown");
        return probeShutdown.call(this);
      }),
      vi.spyOn(LoginReader.prototype, "shutdown").mockImplementation(function (this: LoginReader) {
        stopTrace.add("login.shutdown");
        return loginShutdown.call(this);
      }),
      vi.spyOn(WorkspaceRegistry.prototype, "shutdown").mockImplementation(function (this: WorkspaceRegistry) {
        stopTrace.add("registry.shutdown"); // the refusal and the abort happen inside this call (R225)
        const done = registryShutdown.call(this);
        // The registry's wait, held open by the test: nothing after the workspaces step may run before it ends.
        return Promise.all([done, gate]).then(() => stopTrace.add("registry.settled"));
      }),
      vi.spyOn(AnalysisRunner.prototype, "shutdown").mockImplementation(function (this: AnalysisRunner) {
        stopTrace.add("runner.shutdown");
        return runnerShutdown.call(this);
      }),
    ];
    stopTrace.calls.length = 0;
    stopTrace.on = true;
    try {
      const stopping = s.stop("test");
      expect(await waitFor(() => stopTrace.calls.includes("runner.shutdown"), 2000, 5)).toBe(true);
      await new Promise((r) => setTimeout(r, 100));
      expect([...stopTrace.calls]).toEqual(["probe.shutdown", "login.shutdown", "registry.shutdown", "runner.shutdown"]);
      open();
      await stopping;
      expect([...stopTrace.calls]).toEqual(["probe.shutdown", "login.shutdown", "registry.shutdown", "runner.shutdown", "registry.settled", "hub.close", "app.close", "db.close"]);
    } finally {
      open();
      stopTrace.on = false;
      stopTrace.calls.length = 0;
      for (const spy of spies) spy.mockRestore();
      await s.stop("cleanup");
    }
  });

  it("R182, R225: a start waiting on the outside-copy refresh when stop begins gets 503 server_stopping at once, with no run row, no 500 and no unhandled rejection", async () => {
    t = mk(); installFakeClaude(t, { name: "analyzer" });
    const dd = dataDirPaths(t.home);
    const base = join(t.home, "ws-root");
    mkdirSync(base);
    const shop = materializeShop(base, t.env);
    const sb = new SessionBuilder({ home: t.home, cwd: shop.api, branch: "main" });
    sb.user("고쳐 줘");
    sb.toolUse("Read", { file_path: join(shop.api, "src/app.ts") });
    sb.assistant("done");
    const sessionId = sb.write().sessionId;
    const lines: string[] = [];
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onRejection);
    const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: (l) => lines.push(l) });
    const url = `http://127.0.0.1:${s.info.port}`;
    let stopped = false;
    try {
      const screen = await screenFor(s.info.port, s.info.key);
      const api = (path: string, body: unknown) => fetch(`${url}${path}`, { method: "POST", headers: { ...screen, origin: url, "content-type": "application/json" }, body: JSON.stringify(body) });
      const registered = await api("/api/workspaces", { path: base });
      expect(registered.status).toBe(201);
      const workspaceId = ((await registered.json()) as { workspace: { id: number } }).workspace.id;

      // From here every git call records its start and then sleeps far past the refresh's own 2 s limit per call.
      const marker = join(t.home, "git-started");
      writeFileSync(join(t.fakeBin, "git"), `#!/bin/sh\necho started >> "${marker}"\nexec sleep 30\n`);
      chmodSync(join(t.fakeBin, "git"), 0o755);
      const starting = api(`/api/workspaces/${workspaceId}/analyses`, { sessionId });
      expect(await waitFor(() => existsSync(marker), 5000, 10)).toBe(true);
      // R384: a start that is prepared is work too.
      const health = await fetch(`${url}/cli/health`, { headers: { "x-cfv-key": s.info.key } });
      expect(await health.json()).toMatchObject({ busy: true });

      const t0 = Date.now();
      await s.stop("test"); stopped = true;
      const stopMs = Date.now() - t0;
      const res = await starting;
      expect([res.status, await res.json()]).toEqual([503, { error: "server_stopping" }]);
      // Only the registry's abort, sent before the analysis step, ends the refresh this soon.
      expect(stopMs).toBeLessThan(1500);
      const db = openDatabase(dd.db);
      try {
        expect(db.prepare("SELECT COUNT(*) AS n FROM analysis_runs").get()).toEqual({ n: 0 });
      } finally { db.close(); }
      expect(lines.filter((l) => / 500 /.test(l) || l.startsWith("error ") || l.startsWith("api error") || l.includes("failed"))).toEqual([]);
      await new Promise((r) => setTimeout(r, 50)); // a late rejection would surface by now
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
      if (!stopped) await s.stop("cleanup");
    }
  });

  it("R181: serve wires the hub into the registry, the probe and the runner: their workspace, status and analysis events reach an open stream", async () => {
    const saved = { HOME: process.env.HOME, PATH: process.env.PATH };
    let s: Awaited<ReturnType<typeof startServer>> | null = null;
    let stream: Awaited<ReturnType<typeof openEventStream>> | null = null;
    try {
      t = mk(); installFakeClaude(t);
      // The in-process server hands process.env to the analyzer, so point it at the temp HOME and fake claude.
      process.env.HOME = t.home; process.env.PATH = t.env.PATH;
      const base = join(t.home, "ws-root");
      mkdirSync(base);
      const shop = materializeShop(base, t.env);
      const sb = new SessionBuilder({ home: t.home, cwd: shop.api, branch: "main" });
      sb.user("고쳐 줘");
      sb.toolUse("Read", { file_path: join(shop.api, "src/app.ts") });
      sb.assistant("done");
      const sessionId = sb.write().sessionId;
      s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
      const url = `http://127.0.0.1:${s.info.port}`;
      const screen = await screenFor(s.info.port, s.info.key);
      const api = (path: string, body?: unknown) =>
        fetch(`${url}${path}`, { method: "POST", headers: { ...screen, origin: url, "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
      const events = await openEventStream(s.info.port, screen);
      stream = events;
      expect(await waitFor(() => events.text() === "retry: 3000\n\n", 2000, 5)).toBe(true);
      const statusCount = (): number => events.text().split("event: status\n").length - 1;

      // The registry: the registration's committed row.
      const registered = await api("/api/workspaces", { path: base });
      expect(registered.status).toBe(201);
      const workspaceId = ((await registered.json()) as { workspace: { id: number } }).workspace.id;
      expect(await waitFor(() => events.text().includes(`event: workspace\ndata: {"workspaceId":${workspaceId}}\n\n`), 2000, 5)).toBe(true);
      expect(statusCount()).toBe(0);

      // The probe: one status at its start and one at its end.
      const probed = await api("/api/analyzer/probe");
      expect(probed.status).toBe(200);
      expect(await waitFor(() => statusCount() === 2, 2000, 5)).toBe(true);

      // The runner: the new run row, and the active run changed (status).
      setFakeScenario(t, { name: "analyzer", steps: { flow: ["hang"] } });
      const started = await api(`/api/workspaces/${workspaceId}/analyses`, { sessionId });
      expect(started.status).toBe(202);
      const runId = ((await started.json()) as { analysis: { id: string } }).analysis.id;
      const runBlock = `event: analysis\ndata: ${JSON.stringify({ runId, workspaceId, sessionId })}\n\n`;
      expect(await waitFor(() => events.text().includes(runBlock) && statusCount() >= 3, 5000, 5)).toBe(true);
    } finally {
      stream?.destroy();
      await s?.stop("test");
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  describe("stop while a probe runs (R11, R31)", () => {
    const saved = { HOME: process.env.HOME, PATH: process.env.PATH };
    afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });

    // The in-process server hands process.env to the analyzer, so point it at the temp HOME and fake claude.
    async function probeWhileStopping(scenario: FakeScenario, ready: (busy: () => Promise<boolean>) => boolean | Promise<boolean>) {
      t = mk(); installFakeClaude(t, scenario);
      process.env.HOME = t.home; process.env.PATH = t.env.PATH;
      const s = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
      const base = `http://127.0.0.1:${s.info.port}`;
      try {
        const tok = (await (await fetch(`${base}/cli/open-token`, { method: "POST", headers: { "x-cfv-key": s.info.key } })).json()) as { url: string };
        const opened = await fetch(tok.url, { redirect: "manual" });
        const screen = await screenHeadersOf(opened);
        const pending = fetch(`${base}/api/analyzer/probe`, { method: "POST", headers: { ...screen, origin: base } });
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
