import { describe, it, expect, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { makeGitRepo } from "../../helpers/exampleRepos";
import { scratch } from "../../helpers/scratch";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { HOST, KEY, login, PORT } from "../../helpers/appSession";
import { mapLimited } from "../../../src/server/http/flowRoutes";
import { buildApp, type AppDeps } from "../../../src/server/http/app";
import { OpenTokens, WebSessions } from "../../../src/server/http/openTokens";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { insertWorkspace, replaceRepos } from "../../../src/server/store/workspaceStore";
import { insertAnalysisRun, updateAnalysisPhase } from "../../../src/server/store/analysisStore";
import { saveVerifiedRun } from "../../../src/server/store/mapStore";
import type { CodeState, SessionRead } from "../../../src/shared/api";
import type { FileStateRow, VerifiedNode, VerifiedRun } from "../../../src/server/verify/types";

const s = scratch();
const homes: TestHome[] = [];
afterEach(() => {
  s.cleanup();
  for (const h of homes.splice(0)) h.cleanup();
});

const SESSION = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION = "22222222-2222-4222-8222-222222222222";
const NO_SUCH = "00000000-0000-4000-8000-000000000000";
const snapshot = { summary: { sessionId: "x" }, instructions: [], activities: [], fileEdits: [], info: {} } as unknown as SessionRead;
const complete = { sessionSnapshot: snapshot, output: { flows: [] }, finishedAt: "2026-12-10T00:00:09Z", durationMs: 5 };
const OK = { confirmed: true } as const;
const blob = (text: string) => createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");

function put(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

const node = (path: string, extra: Partial<VerifiedNode> = {}): VerifiedNode => ({
  key: path, repoKey: "shop", kind: "function", locator: `${path}#f`, name: path, path, lineStart: 1, lineEnd: 2, inputs: [], outputs: [], role: null, notes: [], verdict: OK, registrationEnd: null, ...extra,
});

function runOf(nodes: VerifiedNode[], extra: Partial<VerifiedRun> = {}): VerifiedRun {
  return {
    nodes, links: [],
    flows: [{ index: 0, title: "흐름", sessionTaskIndex: null, steps: nodes.map((n, j) => ({ ref: `s${j}`, nodeKey: n.key, group: null, child: null, isError: false })), links: [], entries: [], debug: null }],
    activities: [], fileStates: [], warnings: [], ...extra,
  };
}

function setup() {
  const db: DatabaseSync = s.db(openDatabase(join(s.dir("cfv-flow-"), "cfv.db")));
  migrate(db);
  const workspaceId = insertWorkspace(db, { root: "/w", name: "w", registeredAt: "2026-12-10T00:00:00Z" });
  const own = s.realDir("cfv-own-");
  const def = s.realDir("cfv-def-");
  const logs: string[] = [];
  const routeLogs: string[] = []; // what the flow routes log themselves; logs also has the app's line for each request
  const register = (repoKey: string, defaultCopyPath: string, wsId = workspaceId) =>
    replaceRepos(db, wsId, { repos: [{ key: repoKey, displayName: repoKey, defaultCopyPath, defaultCopyBy: "auto", copies: [] }], skipped: [], truncated: false }, "2026-12-10T00:00:00Z");
  register("shop", def);
  const testHome = makeTestHome();
  homes.push(testHome);

  const addRun = (id: string, opts: { sessionId?: string; copyPath?: string; temp?: boolean; verifiedRun?: VerifiedRun | null; withState?: boolean; snapshot?: SessionRead } = {}) => {
    insertAnalysisRun(db, { id, workspaceId, sessionId: opts.sessionId ?? SESSION, sessionFile: "/f.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: "2026-12-10T00:00:01Z" });
    const codeState: CodeState = {
      basis: "latest" as CodeState["basis"],
      repos: opts.withState === false ? [] : [{ repoKey: "shop", displayName: "shop", copyPath: opts.copyPath ?? own, baseCopyPath: def, usedTempWorktree: opts.temp ?? false, commit: "c", branch: "main", targetBranch: null, dirty: false }],
      missingEditFiles: [], skippedEditFiles: [],
    };
    updateAnalysisPhase(db, id, "verifying", { codeState });
    if (opts.verifiedRun !== null) saveVerifiedRun(db, { runId: id, workspaceId, sessionId: opts.sessionId ?? SESSION, verified: opts.verifiedRun ?? runOf([node("src/a.ts")]), complete: { ...complete, sessionSnapshot: opts.snapshot ?? snapshot } });
  };

  /** A verified run whose files exist in `own` (and in `def`), with the hashes of what was written. */
  const withFiles = (id: string, files: Record<string, string>, states: Record<string, FileStateRow["state"]> = {}, opts: { copyPath?: string; temp?: boolean } = {}) => {
    const root = opts.copyPath ?? own;
    for (const [rel, text] of Object.entries(files)) put(root, rel, text);
    const fileStates: FileStateRow[] = Object.entries(files).map(([path, text]) => {
      const state = states[path] ?? "ok";
      return { repoKey: "shop", path, state, blobSha1: state === "ok" ? blob(text) : null };
    });
    addRun(id, { ...opts, verifiedRun: runOf(Object.keys(files).map((p) => node(p)), { fileStates }) });
  };

  const deps: AppDeps = {
    key: KEY, port: () => PORT, tokens: new OpenTokens(), sessions: new WebSessions(), stopping: () => false,
    health: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", pid: 1, port: PORT, startedAt: "s", busy: false }),
    status: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", startedAt: "s", dataDir: "/d", schemaVersion: 4, sessionStartEvents: 0, probeRunning: false, lastProbe: null, activeRun: null }),
    assets: new Map(), probe: { run: async () => { throw new Error("unused"); } }, onStopRequested: () => {}, log: (l) => logs.push(l),
    flows: { db, log: (l) => void (logs.push(l), routeLogs.push(l)), env: testHome.env },
  };
  const app = buildApp(deps);
  const ready = login(app).then(({ screen }) => screen);
  const get = async (url: string) => app.inject({ url, headers: { ...HOST, ...(await ready) } });
  const flowId = (runId: string): number => (db.prepare("SELECT id FROM flows WHERE run_id = ?").get(runId) as { id: number }).id;
  const status = async (runId: string) => {
    const r = await get(`/api/flows/${flowId(runId)}/code-status`);
    expect(r.statusCode).toBe(200);
    return r.json() as { comparedWithDefault: boolean; files: { repoKey: string; path: string; state: string }[] };
  };
  const stateOf = (body: Awaited<ReturnType<typeof status>>) => Object.fromEntries(body.files.map((f) => [f.path, f.state]));
  const code = (runId: string, query: string) => get(`/api/flows/${flowId(runId)}/code?${query}`);
  return { app, db, env: testHome.env, get, workspaceId, own, def, logs, routeLogs, addRun, withFiles, flowId, status, stateOf, code, register };
}

describe("flow reading routes", () => {
  it("R125: a request without a cookie is refused on all four routes", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "a" });
    for (const url of [`/api/analyses/r1/flows`, `/api/workspaces/${x.workspaceId}/sessions/${SESSION}/flows`, "/api/flows/1", "/api/flows/1/code-status"]) {
      const r = await x.app.inject({ url, headers: HOST });
      expect([url, r.statusCode, r.json()]).toEqual([url, 401, { error: "no_session" }]);
    }
  });

  it("R125: lists the flows of a run in the analyzer's order, with step counts and the confirmed ratio", async () => {
    const x = setup();
    const nodes = [node("src/a.ts"), node("src/b.ts", { verdict: { confirmed: false, reason: "symbol_missing" } })];
    const two = runOf(nodes);
    two.flows[0]!.entries = [0, 1].map((j) => ({ stepRef: `s${j}`, role: "other" as const, basis: "none" as const, basisActivitySeq: null, basisVerdict: null, trigger: null }));
    two.flows.push({ ...two.flows[0]!, index: 1, title: "두번째" });
    x.addRun(NO_SUCH, { verifiedRun: two });
    const r = await x.get(`/api/analyses/${NO_SUCH}/flows`);
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.json().flows.map((f: { title: string }) => f.title)).toEqual(["흐름", "두번째"]);
    expect(r.json().flows[0]).toMatchObject({ runId: NO_SUCH, sessionId: SESSION, status: "latest", stepCount: 2, confirmedSteps: 1, countedSteps: 2 });
  });

  it("R125: lists the flows of a session newest first, superseded ones included; an unknown session is empty and an unknown workspace is 404", async () => {
    const x = setup();
    x.addRun("11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    x.addRun("22222222-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    x.addRun("33333333-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { sessionId: OTHER_SESSION });
    const r = await x.get(`/api/workspaces/${x.workspaceId}/sessions/${SESSION}/flows`);
    expect(r.statusCode).toBe(200);
    expect(r.json().flows.map((f: { runId: string; status: string }) => `${f.runId.slice(0, 2)}:${f.status}`)).toEqual(["22:latest", "11:superseded"]);
    const empty = await x.get(`/api/workspaces/${x.workspaceId}/sessions/${NO_SUCH}/flows`);
    expect([empty.statusCode, empty.json()]).toEqual([200, { flows: [] }]);
    const noWs = await x.get(`/api/workspaces/99/sessions/${SESSION}/flows`);
    expect([noWs.statusCode, noWs.json()]).toEqual([404, { error: "workspace_not_found" }]);
    // another workspace's flows of the same session never show up
    const other = insertWorkspace(x.db, { root: "/o", name: "o", registeredAt: "t" });
    expect((await x.get(`/api/workspaces/${other}/sessions/${SESSION}/flows`)).json()).toEqual({ flows: [] });
  });

  it("R125: a run that was not verified has an empty list whatever its status; an unknown run is 404 analysis_not_found", async () => {
    const x = setup();
    x.addRun("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", { verifiedRun: null });
    x.db.prepare("UPDATE analysis_runs SET status = 'completed' WHERE id = ?").run("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    // flows hanging on a run that is not marked verified must not leak either
    x.addRun("bbbbbbbb-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    x.db.prepare("UPDATE analysis_runs SET verified = 0 WHERE id = ?").run("bbbbbbbb-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    for (const id of ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]) {
      const r = await x.get(`/api/analyses/${id}/flows`);
      expect([r.statusCode, r.json()]).toEqual([200, { flows: [] }]);
    }
    const no = await x.get(`/api/analyses/${NO_SUCH}/flows`);
    expect([no.statusCode, no.json()]).toEqual([404, { error: "analysis_not_found" }]);
    const bad = await x.get("/api/analyses/nope/flows");
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: "invalid_id" }]);
  });

  it("R125: the flow graph carries groups, cause lines, activities (sessionSeen) and server-computed verdicts", async () => {
    const x = setup();
    const run: VerifiedRun = {
      nodes: [node("src/route.ts", { kind: "endpoint", registrationEnd: 2 }), node("src/svc.ts"), node("src/boom.ts")],
      links: [
        { fromKey: "src/route.ts", toKey: "src/svc.ts", kind: "call", evidence: { repoKey: "shop", path: "src/route.ts", line: 2 }, claimedLine: 2, claimed: { repoKey: "shop", path: "src/route.ts", line: 2 }, linkKey: null, why: null, verdict: OK },
        { fromKey: "src/svc.ts", toKey: "src/boom.ts", kind: "call", evidence: null, claimedLine: null, claimed: null, linkKey: null, why: null, verdict: { confirmed: false, reason: "no_evidence" } },
      ],
      flows: [{
        index: 0, title: "흐름 A", sessionTaskIndex: 1,
        steps: [
          { ref: "s1", nodeKey: "src/route.ts", group: null, child: null, isError: false },
          { ref: "g", nodeKey: null, group: { name: "묶음", ownerRef: "s1" }, child: null, isError: false },
          { ref: "s2", nodeKey: "src/svc.ts", group: null, child: null, isError: false },
          { ref: "s3", nodeKey: "src/boom.ts", group: null, child: null, isError: true },
        ],
        links: [{ fromRef: "s1", toRef: "s2", linkIdx: 0 }, { fromRef: "s2", toRef: "s3", linkIdx: 1 }],
        entries: [{ stepRef: "s1", role: "main", basis: "error_request", basisActivitySeq: null, basisVerdict: "accepted", trigger: null }],
        debug: {
          symptom: { source: "web", errorType: "TypeError", message: "boom", stackFiles: [{ repo: "shop", path: "src/boom.ts" }] },
          errorStepRef: "s3",
          causes: [{ stepRef: "s3", line: { kind: "state", repoKey: "shop", path: "src/state.ts", line: 7 }, name: "상태 원인", activitySeqs: [1], verdict: OK }],
        },
      }],
      activities: [{ seq: 1, kind: "read", summary: "읽음", targets: [], mappings: [{ flowIndex: 0, stepRef: "s2", verdict: "match" }] }],
      fileStates: [], warnings: [],
    };
    x.addRun(NO_SUCH, { verifiedRun: run });
    const r = await x.get(`/api/flows/${x.flowId(NO_SUCH)}`);
    expect(r.statusCode).toBe(200);
    const { flow, verdicts } = r.json();
    expect(flow).toMatchObject({ runId: NO_SUCH, title: "흐름 A", status: "latest" });
    const byRef = (ref: string) => flow.steps.find((st: { ref: string }) => st.ref === ref);
    expect(byRef("g").group).toMatchObject({ name: "묶음", ownerStepId: byRef("s1").id });
    expect(byRef("s2").sessionSeen).toBe(true);
    expect(byRef("s1").sessionSeen).toBe(false);
    expect(byRef("s3").isError).toBe(true);
    expect(byRef("s3").node.verdict).toEqual({ confirmed: true });
    expect(JSON.stringify(flow)).toContain("상태 원인");
    expect(flow.links.map((l: { claimed: unknown }) => l.claimed)).toEqual([{ repoKey: "shop", path: "src/route.ts", line: 2 }, null]);
    expect(verdicts.scope).toBe("main");
    expect(verdicts.countedSteps).toBeGreaterThan(0);
    expect(typeof verdicts.stepVerdicts[byRef("s2").id]).toBe("boolean");
    // R125: no absolute copy path in any answer
    expect(r.body).not.toContain(x.own);
  });

  it("R125: an unknown flow, or a flow id that is not a positive integer, is 404 flow_not_found on both flow routes", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "a" });
    for (const id of ["999", "0", "-1", "abc", "1.5", "01x", "12345678901234567890"]) {
      for (const tail of ["", "/code-status"]) {
        const r = await x.get(`/api/flows/${id}${tail}`);
        expect([id + tail, r.statusCode, r.json()]).toEqual([id + tail, 404, { error: "flow_not_found" }]);
      }
    }
  });

  it("R125: an unexpected failure is a fixed 500 that logs only the path and the code", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "a" });
    x.db.exec("DROP TABLE flow_steps");
    const r = await x.get(`/api/flows/${x.flowId("r1")}`);
    expect([r.statusCode, r.json()]).toEqual([500, { error: "internal_error" }]);
    expect(x.logs.some((l) => l.startsWith("api error /api/flows/"))).toBe(true);
  });
});

describe("session view route", () => {
  it("R134: the flow's part of the run's stored snapshot, with the edit paths of the run's own copy made relative", async () => {
    const x = setup();
    const unknown = { state: "unknown", reason: "no_base" } as const;
    const act = (seq: number, toolName: string) => ({ seq, at: `t${seq}`, actor: { kind: "main" }, toolUseId: `toolu_${seq}`, toolName, input: { file_path: join(x.own, "src/a.ts") }, inputPreview: `p${seq}`, result: "ok", resultAt: null, instructionIndex: 1 });
    const edit = (path: string) => ({ path, activitySeqs: [2], before: unknown, after: unknown, source: "edit_input", hunks: null, afterRanges: null, shellMentionAfterLastEdit: false, diffTimedOut: false });
    const stored = { ...snapshot, activities: [act(1, "Read"), act(2, "Edit"), act(3, "Bash")], fileEdits: [edit("/elsewhere/b.ts"), edit(join(x.own, "src/a.ts"))] } as unknown as SessionRead;
    const run = runOf([node("src/a.ts")], { activities: [{ seq: 2, kind: "edit", summary: "고침", targets: [], mappings: [{ flowIndex: 0, stepRef: "s0", verdict: "match" }] }] });
    x.addRun("r1", { verifiedRun: run, snapshot: stored });
    const r = await x.get(`/api/flows/${x.flowId("r1")}/session-view`);
    expect([r.statusCode, r.headers["cache-control"], r.json()]).toEqual([200, "no-store", {
      activities: [{ seq: 2, at: "t2", actor: { kind: "main" }, toolName: "Edit", inputPreview: "p2", result: "ok" }],
      edits: [{ index: 1, repoKey: "shop", path: "src/a.ts", activitySeqs: [2], hunks: null, afterRanges: null, omittedLines: 0, cutLines: false, noDiff: "unknown_content", shellMentionAfterLastEdit: false }],
      unmappedEdits: 1,
      otherActivities: 2,
    }]);
    expect(r.body).not.toContain(x.own);
    expect(x.routeLogs).toEqual([]);
  });

  it("R134: a failure is a fixed 500 that logs only the path and the code, never the session's text", async () => {
    const x = setup();
    x.addRun("r1");
    // The parser's message quotes the start of the stored text.
    x.db.exec("UPDATE analysis_runs SET session_snapshot_json = 'secret session text'");
    const path = `/api/flows/${x.flowId("r1")}/session-view`;
    const r = await x.get(`${path}?q=secret`);
    expect([r.statusCode, r.json()]).toEqual([500, { error: "internal_error" }]);
    expect(x.routeLogs).toEqual([`api error ${path} SyntaxError`]);
  });

  it("R134: a run without a snapshot gives an empty view", async () => {
    const x = setup();
    x.addRun("r1");
    x.db.exec("UPDATE analysis_runs SET session_snapshot_json = NULL, code_state_json = NULL");
    const r = await x.get(`/api/flows/${x.flowId("r1")}/session-view`);
    expect([r.statusCode, r.json()]).toEqual([200, { activities: [], edits: [], unmappedEdits: 0, otherActivities: 0 }]);
  });

  it("R134: no cookie is 401; an unknown flow and an id that is not a number are 404 flow_not_found", async () => {
    const x = setup();
    x.addRun("r1");
    const r = await x.app.inject({ url: `/api/flows/${x.flowId("r1")}/session-view`, headers: HOST });
    expect([r.statusCode, r.json()]).toEqual([401, { error: "no_session" }]);
    for (const id of ["999", "0", "abc"]) {
      const no = await x.get(`/api/flows/${id}/session-view`);
      expect([id, no.statusCode, no.json()]).toEqual([id, 404, { error: "flow_not_found" }]);
    }
  });
});

describe("code status route", () => {
  it("R126: the same copy untouched is same; the answer holds repo keys and relative paths only", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "alpha\n", "src/b.ts": "beta\n" });
    const r = await x.get(`/api/flows/${x.flowId("r1")}/code-status`);
    expect(r.json()).toEqual({ comparedWithDefault: false, files: [{ repoKey: "shop", path: "src/a.ts", state: "same" }, { repoKey: "shop", path: "src/b.ts", state: "same" }] });
    expect(r.body).not.toContain(x.own);
    expect(r.body).not.toContain(x.def);
  });

  it("R126: an edited file is changed, a deleted file is missing, and the others stay same", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "alpha\n", "src/b.ts": "beta\n", "src/c.ts": "gamma\n" });
    writeFileSync(join(x.own, "src/a.ts"), "alpha edited\n");
    unlinkSync(join(x.own, "src/b.ts"));
    const b = await x.status("r1");
    expect(x.stateOf(b)).toEqual({ "src/a.ts": "changed", "src/b.ts": "missing", "src/c.ts": "same" });
    expect(b.comparedWithDefault).toBe(false);
  });

  it("R126: a file replaced by a symlink that points outside the copy is missing and its content is never read", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "alpha\n", "src/dir/b.ts": "beta\n" });
    const outside = s.realDir("cfv-outside-");
    put(outside, "secret.ts", "alpha\n"); // same content: a followed link would read as same
    unlinkSync(join(x.own, "src/a.ts"));
    symlinkSync(join(outside, "secret.ts"), join(x.own, "src/a.ts"));
    rmSync(join(x.own, "src/dir"), { recursive: true });
    symlinkSync(outside, join(x.own, "src/dir")); // a directory link
    put(outside, "b.ts", "beta\n");
    const b = await x.status("r1");
    expect(x.stateOf(b)).toEqual({ "src/a.ts": "missing", "src/dir/b.ts": "missing" });
  });

  it("R126: a path that is not a regular file (a directory) is missing, and a FIFO neither blocks nor reads", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "alpha\n", "src/b.ts": "beta\n" });
    unlinkSync(join(x.own, "src/a.ts"));
    mkdirSync(join(x.own, "src/a.ts"));
    unlinkSync(join(x.own, "src/b.ts"));
    execFileSync("mkfifo", [join(x.own, "src/b.ts")]);
    const b = await x.status("r1");
    expect(x.stateOf(b)).toEqual({ "src/a.ts": "missing", "src/b.ts": "missing" });
  });

  it("R126: a saved state of unreadable is unknown and a saved state of missing is missing, even when the file exists now", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "alpha\n", "src/b.ts": "beta\n", "src/c.ts": "gamma\n" }, { "src/a.ts": "unreadable", "src/b.ts": "missing" });
    const b = await x.status("r1");
    expect(x.stateOf(b)).toEqual({ "src/a.ts": "unknown", "src/b.ts": "missing", "src/c.ts": "same" });
  });

  it("R126: a file that exists but cannot be read now is unknown", async () => {
    if (process.getuid?.() === 0) return; // root reads anything
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "alpha\n" });
    const { chmodSync } = await import("node:fs");
    chmodSync(join(x.own, "src/a.ts"), 0o000);
    try {
      expect(x.stateOf(await x.status("r1"))).toEqual({ "src/a.ts": "unknown" });
    } finally {
      chmodSync(join(x.own, "src/a.ts"), 0o600);
    }
  });

  it("R126: a run on a temporary worktree is compared with the default copy and says so", async () => {
    const x = setup();
    const temp = s.realDir("cfv-temp-");
    const files = { "src/a.ts": "alpha\n", "src/b.ts": "beta\n" };
    x.withFiles("r1", files, {}, { copyPath: temp, temp: true });
    for (const [rel, text] of Object.entries(files)) put(x.def, rel, text);
    rmSync(temp, { recursive: true, force: true }); // the temporary worktree is gone, as it is after a run
    put(x.def, "src/a.ts", "alpha moved on\n");
    const b = await x.status("r1");
    expect(b.comparedWithDefault).toBe(true);
    expect(x.stateOf(b)).toEqual({ "src/a.ts": "changed", "src/b.ts": "same" });
  });

  it("R126: a temporary-worktree run still compares with the default copy while its worktree folder exists", async () => {
    const x = setup();
    const temp = s.realDir("cfv-temp-");
    x.withFiles("r1", { "src/a.ts": "alpha\n" }, {}, { copyPath: temp, temp: true });
    put(x.def, "src/a.ts", "different default\n"); // the temp copy still matches, the default does not
    const b = await x.status("r1");
    expect(b).toMatchObject({ comparedWithDefault: true });
    expect(x.stateOf(b)).toEqual({ "src/a.ts": "changed" });
  });

  it("R126: a run's own copy that is gone falls back to the default copy and says so", async () => {
    const x = setup();
    const gone = s.realDir("cfv-gone-");
    x.withFiles("r1", { "src/a.ts": "alpha\n" }, {}, { copyPath: gone });
    put(x.def, "src/a.ts", "alpha\n");
    rmSync(gone, { recursive: true, force: true });
    const b = await x.status("r1");
    expect(b.comparedWithDefault).toBe(true);
    expect(x.stateOf(b)).toEqual({ "src/a.ts": "same" });
  });

  it("R126: when the run's own copy is the default copy, comparedWithDefault stays false", async () => {
    const x = setup();
    x.register("shop", x.own);
    x.withFiles("r1", { "src/a.ts": "alpha\n" });
    expect((await x.status("r1")).comparedWithDefault).toBe(false);
  });

  it("R126: a repo that is no longer registered is repo_missing for all its files, without comparing anything", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "alpha\n" });
    x.register("other", x.def); // the workspace now knows another repo only
    const b = await x.status("r1");
    expect(b).toEqual({ comparedWithDefault: false, files: [{ repoKey: "shop", path: "src/a.ts", state: "repo_missing" }] });
  });

  it("R126: neither the run's copy nor the default copy exists is repo_missing", async () => {
    const x = setup();
    const temp = s.realDir("cfv-temp-");
    x.withFiles("r1", { "src/a.ts": "alpha\n" }, {}, { copyPath: temp, temp: true });
    rmSync(temp, { recursive: true, force: true });
    rmSync(x.def, { recursive: true, force: true });
    expect(x.stateOf(await x.status("r1"))).toEqual({ "src/a.ts": "repo_missing" });
  });

  it("R126: only the files this flow uses are checked, and a changed file is not written anywhere", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "alpha\n" });
    // another file state of the same run that no step of the flow uses
    x.db.prepare("INSERT INTO file_states (run_id, repo_key, path, state, blob_sha1) VALUES ('r1', 'shop', 'src/unused.ts', 'ok', ?)").run("d".repeat(40));
    writeFileSync(join(x.own, "src/a.ts"), "edited\n");
    const before = x.db.prepare("SELECT * FROM file_states ORDER BY path").all();
    expect(x.stateOf(await x.status("r1"))).toEqual({ "src/a.ts": "changed" });
    expect(x.db.prepare("SELECT * FROM file_states ORDER BY path").all()).toEqual(before);
  });

  it("R126: many files are all answered in order", async () => {
    const x = setup();
    const files: Record<string, string> = {};
    for (let i = 0; i < 40; i++) files[`src/f${String(i).padStart(2, "0")}.ts`] = `file ${i}\n`;
    x.withFiles("r1", files);
    writeFileSync(join(x.own, "src/f07.ts"), "edited\n");
    const b = await x.status("r1");
    expect(b.files).toHaveLength(40);
    expect(b.files.filter((f) => f.state === "changed").map((f) => f.path)).toEqual(["src/f07.ts"]);
    expect(b.files.filter((f) => f.state === "same")).toHaveLength(39);
  });
});

describe("code snippet route", () => {
  const A = "repo=shop&path=src/a.ts";

  it("R136: gives the lines of a file of the flow, without any absolute path and without a log line", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "one\ntwo\nthree\n" });
    const r = await x.code("r1", `${A}&from=2&to=3`);
    expect([r.statusCode, r.headers["cache-control"], r.json()]).toEqual([200, "no-store", {
      repoKey: "shop", path: "src/a.ts", content: "analyzed", from: 2, totalLines: 3, lines: ["two", "three"], cutLines: false,
    }]);
    expect(x.routeLogs).toEqual([]);
  });

  it("2-9 R275: a file that only the line of a trigger names is one of the flow's files, for its code and for its state", async () => {
    const x = setup();
    const files = { "src/a.ts": "one\n", "src/jobs.ts": "// at night\n" };
    for (const [path, text] of Object.entries(files)) put(x.own, path, text);
    const run = runOf([node("src/a.ts")], { fileStates: Object.entries(files).map(([path, text]) => ({ repoKey: "shop", path, state: "ok", blobSha1: blob(text) })) });
    run.flows[0]!.entries = [{ stepRef: "s0", role: "main", basis: "none", basisActivitySeq: null, basisVerdict: null, trigger: { kind: "schedule", name: "t", line: { repoKey: "shop", path: "src/jobs.ts", line: 1 } } }];
    x.addRun("r1", { verifiedRun: run });
    const r = await x.code("r1", "repo=shop&path=src/jobs.ts&from=1&to=1");
    expect([r.statusCode, r.json().lines]).toEqual([200, ["// at night"]]);
    writeFileSync(join(x.own, "src/jobs.ts"), "// at noon\n");
    expect((await x.status("r1")).files.map((f) => [f.path, f.state])).toEqual([["src/a.ts", "same"], ["src/jobs.ts", "changed"]]);
  });

  it("R136: a pair that is not exactly one of the flow's files is 404 file_not_in_flow, even when the copy has the file", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "one\n" });
    put(x.own, "src/secret.ts", "SECRET\n");
    put(x.def, "secret.ts", "SECRET\n");
    const outside = `${basename(x.def)}/secret.ts`; // x.def is next to x.own
    // A file that the run read for another flow.
    x.db.prepare("INSERT INTO file_states (run_id, repo_key, path, state, blob_sha1) VALUES ('r1', 'shop', 'src/secret.ts', 'ok', ?)").run(blob("SECRET\n"));
    const pairs: [string, string][] = [
      ["shop", "src/secret.ts"], ["shop", `../${outside}`], ["shop", `src/../../${outside}`], ["shop", join(x.own, "src/a.ts")],
      ["shop", "./src/a.ts"], ["shop", "src//a.ts"], ["shop", "src/a.ts/"], ["shop", "src/A.ts"], ["shop", "src/a.ts\0"], ["shop", ""],
      ["other", "src/a.ts"], ["", "src/a.ts"],
    ];
    for (const [repo, path] of pairs) {
      const r = await x.code("r1", `repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(path)}&from=1&to=10`);
      expect([repo, path, r.statusCode, r.json()]).toEqual([repo, path, 404, { error: "file_not_in_flow" }]);
    }
    expect(x.routeLogs).toEqual([]);
  });

  it("R136: a file of the flow that now is a link out of the copy is missing, and nothing from outside is in the answer", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "SECRET\n", "src/dir/b.ts": "SECRET\n" });
    const outside = s.realDir("cfv-outside-");
    put(outside, "secret.ts", "SECRET\n"); // same content: a followed link would be analyzed
    put(outside, "b.ts", "changed SECRET\n");
    unlinkSync(join(x.own, "src/a.ts"));
    symlinkSync(join(outside, "secret.ts"), join(x.own, "src/a.ts"));
    rmSync(join(x.own, "src/dir"), { recursive: true });
    symlinkSync(outside, join(x.own, "src/dir"));
    for (const path of ["src/a.ts", "src/dir/b.ts"]) {
      const r = await x.code("r1", `repo=shop&path=${path}&from=1&to=10`);
      expect([r.statusCode, r.json()]).toEqual([200, { repoKey: "shop", path, content: "unavailable", reason: "missing" }]);
      expect(r.body).not.toContain("SECRET");
    }
  });

  it("R136: a range that is wrong, and an argument that is missing or comes twice, are 400 invalid_range", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "one\n" });
    const ranges = [
      "from=1&to=401", "from=0&to=5", "from=5&to=4", "from=a&to=5", "from=1&to=b", "from=1.5&to=5", "from=-1&to=5", "from=1e1&to=20", "from=%201&to=5",
      "from=01&to=5", "from=&to=5", "from=1&to=", "from=1&to=99999999999999999999", "from=1", "to=5", "", "from=1&from=1&to=5", "from=1&to=5&to=5",
    ];
    const queries = [...ranges.map((q) => `${A}&${q}`), "path=src/a.ts&from=1&to=5", "repo=shop&from=1&to=5", `${A}&repo=shop&from=1&to=5`, `${A}&path=src/a.ts&from=1&to=5`];
    for (const q of queries) {
      const r = await x.code("r1", q);
      expect([q, r.statusCode, r.json()]).toEqual([q, 400, { error: "invalid_range" }]);
    }
    expect((await x.code("r1", `${A}&from=1&to=400`)).statusCode).toBe(200);
    expect((await x.code("r1", `${A}&from=1000000&to=1000399`)).json()).toMatchObject({ from: 1000000, totalLines: 1, lines: [] });
    expect(x.routeLogs).toEqual([]);
  });

  it("R137: a repo that is no longer registered, or that has no folder left, is repo_missing", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "one\n" });
    const missing = { repoKey: "shop", path: "src/a.ts", content: "unavailable", reason: "repo_missing" };
    x.register("other", x.def);
    const r = await x.code("r1", `${A}&from=1&to=5`);
    expect([r.statusCode, r.json()]).toEqual([200, missing]);
    x.register("shop", x.def);
    expect((await x.code("r1", `${A}&from=1&to=5`)).json()).toMatchObject({ content: "analyzed" });
    rmSync(x.own, { recursive: true });
    rmSync(x.def, { recursive: true });
    expect((await x.code("r1", `${A}&from=1&to=5`)).json()).toEqual(missing);
  });

  it("R137: after a run on a temporary worktree the default copy is read, then the repo the worktree came from", async () => {
    const x = setup();
    const temp = s.realDir("cfv-temp-");
    x.withFiles("r1", { "src/a.ts": "analyzed\n" }, {}, { copyPath: temp, temp: true });
    put(x.def, "src/a.ts", "default copy\n");
    expect((await x.code("r1", `${A}&from=1&to=5`)).json()).toMatchObject({ content: "current", lines: ["default copy"] });
    // The default copy is another clone now; the run's base copy (x.def) still has the content in git.
    makeGitRepo(x.def, { "src/a.ts": "analyzed\n" }, { env: x.env });
    const moved = s.realDir("cfv-moved-");
    put(moved, "src/a.ts", "moved copy\n");
    x.register("shop", moved);
    expect((await x.code("r1", `${A}&from=1&to=5`)).json()).toMatchObject({ content: "analyzed", lines: ["analyzed"] });
  });

  it("R136: no cookie is 401; an unknown flow and an id that is not a number are 404 flow_not_found", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "one\n" });
    const r = await x.app.inject({ url: `/api/flows/${x.flowId("r1")}/code?${A}&from=1&to=5`, headers: HOST });
    expect([r.statusCode, r.json()]).toEqual([401, { error: "no_session" }]);
    for (const id of ["999", "0", "abc"]) {
      const no = await x.get(`/api/flows/${id}/code?${A}&from=1&to=5`);
      expect([id, no.statusCode, no.json()]).toEqual([id, 404, { error: "flow_not_found" }]);
    }
  });

  it("R138: a failure is a fixed 500 that logs only the route and the code, never the asked path", async () => {
    const x = setup();
    x.withFiles("r1", { "src/a.ts": "one\n" });
    // The session snapshot is not parsed for a piece of code.
    x.db.exec("UPDATE analysis_runs SET session_snapshot_json = 'secret session text'");
    expect((await x.code("r1", `${A}&from=1&to=5`)).statusCode).toBe(200);
    expect(x.routeLogs).toEqual([]);
    x.db.exec("UPDATE analysis_runs SET code_state_json = 'secret code state'");
    const r = await x.code("r1", `${A}&from=1&to=5`);
    expect([r.statusCode, r.json()]).toEqual([500, { error: "internal_error" }]);
    expect(x.routeLogs).toEqual([`api error /api/flows/${x.flowId("r1")}/code SyntaxError`]);
  });
});

describe("bounded hashing", () => {
  it("R126: mapLimited never runs more than the limit at once and keeps the input order", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimited(Array.from({ length: 50 }, (_, i) => i), 8, async (i) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      return i * 2;
    });
    expect(peak).toBe(8);
    expect(out).toEqual(Array.from({ length: 50 }, (_, i) => i * 2));
    expect(await mapLimited([], 8, async (x) => x)).toEqual([]);
  });
});
