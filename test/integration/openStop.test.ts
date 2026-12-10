import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import http from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { health } from "../../src/server/cli/client";
import { openCommand } from "../../src/server/cli/open";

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

async function openAndLogin(bundle: string, extraEnv: NodeJS.ProcessEnv = {}): Promise<string> {
  const r = await runProcess(process.execPath, [bundle, "open"], { env: { ...t.env, ...extraEnv } });
  const url = r.stdout.match(URL_LINE)![1]!;
  lastIssuedToken = new URL(url).searchParams.get("token")!;
  const res = await fetch(url, { redirect: "manual" });
  return String(res.headers.get("set-cookie")).split(";")[0]!;
}

async function postProbe(cookie: string): Promise<Response> {
  const info = readServerInfo(d.serverJson)!;
  const origin = `http://127.0.0.1:${info.port}`;
  return fetch(`${origin}/api/analyzer/probe`, { method: "POST", headers: { cookie, origin } });
}

describe("open and stop", () => {
  it("opens from cold and the URL logs in once (R7, R10, R18, R38)", async () => {
    const r = await run(b1, "open");
    expect(r.code).toBe(0);
    const url = r.stdout.split("\n")[0]!.match(URL_LINE)![1]!;
    const firstInstanceId = readServerInfo(d.serverJson)!.instanceId;
    const res = await fetch(url, { redirect: "manual" });
    expect(res.status).toBe(303);
    const cookie = String(res.headers.get("set-cookie")).split(";")[0]!;
    expect(await (await fetch(new URL("/", url), { headers: { cookie } })).text()).toContain("<title>fixture</title>");
    const again = await run(b1, "open");
    expect(readServerInfo(d.serverJson)!.instanceId).toBe(firstInstanceId);
    expect(again.stdout).toMatch(URL_LINE);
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

  it("keeps a busy server of another version and stop needs --force (R7, R11, R38)", async () => {
    installFakeClaude(t, { name: "hang" });
    const cookie = await openAndLogin(b1);
    const info = readServerInfo(d.serverJson)!;
    void postProbe(cookie).catch(() => {});
    expect(await waitFor(async () => (await health(info))?.busy === true, 5000)).toBe(true);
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
    const cookie = await openAndLogin(b1, { CFV_SENTINEL: "1", CLAUDECODE: "1" });
    const res = await postProbe(cookie);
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
    const cookie = await openAndLogin(b1);
    const info = readServerInfo(d.serverJson)!;
    await run(b1, "stop");
    const log = readFileSync(d.serverLog, "utf8");
    for (const s of [info.key, cookie.split("=")[1]!, lastIssuedToken]) expect(log).not.toContain(s);
  });
});
