import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { once } from "node:events";
import { spawn } from "node:child_process";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { chmodSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { dataDirPaths, ensureDataDir, type DataDir } from "../../../src/server/dataDir";
import { writeServerInfo, type ServerInfo } from "../../../src/server/lifecycle/serverInfo";
import { requestOpenToken, requestStop } from "../../../src/server/cli/client";
import { openCommand } from "../../../src/server/cli/open";
import { statusCommand } from "../../../src/server/cli/status";
import { stopCommand } from "../../../src/server/cli/stop";
import { health } from "../../../src/server/lifecycle/serverHealth";
import { holdInstance } from "../../../src/server/lifecycle/instanceLock";
import { withStartLock } from "../../../src/server/lifecycle/startLock";
import { spawnDetachedServer } from "../../../src/server/cli/spawnServer";

const KEY = "k".repeat(43);
const INSTANCE = "inst-1";

let t: TestHome;
let d: DataDir;
const servers: http.Server[] = [];
const restoreModes: string[] = [];

beforeEach(() => {
  t = makeTestHome();
  d = dataDirPaths(t.home);
  ensureDataDir(d);
});
afterEach(async () => {
  for (const p of restoreModes.splice(0)) chmodSync(p, 0o700);
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  t.cleanup();
});

type Route = (req: IncomingMessage, res: ServerResponse) => void;

/** A stand-in for a running server: health answers as `version`; other paths go to `routes`. */
async function fakeServer(opts: { version?: string; healthBody?: object; healthStatus?: number; routes?: Record<string, Route> } = {}): Promise<ServerInfo> {
  let info!: ServerInfo;
  const srv = http.createServer((req, res) => {
    if (req.url === "/cli/health") {
      res.writeHead(opts.healthStatus ?? 200, { "content-type": "application/json" });
      res.end(JSON.stringify(opts.healthBody ?? { app: "code-flow-viewer", version: info.version, instanceId: INSTANCE, pid: info.pid, port: info.port, startedAt: info.startedAt, busy: false }));
      return;
    }
    const route = opts.routes?.[(req.url ?? "").split("?")[0]!];
    if (route) return route(req, res);
    res.writeHead(404).end();
  });
  servers.push(srv);
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  info = { app: "code-flow-viewer", version: opts.version ?? "v1", instanceId: INSTANCE, pid: process.pid, port: (srv.address() as AddressInfo).port, key: KEY, startedAt: "2026-01-01T00:00:00.000Z" };
  writeServerInfo(d.serverJson, info);
  return info;
}

const status = (code: number): Route => (_req, res) => res.writeHead(code, { "content-type": "application/json" }).end("{}");
const drop: Route = (req) => req.socket.destroy();

/** A port that was just free: connecting to it is refused. */
async function closedPortInfo(): Promise<ServerInfo> {
  const srv = http.createServer().listen(0, "127.0.0.1");
  await once(srv, "listening");
  const port = (srv.address() as AddressInfo).port;
  await new Promise<void>((r) => srv.close(() => r()));
  return { app: "code-flow-viewer", version: "v1", instanceId: INSTANCE, pid: process.pid, port, key: KEY, startedAt: "2026-01-01T00:00:00.000Z" };
}

async function open(version = "v1", dataDir: DataDir = d): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await openCommand({ d: dataDir, version, serverScript: join(t.home, "never-run.mjs"), env: t.env, out: (l) => lines.push(l) });
  return { code, lines };
}

async function stopCommandLines(opts: { force?: boolean; slowMs?: number } = {}): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await stopCommand({ d, force: false, launcherPath: "/x/cfv", out: (l) => lines.push(l), timeoutMs: 100, ...opts });
  return { code, lines };
}
const stop = () => stopCommandLines();

describe("health (R6)", () => {
  it("is a responding server only with status 200, the app name and the instanceId from server.json", async () => {
    const good = { app: "code-flow-viewer", version: "v1", instanceId: INSTANCE, pid: 1, port: 1, startedAt: "s", busy: false };
    let body: object = good;
    let code = 200;
    const s = http.createServer((_q, r) => r.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(body)));
    servers.push(s);
    s.listen(0, "127.0.0.1");
    await once(s, "listening");
    const info: ServerInfo = { app: "code-flow-viewer", version: "v1", instanceId: INSTANCE, pid: process.pid, port: (s.address() as AddressInfo).port, key: KEY, startedAt: "2026-01-01T00:00:00.000Z" };
    expect(await health(info)).toMatchObject({ instanceId: INSTANCE });
    body = { ...good, instanceId: "someone-else" };
    expect(await health(info)).toBeNull();
    body = { ...good, app: "another-app" };
    expect(await health(info)).toBeNull();
    body = good;
    code = 401;
    expect(await health(info)).toBeNull();
  });

  it("treats a server with another instanceId or app as no server", async () => {
    for (const healthBody of [
      { app: "code-flow-viewer", version: "v1", instanceId: "someone-else", pid: 1, port: 1, startedAt: "s", busy: false },
      { app: "another-app", version: "v1", instanceId: INSTANCE, pid: 1, port: 1, startedAt: "s", busy: false },
    ]) {
      let stopRequests = 0;
      await fakeServer({ healthBody, routes: { "/cli/stop": (_q, r) => { stopRequests++; status(200)(_q, r); } } });
      expect(await stop()).toEqual({ code: 0, lines: ["서버가 꺼져 있습니다."] });
      expect(stopRequests).toBe(0);
    }
  });
});

describe("another program under the port of a server that ended", () => {
  it("is no server when it resets the connection right away, and the error reaches the caller", async () => {
    // Another process: only then can the reset come before the connection is set up here.
    const child = spawn(process.execPath, ["-e", `const s = require("node:net").createServer((c) => { c.on("error", () => {}); c.resetAndDestroy(); }); s.listen(0, "127.0.0.1", () => console.log(s.address().port));`], { stdio: ["ignore", "pipe", "ignore"] });
    const lost: unknown[] = [];
    const onLost = (err: unknown): void => void lost.push(err);
    process.on("uncaughtException", onLost);
    try {
      const [port] = (await once(child.stdout, "data")) as [Buffer];
      const info: ServerInfo = { ...(await closedPortInfo()), port: Number(String(port)) };
      for (let i = 0; i < 40; i++) {
        expect(await health(info)).toBeNull();
        await expect(requestStop(info, { force: true })).rejects.toThrow("서버에 연결하지 못했습니다.");
      }
      await new Promise((r) => setTimeout(r, 50));
      expect(lost).toEqual([]);
    } finally {
      process.off("uncaughtException", onLost);
      child.kill("SIGKILL");
    }
  });

  /** What a program that sends `head` and ends the connection is taken for. */
  async function askedOf(answer: string): Promise<[unknown, unknown]> {
    const srv = createServer((c) => { c.on("error", () => {}); c.once("data", () => c.end(answer)); }).listen(0, "127.0.0.1");
    await once(srv, "listening");
    try {
      const info: ServerInfo = { ...(await closedPortInfo()), port: (srv.address() as AddressInfo).port };
      const inTime = (p: Promise<unknown>): Promise<unknown> => Promise.race([p, new Promise((r) => setTimeout(r, 7000, "no end"))]);
      return [await inTime(health(info)), await inTime(requestStop(info, { force: true }).catch((err: Error) => err.message))];
    } finally {
      srv.close();
    }
  }

  it("is no server when it switches to another protocol, which nobody asked for", async () => {
    expect(await askedOf("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n")).toEqual([null, "서버에 연결하지 못했습니다."]);
    expect(await askedOf("")).toEqual([null, "서버에 연결하지 못했습니다."]);
  }, 40_000);

  it("is the server when it gives a whole answer and closes the connection at once, with the length told or not", async () => {
    const body = JSON.stringify({ app: "code-flow-viewer", version: "v1", instanceId: INSTANCE, busy: false });
    for (const length of [`Content-Length: ${Buffer.byteLength(body)}\r\n`, ""]) {
      expect(await askedOf(`HTTP/1.1 200 OK\r\nConnection: close\r\n${length}\r\n${body}`)).toEqual([JSON.parse(body), "stopping"]);
    }
  });

  it("is given a second for an answer, and no more than 1 MB is taken of it", async () => {
    const good = { app: "code-flow-viewer", version: "v1", instanceId: INSTANCE, busy: false };
    expect(await health(await fakeServer({ healthBody: { ...good, more: "x".repeat(900_000) } }), 20_000)).toMatchObject(good);
    expect(await health(await fakeServer({ healthBody: { ...good, more: "x".repeat(1_100_000) } }), 20_000)).toBeNull();
    const silent = createServer(() => {}).listen(0, "127.0.0.1");
    await once(silent, "listening");
    const at = Date.now();
    expect(await health({ ...(await closedPortInfo()), port: (silent.address() as AddressInfo).port })).toBeNull();
    expect(Date.now() - at).toBeGreaterThan(900);
    expect(Date.now() - at).toBeLessThan(5000);
    silent.close();
  }, 40_000);

  it("is no server when it answers without an end, too slowly or with too much", async () => {
    const info = await fakeServer();
    const answers: Route[] = [
      (_q, r) => void r.writeHead(200).write("{"),
      (_q, r) => { r.writeHead(200).write("{"); setTimeout(() => r.destroy(), 20); },
      (_q, r) => { r.writeHead(200); const more = (): void => void (r.destroyed || (r.write("x".repeat(65536), more))); more(); },
      (_q, r) => r.writeHead(302, { location: `http://127.0.0.1:${info.port}/cli/health` }).end(),
    ];
    for (const answer of answers) {
      const srv = http.createServer(answer).listen(0, "127.0.0.1");
      servers.push(srv);
      await once(srv, "listening");
      expect(await health({ ...info, port: (srv.address() as AddressInfo).port }, 300)).toBeNull();
    }
  });
});

describe("a server that holds the data folder without an answer (R382)", () => {
  const SILENT_ERROR = (): string => `code-flow-viewer 오류: 서버가 켜져 있지만 응답하지 않습니다. 잠시 뒤 다시 실행하세요. 로그: ${d.serverLog}`;
  let release: (() => void) | null = null;
  beforeEach(() => {
    release = holdInstance(d.instanceLock);
  });
  afterEach(() => release?.());

  it("is neither started a second time by open, nor called off by stop and status", async () => {
    const spawned = join(t.home, "spawned");
    const script = join(t.home, "server.mjs");
    writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(spawned)}, "");`);
    const lines: string[] = [];
    const out = (l: string): number => lines.push(l);
    expect(await openCommand({ d, version: "v1", serverScript: script, env: t.env, out, timeouts: { slowMs: 200, readyMs: 1000 } })).toBe(1);
    expect(await stopCommand({ d, force: true, launcherPath: "/x/cfv", out, slowMs: 200 })).toBe(1);
    expect(await statusCommand({ d, out })).toBe(0);
    expect(lines).toEqual([SILENT_ERROR(), SILENT_ERROR(), "서버가 켜져 있지만 응답하지 않습니다."]);
    expect(existsSync(spawned)).toBe(false);
  });

  it("is named by its process number when server.json tells it, and no other program is", async () => {
    const info = await fakeServer({ healthStatus: 500 });
    const script = join(t.home, "server.mjs");
    writeFileSync(script, "setInterval(() => {}, 1000);");
    for (const [args, isServer] of [[[script, "serve"], true], [[script, "serve", "--other"], false], [["-e", "setInterval(() => {}, 1000)", "serve"], false]] as const) {
      const child = spawn(process.execPath, args, { stdio: "ignore" });
      await once(child, "spawn");
      writeServerInfo(d.serverJson, { ...info, pid: child.pid! });
      const { lines } = await stopCommandLines({ slowMs: 0 });
      child.kill("SIGKILL");
      expect(lines).toEqual([isServer ? SILENT_ERROR().replace("실행하세요.", `실행하세요. 계속 응답하지 않으면 프로세스 ${child.pid}번을 끝내세요.`) : SILENT_ERROR()]);
    }
  });

  it("is not started a second time by an open that waited for another open", async () => {
    release?.();
    const spawned = join(t.home, "spawned");
    const script = join(t.home, "server.mjs");
    writeFileSync(script, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(spawned)}, "");`);
    const lines: string[] = [];
    let opening!: Promise<number>;
    await withStartLock(d.startLock, async () => {
      opening = openCommand({ d, version: "v1", serverScript: script, env: t.env, out: (l) => lines.push(l), timeouts: { slowMs: 200, readyMs: 1000 } });
      await new Promise((r) => setTimeout(r, 500));
      release = holdInstance(d.instanceLock);
    });
    expect([await opening, lines, existsSync(spawned)]).toEqual([1, [SILENT_ERROR()], false]);
  });

  it("is used by open and stop as soon as it answers", async () => {
    const late = (routes: Record<string, Route>) => setTimeout(() => void fakeServer({ routes }), 300);
    late({ "/cli/open-token": (_q, r) => r.writeHead(200, { "content-type": "application/json" }).end('{"url":"http://127.0.0.1:1/open?token=t"}') });
    expect(await open()).toEqual({ code: 0, lines: [expect.stringContaining("http://127.0.0.1:1/open?token=t")] });
    rmSync(d.serverJson);
    late({ "/cli/stop": status(500) });
    expect(await stop()).toEqual({ code: 1, lines: ["code-flow-viewer 오류: 서버에 멈춤을 요청하지 못했습니다(상태 500)."] });
  });
});

describe("a server that begins to stop while a command is at work (R397)", () => {
  /** Answers health `answers` times, then nothing but 503, and ends 400 ms later. */
  async function stoppingServer(answers: number): Promise<void> {
    const release = holdInstance(d.instanceLock)!;
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    await once(child, "spawn");
    let left = answers;
    let info!: ServerInfo;
    const srv = http.createServer((q, r) => {
      if (q.url !== "/cli/health" || left === 0) return void r.writeHead(503).end("{}");
      r.end(JSON.stringify({ app: "code-flow-viewer", version: "v1", instanceId: INSTANCE, busy: false }));
      if (--left === 0) setTimeout(() => { rmSync(d.serverJson); child.kill("SIGKILL"); srv.close(); srv.closeAllConnections(); release(); }, 400);
    }).listen(0, "127.0.0.1");
    await once(srv, "listening");
    info = { app: "code-flow-viewer", version: "v1", instanceId: INSTANCE, pid: child.pid!, port: (srv.address() as AddressInfo).port, key: KEY, startedAt: "2026-01-01T00:00:00.000Z" };
    writeServerInfo(d.serverJson, info);
  }

  it.each([["the first look", 1], ["the look under the start lock", 2]])("is waited for by open when it began after %s, and a new one is started", async (_when, answers) => {
    await stoppingServer(answers);
    const script = join(t.home, "server.mjs");
    writeFileSync(script, `
import http from "node:http"; import { writeFileSync } from "node:fs";
const s = http.createServer((q, r) => r.end(JSON.stringify(q.url === "/cli/health" ? { app: "code-flow-viewer", version: "v1", instanceId: "new" } : { url: "http://new/" })));
s.listen(0, "127.0.0.1", () => writeFileSync(${JSON.stringify(d.serverJson)}, JSON.stringify({ app: "code-flow-viewer", version: "v1", instanceId: "new", pid: process.pid, port: s.address().port, key: ${JSON.stringify(KEY)}, startedAt: "2026-01-01T00:00:00.000Z" })));
setTimeout(() => process.exit(), 2000);
`);
    const lines: string[] = [];
    const code = await openCommand({ d, version: "v1", serverScript: script, env: t.env, out: (l) => lines.push(l) });
    expect([code, lines]).toEqual([0, ["code-flow-viewer 화면: http://new/"]]);
  });

  it("is looked for three times by open, and what is told of an earlier one is not told of the last", async () => {
    let asked = 0;
    const gone: Route = (q, r) => { asked++; status(503)(q, r); };
    await fakeServer({ routes: { "/cli/open-token": gone } });
    expect(await open()).toEqual({ code: 1, lines: ["code-flow-viewer 오류: 서버에 열기 링크를 요청하지 못했습니다(상태 503)."] });
    expect(asked).toBe(3);
    const [own, later] = ["0.1.0+20260101000000", "0.1.0+20260102000000"];
    const healthBody = { app: "code-flow-viewer", version: later, instanceId: INSTANCE, busy: false };
    await fakeServer({ healthBody, routes: { "/cli/open-token": (q, r) => {
      if (healthBody.version === own) return void r.writeHead(200).end('{"url":"http://127.0.0.1:1/open?token=t"}');
      healthBody.version = own;
      gone(q, r);
    } } });
    expect(await open(own)).toEqual({ code: 0, lines: ["code-flow-viewer 화면: http://127.0.0.1:1/open?token=t"] });
  });

  it("is waited for by stop", async () => {
    await stoppingServer(1);
    const lines: string[] = [];
    const code = await stopCommand({ d, force: false, launcherPath: "/x/cfv", out: (l) => lines.push(l) });
    expect([code, lines]).toEqual([0, ["서버를 멈췄습니다."]]);
  });
});

describe("a server that became busy after it was asked (R384)", () => {
  it("is kept by an open of another version, and stop says how to end it", async () => {
    const routes = { "/cli/stop": status(409), "/cli/open-token": (_q: IncomingMessage, r: ServerResponse) => r.writeHead(200, { "content-type": "application/json" }).end('{"url":"http://127.0.0.1:1/open?token=t"}') };
    await fakeServer({ version: "v0", routes });
    const opened = await open("v1");
    expect([opened.code, opened.lines.join("\n")]).toEqual([0, expect.stringContaining("옛 버전 서버(v0)가 분석 중이라 그대로 씁니다.")]);
    expect(await stop()).toEqual({ code: 3, lines: ['분석이 진행 중입니다. 그래도 멈추려면 다음 명령을 실행하세요: "/x/cfv" stop --force'] });
  });
});

describe("an older server that is busy (R384)", () => {
  it("is not asked to stop by open: one of an earlier version may not know the condition, and would stop", async () => {
    let stops = 0;
    await fakeServer({
      healthBody: { app: "code-flow-viewer", version: "v0", instanceId: INSTANCE, busy: true },
      routes: { "/cli/stop": (q, r) => { stops++; status(200)(q, r); }, "/cli/open-token": (_q, r) => void r.writeHead(200).end('{"url":"http://127.0.0.1:1/open?token=t"}') },
    });
    expect(await open("v1")).toEqual({ code: 0, lines: ["code-flow-viewer 화면: http://127.0.0.1:1/open?token=t", "옛 버전 서버(v0)가 분석 중이라 그대로 씁니다."] });
    expect(stops).toBe(0);
  });
});

describe("what a stop asks for (R384)", () => {
  it("lets the server refuse unless it is forced", async () => {
    const asked: string[] = [];
    await fakeServer({ routes: { "/cli/stop": (q, r) => { asked.push(q.url!); status(200)(q, r); } } });
    await stop();
    await stopCommandLines({ force: true });
    expect(asked).toEqual(["/cli/stop?unless=busy", "/cli/stop"]);
  });
});

describe("Korean error descriptions (R38)", () => {
  it("every command names the lock file that it cannot open", async () => {
    writeFileSync(d.instanceLock, "not a database, and longer than its header of 100 bytes ".repeat(4));
    const lines: string[] = [];
    const codes = [(await open()), (await stop())].map((r) => (lines.push(...r.lines), r.code));
    codes.push(await statusCommand({ d, out: (l) => lines.push(l) }));
    expect(codes).toEqual([1, 1, 1]);
    expect(lines).toEqual(Array(3).fill(`code-flow-viewer 오류: 서버의 잠금 파일을 열지 못했습니다(ERR_SQLITE_ERROR). 이 파일을 확인하세요: ${d.instanceLock}`));
  });

  it("maps request failures to the spec texts", async () => {
    const closed = await closedPortInfo();
    await expect(requestOpenToken(closed)).rejects.toThrow(/^서버에 연결하지 못했습니다\.$/);
    await expect(requestStop(closed, { force: false })).rejects.toThrow(/^서버에 연결하지 못했습니다\.$/);
    const info = await fakeServer({ routes: { "/cli/open-token": status(500), "/cli/stop": status(503) } });
    await expect(requestOpenToken(info)).rejects.toThrow(/^서버에 열기 링크를 요청하지 못했습니다\(상태 500\)\.$/);
    await expect(requestStop(info, { force: true })).rejects.toThrow(/^서버에 멈춤을 요청하지 못했습니다\(상태 503\)\.$/);
  });

  it("open prints the spec text when the open-token request fails", async () => {
    await fakeServer({ routes: { "/cli/open-token": status(500) } });
    expect(await open()).toEqual({ code: 1, lines: ["code-flow-viewer 오류: 서버에 열기 링크를 요청하지 못했습니다(상태 500)."] });
    await fakeServer({ routes: { "/cli/open-token": drop } });
    expect(await open()).toEqual({ code: 1, lines: ["code-flow-viewer 오류: 서버에 연결하지 못했습니다."] });
  });

  it("stop prints the spec text when the stop request fails", async () => {
    await fakeServer({ routes: { "/cli/stop": status(500) } });
    expect(await stop()).toEqual({ code: 1, lines: ["code-flow-viewer 오류: 서버에 멈춤을 요청하지 못했습니다(상태 500)."] });
    await fakeServer({ routes: { "/cli/stop": drop } });
    expect(await stop()).toEqual({ code: 1, lines: ["code-flow-viewer 오류: 서버에 연결하지 못했습니다."] });
  });

  it("open prints the spec text when the server process cannot be spawned", async () => {
    // The spawn's working folder is missing: spawn reports ENOENT only through the async 'error' event.
    const gone = { ...d, root: join(t.home, "gone") };
    await expect(spawnDetachedServer({ serverScript: join(t.home, "never-run.mjs"), d: gone, env: t.env })).rejects.toThrow(/^서버를 띄우지 못했습니다\(ENOENT\)\.$/);
    expect(await open("v1", gone)).toEqual({ code: 1, lines: ["code-flow-viewer 오류: 서버를 띄우지 못했습니다(ENOENT)."] });
  });

  it("open prints the spec text when the server log cannot be opened", async () => {
    chmodSync(d.logs, 0o500);
    restoreModes.push(d.logs);
    expect(await open()).toEqual({ code: 1, lines: ["code-flow-viewer 오류: 서버를 띄우지 못했습니다(EACCES)."] });
  });

  it("open prints a Korean description when the start lock cannot be made in the data folder", async () => {
    chmodSync(d.root, 0o500);
    restoreModes.push(d.root);
    expect(await open()).toEqual({ code: 1, lines: ["code-flow-viewer 오류: 데이터 폴더를 만들지 못했습니다(EACCES)."] });
  });

  it("never prints an English message after 'code-flow-viewer 오류:'", async () => {
    const lines: string[] = [];
    for (const run of [
      async () => { await fakeServer({ routes: { "/cli/open-token": drop } }); return open(); },
      async () => { await fakeServer({ routes: { "/cli/stop": drop } }); return stop(); },
      async () => { rmSync(d.serverJson); return open("v1", { ...d, root: join(t.home, "gone") }); },
    ]) lines.push(...(await run()).lines);
    expect(lines).toHaveLength(3);
    for (const l of lines) expect(l).toMatch(/^code-flow-viewer 오류: [가-힣]/);
    expect(lines.join("\n")).not.toMatch(/fetch|failed|could not|status \d/);
  });
});
