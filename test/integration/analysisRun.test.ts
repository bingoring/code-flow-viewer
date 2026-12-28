import { describe, it, expect, afterEach, beforeAll, afterAll } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { makeTestHome, type TestHome } from "../helpers/testHome";
import { scratch } from "../helpers/scratch";
import { materializeShop } from "../helpers/exampleRepos";
import { installFakeClaude, readFakeAnalyzerCalls } from "../helpers/fakeClaude";
import { SessionBuilder } from "../helpers/sessionBuilder";
import { buildServerBundle } from "../helpers/bundle";
import { waitFor } from "../helpers/wait";
import { dataDirPaths } from "../../src/server/dataDir";
import { screenHeadersOf } from "../helpers/appSession";
import { startServer, type RunningServer } from "../../src/server/serve";
import type { FlowGraphResponse, StatusResponse } from "../../src/shared/api";

const s = scratch();
let t: TestHome;
let server: RunningServer | null = null;
afterEach(async () => {
  await server?.stop("test");
  server = null;
  t?.cleanup();
  s.cleanup();
});

describe("analysis run end to end", () => {
  it("R97/R101/R103: registers a workspace, analyses a session through startServer with the fake claude, stores snapshot and output, and cleans up runs/ and worktrees/", async () => {
    t = makeTestHome();
    const api = "src/app.ts";
    const flows = [
      {
        title: "주문 생성",
        sessionTaskIndex: 0,
        steps: [{ ref: "s1", node: { repo: "", kind: "function", locator: "src/middleware/auth.ts#requireUser", name: "requireUser", path: "src/middleware/auth.ts", lineStart: 4, lineEnd: 10, inputs: [], outputs: [] } }],
        links: [],
        entries: [{ step: "s1", basis: "none" }],
      },
    ];
    const base = s.realDir("cfv-e2e-");
    const shop = materializeShop(base, t.env);
    // The node names the api repo by its copy path; the runner normalizes it to the repoKey.
    flows[0]!.steps[0]!.node.repo = shop.api;
    installFakeClaude(t, { name: "analyzer", flows });
    const b = new SessionBuilder({ home: t.home, cwd: shop.api, branch: "main" });
    b.user("주문 생성 흐름을 고쳐 줘");
    for (let i = 0; i < 3; i++) b.toolUse("Read", { file_path: join(shop.api, api) });
    b.assistant("done");
    const { sessionId } = b.write();

    server = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
    const origin = `http://127.0.0.1:${server.info.port}`;
    const tok = (await (await fetch(`${origin}/cli/open-token`, { method: "POST", headers: { "x-cfv-key": server.info.key } })).json()) as { url: string };
    const screen = await screenHeadersOf(await fetch(tok.url, { redirect: "manual" }));
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${origin}${path}`, {
        method,
        headers: { ...screen, origin, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    const reg = await call("POST", "/api/workspaces", { path: base });
    expect(reg.status).toBe(201);
    const workspaceId = ((await reg.json()) as { workspace: { id: number } }).workspace.id;
    const sessions = (await (await call("GET", `/api/workspaces/${workspaceId}/sessions`)).json()) as { sessions: { id: string }[] };
    expect(sessions.sessions.map((x) => x.id)).toEqual([sessionId]);

    const url = `/api/workspaces/${workspaceId}/analyses`;
    let started = await call("POST", url, { sessionId });
    if (started.status === 409) {
      expect(((await started.json()) as { error: string }).error).toBe("confirmation_required");
      started = await call("POST", url, { sessionId, confirm: true });
    }
    expect(started.status).toBe(202);
    const id = ((await started.json()) as { analysis: { id: string } }).analysis.id;

    let status = "";
    expect(
      await waitFor(async () => {
        status = ((await (await call("GET", `/api/analyses/${id}`)).json()) as { analysis: { status: string } }).analysis.status;
        return ["completed", "failed", "cancelled"].includes(status);
      }, 30_000, 50),
    ).toBe(true);
    // 2-14 R465: the explaining of its steps takes the slot over with nothing between, and ends by itself.
    const activeKind = async () => ((await (await call("GET", "/api/status")).json()) as StatusResponse).activeRun?.kind ?? null;
    expect(["explain", null]).toContain(await activeKind());
    expect(await waitFor(async () => (await activeKind()) === null, 30_000, 50)).toBe(true);
    const flowId = ((await (await call("GET", `/api/analyses/${id}/flows`)).json()) as { flows: { id: number }[] }).flows[0]!.id;
    const { flow } = (await (await call("GET", `/api/flows/${flowId}`)).json()) as FlowGraphResponse;
    expect(await (await call("GET", `/api/flows/${flowId}/explanations`)).json()).toMatchObject({
      explanations: [{ nodeKey: flow.steps.find((s) => s.node !== null)!.node!.key }],
      steps: { total: 1, done: 1, skipped: 0 },
      job: { status: "done", covers: true },
    });

    const shown = ((await (await call("GET", `/api/analyses/${id}`)).json()) as { analysis: { failureCode: string | null; failureDetail: string | null; verified: boolean } }).analysis;
    expect([status, shown.failureCode, shown.failureDetail, shown.verified]).toEqual(["completed", null, null, true]);
    const detail = ((await (await call("GET", `/api/analyses/${id}`)).json()) as { analysis: { summary: unknown } }).analysis;
    expect(detail.summary).toMatchObject({ flowCount: 1, activityCount: 3 });

    // The stored row carries the session snapshot and the merged output.
    const d = dataDirPaths(t.home);
    const db = new DatabaseSync(d.db, { readOnly: true });
    try {
      const row = db.prepare("SELECT status, session_snapshot_json, output_json FROM analysis_runs WHERE id = ?").get(id) as {
        status: string;
        session_snapshot_json: string;
        output_json: string;
      };
      expect(row.status).toBe("completed");
      const snap = JSON.parse(row.session_snapshot_json) as { summary: { id: string }; activities: unknown[] };
      expect(snap.summary.id).toBe(sessionId);
      expect(snap.activities).toHaveLength(3);
      const out = JSON.parse(row.output_json) as { flows: { title: string }[]; activities: { seq: number }[] };
      expect(out.flows.map((f) => f.title)).toEqual(["주문 생성"]);
      expect(out.activities.map((a) => a.seq)).toEqual([1, 2, 3]);
    } finally {
      db.close();
    }

    // R101: nothing is left behind after the run.
    expect(existsSync(join(d.runs, id))).toBe(false);
    expect(readdirSync(d.runs)).toEqual([]);
    expect(readdirSync(d.worktrees)).toEqual([]);
    expect(readFakeAnalyzerCalls(t).some((c) => c.key === "flow")).toBe(true);
  });

  it("R227: GET /api/status carries the real activeRun while a run is in progress and null after it is cancelled", async () => {
    t = makeTestHome();
    const base = s.realDir("cfv-e2e-");
    const shop = materializeShop(base, t.env);
    installFakeClaude(t, { name: "analyzer", steps: { flow: ["hang"] } });
    const b = new SessionBuilder({ home: t.home, cwd: shop.api, branch: "main" });
    b.user("주문 생성 흐름을 고쳐 줘");
    b.toolUse("Read", { file_path: join(shop.api, "src/app.ts") });
    b.assistant("done");
    const { sessionId } = b.write();
    server = await startServer({ home: t.home, version: "test", env: t.env, webDir: join(t.home, "no-web"), log: () => {} });
    const origin = `http://127.0.0.1:${server.info.port}`;
    const tok = (await (await fetch(`${origin}/cli/open-token`, { method: "POST", headers: { "x-cfv-key": server.info.key } })).json()) as { url: string };
    const screen = await screenHeadersOf(await fetch(tok.url, { redirect: "manual" }));
    const call = (method: string, path: string, body?: unknown) =>
      fetch(`${origin}${path}`, {
        method,
        headers: { ...screen, origin, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const activeRun = async () => ((await (await call("GET", "/api/status")).json()) as { activeRun: unknown }).activeRun;

    const workspaceId = ((await (await call("POST", "/api/workspaces", { path: base })).json()) as { workspace: { id: number } }).workspace.id;
    expect(await activeRun()).toBeNull();
    const started = await call("POST", `/api/workspaces/${workspaceId}/analyses`, { sessionId });
    expect(started.status).toBe(202);
    const id = ((await started.json()) as { analysis: { id: string } }).analysis.id;
    expect(await activeRun()).toEqual({ runId: id, workspaceId, sessionId, kind: "analysis" });
    expect((await call("POST", `/api/analyses/${id}/cancel`)).status).toBe(200);
    expect(await waitFor(async () => (await activeRun()) === null, 15_000, 50)).toBe(true);
  });
});

describe("server bundle", () => {
  // Its own scratch: the file-level one is emptied after every test, but the bundle is built once for the block.
  const bundleScratch = scratch();
  let code: string;
  beforeAll(async () => {
    code = readFileSync(await buildServerBundle(bundleScratch.dir("cfv-bundle-"), "20261215000001"), "utf8");
  });
  afterAll(() => bundleScratch.cleanup());

  it("R105/build: server bundle inlines the diff package and imports only node: builtins", () => {
    expect(code).toMatch(/\bdiffLines\b/); // the diff package's own API is in the bundle
    // Static imports sit at line start in an esbuild ESM bundle; dynamic imports are matched by their literal.
    const specs = [
      ...code.matchAll(/^import\s[^\n;]*?\bfrom\s*["']([^"']+)["']/gm),
      ...code.matchAll(/^import\s*["']([^"']+)["']/gm),
      ...code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g),
    ].map((m) => m[1]!);
    // Relative specifiers come from code-generating string literals inside bundled libraries, not from real imports.
    const external = specs.filter((p) => !p.startsWith("node:") && !p.startsWith("."));
    expect(external).toEqual([]);
    expect(specs.length).toBeGreaterThan(0);
  });
});
