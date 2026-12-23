import { describe, it, expect, afterEach } from "vitest";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { scratch } from "../../helpers/scratch";
import { openDatabase, migrate } from "../../../src/server/store/db";
import { MIGRATIONS } from "../../../src/server/store/migrations";
import { insertWorkspace } from "../../../src/server/store/workspaceStore";
import { insertAnalysisRun, completeAnalysisRun, getAnalysisRun, updateAnalysisPhase } from "../../../src/server/store/analysisStore";
import { saveVerifiedRun, listFlowsByRun, listFlowsBySession, loadFlowGraph, loadFlowFiles } from "../../../src/server/store/mapStore";
import { computeStepVerdicts } from "../../../src/shared/flowVerdicts";
import type { SessionRead } from "../../../src/shared/api";
import type { VerifiedNode, VerifiedRun } from "../../../src/server/verify/types";

const s = scratch();
afterEach(() => s.cleanup());

const SESSION = "11111111-1111-4111-8111-111111111111";
const OTHER_SESSION = "22222222-2222-4222-8222-222222222222";
const snapshot = { summary: { sessionId: "x" }, instructions: [], activities: [], fileEdits: [], info: {} } as unknown as SessionRead;
const complete = (n = 1) => ({ sessionSnapshot: snapshot, output: { flows: [], n }, finishedAt: "2026-12-10T00:00:09Z", durationMs: 1234.7 });
const OK = { confirmed: true } as const;

function setup() {
  const db = s.db(openDatabase(join(s.dir("cfv-map-"), "cfv.db")));
  migrate(db);
  const workspaceId = insertWorkspace(db, { root: "/w", name: "w", registeredAt: "2026-12-10T00:00:00Z" });
  return { db, workspaceId };
}
function addRun(db: DatabaseSync, workspaceId: number, id: string, sessionId = SESSION, warnings: string[] = []) {
  insertAnalysisRun(db, { id, workspaceId, sessionId, sessionFile: "/f.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: "2026-12-10T00:00:01Z" });
  updateAnalysisPhase(db, id, "verifying", { warnings });
}
/** A run row as a database before migration 8 has it: insertAnalysisRun already needs the new columns. */
function addOldRun(db: DatabaseSync, workspaceId: number, id: string) {
  db.prepare(
    `INSERT INTO analysis_runs (id, workspace_id, session_id, session_file, status, warnings_json, analyzer_version, batch_size, concurrency, total_calls, completed_calls, tool_calls, pgids_json, started_at)
VALUES (?, ?, ?, '/f.jsonl', 'verifying', '[]', '1', 20, 2, 0, 0, 0, '[]', '2026-12-10T00:00:01Z')`,
  ).run(id, workspaceId, SESSION);
}
const count = (db: DatabaseSync, t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
const MAP_TABLES = ["map_nodes", "node_observations", "map_links", "link_observations", "flows", "flow_steps", "flow_links", "flow_entries", "debug_paths", "debug_causes", "run_activities", "activity_mappings", "file_states"];
const countAll = (db: DatabaseSync) => Object.fromEntries(MAP_TABLES.map((t) => [t, count(db, t)]));

const node = (key: string, extra: Partial<VerifiedNode> = {}): VerifiedNode => ({
  key,
  repoKey: "shop",
  kind: "function",
  locator: `src/${key}.ts#${key}`,
  name: key,
  path: `src/${key}.ts`,
  lineStart: 1,
  lineEnd: 9,
  inputs: ["a"],
  outputs: ["b"], role: null, notes: [],
  verdict: OK,
  registrationEnd: null,
  ...extra,
});

/** A flow with a group, its child, a debug path with three cause shapes, entries with each basisVerdict and activities with match, guess and null. */
function richRun(): VerifiedRun {
  return {
    nodes: [
      node("route", { kind: "endpoint", registrationEnd: 3 }),
      node("svc"),
      node("child", { verdict: { confirmed: false, reason: "symbol_missing" } }),
      node("boom", { path: "src/boom.ts" }),
    ],
    links: [
      { fromKey: "route", toKey: "svc", kind: "call", evidence: { repoKey: "shop", path: "src/route.ts", line: 2 }, claimedLine: 2, claimed: { repoKey: "shop", path: "src/route.ts", line: 2 }, linkKey: { type: "http", value: "GET /x" }, why: null, verdict: OK },
      { fromKey: "route", toKey: "child", kind: "register", evidence: null, claimedLine: null, claimed: null, linkKey: null, why: null, verdict: { confirmed: false, reason: "no_evidence" } },
      { fromKey: "svc", toKey: "boom", kind: "call", evidence: { repoKey: "shop", path: "src/svc.ts", line: 5 }, claimedLine: 6, claimed: { repoKey: "shop", path: "src/svc.ts", line: 6 }, linkKey: null, why: null, verdict: OK },
    ],
    flows: [
      {
        index: 0,
        title: "흐름 A",
        sessionTaskIndex: 2,
        steps: [
          { ref: "s1", nodeKey: "route", group: null, child: null, isError: false },
          { ref: "g", nodeKey: null, group: { name: "묶음", ownerRef: "s1" }, child: null, isError: false },
          { ref: "c1", nodeKey: "child", group: null, child: { groupRef: "g", order: 0 }, isError: false },
          { ref: "s2", nodeKey: "svc", group: null, child: null, isError: false },
          { ref: "s3", nodeKey: "boom", group: null, child: null, isError: true },
        ],
        links: [
          { fromRef: "s1", toRef: "s2", linkIdx: 0 },
          { fromRef: "s1", toRef: "c1", linkIdx: 1 },
          { fromRef: "s2", toRef: "s3", linkIdx: 2 },
        ],
        entries: [
          { stepRef: "s1", role: "main", basis: "error_request", basisActivitySeq: null, basisVerdict: "accepted", trigger: null },
          { stepRef: "s2", role: "other", basis: "session_activity", basisActivitySeq: 1, basisVerdict: "rejected", trigger: null },
          { stepRef: "c1", role: "other", basis: "none", basisActivitySeq: null, basisVerdict: null, trigger: null },
        ],
        debug: {
          symptom: { source: "web", errorType: "TypeError", message: "boom", stackFiles: [{ repo: "shop", path: "src/boom.ts" }] },
          errorStepRef: "s3",
          causes: [
            { stepRef: "s3", line: { kind: "state", repoKey: "shop", path: "src/state.ts", line: 7 }, name: "상태 원인", activitySeqs: [1], verdict: OK },
            { stepRef: "s2", line: { kind: "edit", fileEditIndex: 0, beforeLine: 4 }, name: "수정 원인", activitySeqs: [], verdict: { confirmed: false, reason: "edit_not_found" } },
            { stepRef: "s1", line: { kind: "unresolved", repoKey: "shop", path: "src/route.ts", beforeLine: 3 }, name: "미해결", activitySeqs: [1, 2], verdict: { confirmed: false, reason: "edit_not_found" } },
          ],
        },
      },
    ],
    activities: [
      { seq: 1, kind: "read", summary: "읽음", targets: [{ repoKey: "shop", path: "src/svc.ts", lineStart: 1, lineEnd: 4, mentioned: true }], mappings: [{ flowIndex: 0, stepRef: "s2", verdict: "match" }] },
      { seq: 2, kind: "edit", summary: "고침", targets: [], mappings: [{ flowIndex: 0, stepRef: "s1", verdict: "guess" }] },
      { seq: 3, kind: "run", summary: "실행", targets: [], mappings: [{ flowIndex: 0, stepRef: null, verdict: null }] },
    ],
    fileStates: [
      { repoKey: "shop", path: "src/route.ts", state: "ok", blobSha1: "a".repeat(40) },
      { repoKey: "shop", path: "src/svc.ts", state: "ok", blobSha1: "b".repeat(40) },
      { repoKey: "shop", path: "src/boom.ts", state: "missing", blobSha1: null },
      { repoKey: "shop", path: "src/state.ts", state: "unreadable", blobSha1: null },
      { repoKey: "shop", path: "src/child.ts", state: "ok", blobSha1: "c".repeat(40) },
      { repoKey: "shop", path: "src/unused.ts", state: "ok", blobSha1: "d".repeat(40) },
    ],
    warnings: ["검증 경고"],
  };
}
const simpleRun = (flows = 1, nodes: VerifiedNode[] = [node("a")]): VerifiedRun => ({
  nodes,
  links: [],
  flows: Array.from({ length: flows }, (_, i) => ({
    index: i,
    title: `흐름 ${i}`,
    sessionTaskIndex: null,
    steps: nodes.map((n, j) => ({ ref: `s${j}`, nodeKey: n.key, group: null, child: null, isError: false })),
    links: [],
    entries: [],
    debug: null,
  })),
  activities: [],
  fileStates: [],
  warnings: [],
});
const save = (db: DatabaseSync, workspaceId: number, runId: string, verified: VerifiedRun, sessionId = SESSION) =>
  saveVerifiedRun(db, { runId, workspaceId, sessionId, verified, complete: complete() });

describe("migration 4", () => {
  it("R122: creates the map tables on an empty database and on a database at migration 3", () => {
    const fresh = setup().db;
    expect(count(fresh, "flows")).toBe(0);
    const old = s.db(openDatabase(join(s.dir("cfv-map-"), "cfv.db")));
    migrate(old, MIGRATIONS.filter((m) => m.version <= 3));
    const ws = insertWorkspace(old, { root: "/w", name: "w", registeredAt: "t" });
    addOldRun(old, ws, "old");
    old.prepare("UPDATE analysis_runs SET status = 'completed', output_json = '{}' WHERE id = 'old'").run(); // the 2-3 way, before the verified column exists
    expect(migrate(old)).toBe(8);
    expect(getAnalysisRun(old, "old")).toMatchObject({ status: "completed", verified: false });
    for (const t of MAP_TABLES) expect(count(old, t)).toBe(0);
  });

  it("R122: deleting the workspace removes its map and flow rows with it", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", richRun());
    expect(count(db, "flows")).toBe(1);
    db.prepare("DELETE FROM workspaces WHERE id = ?").run(workspaceId);
    for (const t of [...MAP_TABLES, "analysis_runs"]) expect(count(db, t)).toBe(0);
  });
});

describe("migration 5", () => {
  it("R172: a link stored before migration 5 reads claimed null, and the rest of the link is unchanged", () => {
    const old = s.db(openDatabase(join(s.dir("cfv-map-"), "cfv.db")));
    migrate(old, MIGRATIONS.filter((m) => m.version <= 4));
    const ws = insertWorkspace(old, { root: "/w", name: "w", registeredAt: "t" });
    addOldRun(old, ws, "old");
    // Rows as version 4 wrote them: saveVerifiedRun already needs the new column.
    old.exec(`INSERT INTO map_nodes VALUES (1, ${ws}, 'a', 'shop', 'function', 'src/a.ts#a', 'a', 'old', 'old'), (2, ${ws}, 'b', 'shop', 'function', 'src/b.ts#b', 'b', 'old', 'old');
INSERT INTO node_observations VALUES (1, 'old', 'shop', 'src/a.ts', 1, 9, NULL, '[]', '[]', 'confirmed', NULL), (2, 'old', 'shop', 'src/b.ts', 1, 9, NULL, '[]', '[]', 'confirmed', NULL);
INSERT INTO map_links VALUES (1, ${ws}, 1, 2, 'call');
INSERT INTO link_observations (link_id, run_id, evidence_json, claimed_line, link_key_json, verdict, reason) VALUES (1, 'old', NULL, 7, NULL, 'unconfirmed', 'string_missing');
INSERT INTO flows VALUES (1, ${ws}, 'old', '${SESSION}', 0, 'f', NULL, 'latest');
INSERT INTO flow_steps (id, flow_id, ref, node_id) VALUES (1, 1, 's1', 1), (2, 1, 's2', 2);
INSERT INTO flow_links VALUES (1, 1, 2, 1)`);
    expect(migrate(old)).toBe(8);
    expect(loadFlowGraph(old, 1)!.links).toEqual([{ fromStepId: 1, toStepId: 2, kind: "call", evidence: null, claimed: null, linkKey: null, why: null, verdict: { confirmed: false, reason: "string_missing" } }]);
    expect(old.prepare("SELECT claimed_line, claimed_json FROM link_observations").all()).toEqual([{ claimed_line: 7, claimed_json: null }]);
  });
});

describe("migration 7", () => {
  it("R272: a flow stored before migration 7 reads without texts and without a trigger, and the rest is unchanged", () => {
    const old = s.db(openDatabase(join(s.dir("cfv-map-"), "cfv.db")));
    migrate(old, MIGRATIONS.filter((m) => m.version <= 6));
    const ws = insertWorkspace(old, { root: "/w", name: "w", registeredAt: "t" });
    addOldRun(old, ws, "old");
    // Rows as version 6 wrote them: saveVerifiedRun already needs the new columns.
    old.exec(`INSERT INTO map_nodes VALUES (1, ${ws}, 'a', 'shop', 'function', 'src/a.ts#a', 'a', 'old', 'old'), (2, ${ws}, 'b', 'shop', 'function', 'src/b.ts#b', 'b', 'old', 'old');
INSERT INTO node_observations VALUES (1, 'old', 'shop', 'src/a.ts', 1, 9, NULL, '["x"]', '[]', 'confirmed', NULL), (2, 'old', 'shop', 'src/b.ts', 1, 9, NULL, '[]', '[]', 'confirmed', NULL);
INSERT INTO map_links VALUES (1, ${ws}, 1, 2, 'call');
INSERT INTO link_observations (link_id, run_id, evidence_json, claimed_line, claimed_json, link_key_json, verdict, reason) VALUES (1, 'old', NULL, 7, NULL, NULL, 'confirmed', NULL);
INSERT INTO flows VALUES (1, ${ws}, 'old', '${SESSION}', 0, 'f', NULL, 'latest');
INSERT INTO flow_steps (id, flow_id, ref, node_id) VALUES (1, 1, 's1', 1), (2, 1, 's2', 2);
INSERT INTO flow_links VALUES (1, 1, 2, 1);
INSERT INTO flow_entries (flow_id, step_id, role, basis, basis_activity_seq, basis_verdict) VALUES (1, 1, 'other', 'none', NULL, NULL)`);
    expect(migrate(old)).toBe(8);
    const g = loadFlowGraph(old, 1)!;
    expect(g.steps.map((st) => [st.node!.role, st.node!.notes, st.node!.inputs])).toEqual([[null, [], ["x"]], [null, [], []]]);
    expect(g.links[0]).toMatchObject({ why: null, verdict: { confirmed: true } });
    expect(g.entries).toEqual([{ stepId: 1, role: "other", basis: "none", basisActivitySeq: null, basisVerdict: null, trigger: null }]);
    expect(loadFlowFiles(old, 1)!.files).toEqual([]);
  });
});

describe("the analyzer's own words (2-9)", () => {
  const trigger = { kind: "schedule", name: "매일 새벽 예약 실행", line: { repoKey: "shop", path: "src/unused.ts", line: 3 } } as const;
  const told = (): VerifiedRun => {
    const run = richRun();
    Object.assign(run.nodes[0]!, { role: "주문을 받아 결제를 시작한다", notes: [{ line: 2, text: "날짜가 없으면 어제 것을 정산한다" }] });
    run.links[0]!.why = "결제를 요청하려고";
    run.flows[0]!.entries[0]!.trigger = trigger;
    return run;
  };

  it("R272: roles, notes, reasons and triggers are read back as they were saved, null and [] where there are none", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", told());
    const g = loadFlowGraph(db, listFlowsByRun(db, "r1")[0]!.id)!;
    expect(g.steps.map((st) => st.node && [st.node.role, st.node.notes])).toEqual([
      ["주문을 받아 결제를 시작한다", [{ line: 2, text: "날짜가 없으면 어제 것을 정산한다" }]], null, [null, []], [null, []], [null, []],
    ]);
    expect(g.links.map((l) => l.why)).toEqual(["결제를 요청하려고", null, null]);
    expect(g.entries.map((e) => e.trigger)).toEqual([trigger, null, null]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM node_observations WHERE notes_json IS NOT NULL").get()).toEqual({ n: 1 });
  });

  it("R276: they change nothing in the verdicts and the counts of the flow", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "plain");
    save(db, workspaceId, "plain", richRun());
    addRun(db, workspaceId, "told", OTHER_SESSION);
    save(db, workspaceId, "told", told(), OTHER_SESSION);
    const [a, b] = ["plain", "told"].map((id) => listFlowsByRun(db, id)[0]!);
    expect([b!.stepCount, b!.confirmedSteps, b!.countedSteps]).toEqual([a!.stepCount, a!.confirmedSteps, a!.countedSteps]);
  });

  it("R275: the file of a trigger's line is a file of the flow; a trigger without a line adds none", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    const run = told();
    run.flows[0]!.entries[1]!.trigger = { kind: "unknown", name: "모름", line: null };
    save(db, workspaceId, "r1", run);
    expect(loadFlowFiles(db, listFlowsByRun(db, "r1")[0]!.id)!.files.map((f) => f.path)).toEqual(["src/boom.ts", "src/child.ts", "src/route.ts", "src/state.ts", "src/svc.ts", "src/unused.ts"]);
  });
});

describe("foreign key indexes", () => {
  it("R122: every foreign key column of the map and flow tables leads some index or primary key", () => {
    const { db } = setup();
    const missing: string[] = [];
    for (const t of MAP_TABLES) {
      const leads = new Set<string>();
      const pk = (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string; pk: number }[]).filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk);
      if (pk[0]) leads.add(pk[0].name);
      for (const ix of db.prepare(`PRAGMA index_list(${t})`).all() as { name: string }[]) {
        const first = (db.prepare(`PRAGMA index_info(${ix.name})`).all() as { seqno: number; name: string }[]).find((c) => c.seqno === 0);
        if (first) leads.add(first.name);
      }
      for (const fk of db.prepare(`PRAGMA foreign_key_list(${t})`).all() as { from: string }[]) if (!leads.has(fk.from)) missing.push(`${t}.${fk.from}`);
    }
    expect(missing).toEqual([]);
  });
});

describe("saveVerifiedRun", () => {
  it("R122: completes the run, marks it verified and appends the warnings after the existing ones", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1", SESSION, ["기존 경고"]);
    save(db, workspaceId, "r1", richRun());
    const run = getAnalysisRun(db, "r1")!;
    expect(run).toMatchObject({ status: "completed", verified: true, warnings: ["기존 경고", "검증 경고"], output: { flows: [], n: 1 }, durationMs: 1234, finishedAt: "2026-12-10T00:00:09Z" });
    expect(run.sessionSnapshot).toEqual(snapshot);
  });

  it("R122: an exception while saving leaves the map, flows and analysis_runs exactly as they were", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1", SESSION, ["기존 경고"]);
    const before = countAll(db);
    const runBefore = getAnalysisRun(db, "r1");
    const broken = richRun();
    broken.flows[0]!.links[2]!.linkIdx = 99; // fails late, after nodes, links and steps were written
    expect(() => save(db, workspaceId, "r1", broken)).toThrow();
    expect(countAll(db)).toEqual(before);
    expect(getAnalysisRun(db, "r1")).toEqual(runBefore);
    expect(getAnalysisRun(db, "r1")!.status).toBe("verifying");
    // the connection is usable and not left inside a transaction
    save(db, workspaceId, "r1", richRun());
    expect(getAnalysisRun(db, "r1")!.verified).toBe(true);
  });

  it("R122: a failed save does not supersede the session's earlier latest flows", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", simpleRun());
    addRun(db, workspaceId, "r2");
    const broken = richRun();
    broken.flows[0]!.steps[0]!.nodeKey = "nope";
    expect(() => save(db, workspaceId, "r2", broken)).toThrow();
    expect(listFlowsByRun(db, "r1")[0]!.status).toBe("latest");
  });

  it("R122: when the run row is gone (workspace deleted mid-run) it throws and leaves nothing behind", () => {
    const { db, workspaceId } = setup();
    expect(() => save(db, workspaceId, "ghost", richRun())).toThrow();
    expect(() => save(db, workspaceId, "ghost", simpleRun(0, []))).toThrow(); // nothing to write, so no foreign key would object
    for (const t of [...MAP_TABLES, "analysis_runs"]) expect(count(db, t)).toBe(0);
    const ws2 = insertWorkspace(db, { root: "/w2", name: "w2", registeredAt: "t" });
    addRun(db, ws2, "r2");
    db.prepare("DELETE FROM workspaces WHERE id = ?").run(ws2);
    expect(() => save(db, ws2, "r2", simpleRun())).toThrow();
    for (const t of MAP_TABLES) expect(count(db, t)).toBe(0);
  });

  it("R122: the same node key at different positions in one run is one observation, from the first", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", simpleRun(1, [node("a", { lineStart: 3, lineEnd: 5 }), node("a", { lineStart: 40, lineEnd: 50 })]));
    expect(count(db, "map_nodes")).toBe(1);
    expect(db.prepare("SELECT line_start, line_end FROM node_observations").all()).toEqual([{ line_start: 3, line_end: 5 }]);
  });

  it("R122: the same (from, to, kind) link twice in one run is one map link and one observation", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    const run = simpleRun(1, [node("a"), node("b")]);
    const l = { fromKey: "a", toKey: "b", kind: "call" as const, evidence: null, claimedLine: null, claimed: null, linkKey: null, why: null, verdict: OK };
    run.links = [l, { ...l, claimedLine: 9 }];
    save(db, workspaceId, "r1", run);
    expect(count(db, "map_links")).toBe(1);
    expect(count(db, "link_observations")).toBe(1);
  });

  it("R123: two runs with the same node key give one node, two observations and the later name", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", simpleRun(1, [node("a", { name: "old name" })]));
    addRun(db, workspaceId, "r2");
    save(db, workspaceId, "r2", simpleRun(1, [node("a", { name: "new name", lineStart: 20, lineEnd: 30 })]));
    expect(count(db, "map_nodes")).toBe(1);
    expect(count(db, "node_observations")).toBe(2);
    expect(db.prepare("SELECT name, first_run_id, last_run_id FROM map_nodes").get()).toEqual({ name: "new name", first_run_id: "r1", last_run_id: "r2" });
  });

  it("R123: the same link across two runs is one map link with two observations", () => {
    const { db, workspaceId } = setup();
    const run = () => {
      const r = simpleRun(1, [node("a"), node("b")]);
      r.links = [{ fromKey: "a", toKey: "b", kind: "call", evidence: null, claimedLine: null, claimed: null, linkKey: null, why: null, verdict: OK }];
      return r;
    };
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", run());
    addRun(db, workspaceId, "r2");
    save(db, workspaceId, "r2", run());
    expect(count(db, "map_links")).toBe(1);
    expect(count(db, "link_observations")).toBe(2);
  });

  it("R123: a later run of the same session supersedes the first run's flows; other sessions and other workspaces stay latest", () => {
    const { db, workspaceId } = setup();
    const ws2 = insertWorkspace(db, { root: "/w2", name: "w2", registeredAt: "t" });
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", simpleRun(2));
    addRun(db, workspaceId, "other", OTHER_SESSION);
    save(db, workspaceId, "other", simpleRun(), OTHER_SESSION);
    addRun(db, ws2, "w2run");
    save(db, ws2, "w2run", simpleRun(), SESSION);
    addRun(db, workspaceId, "r2");
    save(db, workspaceId, "r2", simpleRun());
    expect(listFlowsByRun(db, "r1").map((f) => f.status)).toEqual(["superseded", "superseded"]);
    expect(listFlowsByRun(db, "r2").map((f) => f.status)).toEqual(["latest"]);
    expect(listFlowsByRun(db, "other").map((f) => f.status)).toEqual(["latest"]);
    expect(listFlowsByRun(db, "w2run").map((f) => f.status)).toEqual(["latest"]);
    expect(listFlowsBySession(db, workspaceId, SESSION).map((f) => `${f.runId}:${f.status}`)).toEqual(["r2:latest", "r1:superseded", "r1:superseded"]);
  });

  it("R123: a run that produced no flows still supersedes the session's earlier latest flows", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", simpleRun());
    addRun(db, workspaceId, "r2");
    save(db, workspaceId, "r2", simpleRun(0));
    expect(listFlowsByRun(db, "r1")[0]!.status).toBe("superseded");
    expect(getAnalysisRun(db, "r2")!.verified).toBe(true);
  });
});

describe("R124 verified flag", () => {
  it("R124: a run completed the 2-3 way reads verified false", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    completeAnalysisRun(db, "r1", complete());
    expect(getAnalysisRun(db, "r1")).toMatchObject({ status: "completed", verified: false });
    expect(listFlowsByRun(db, "r1")).toEqual([]);
  });
});

describe("loadFlowGraph", () => {
  it("R125: round-trips a flow with a group, children, a debug path with all cause shapes, every basisVerdict and every activity verdict", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", richRun());
    const [item] = listFlowsByRun(db, "r1");
    const g = loadFlowGraph(db, item!.id)!;
    expect(g).toMatchObject({ id: item!.id, runId: "r1", sessionId: SESSION, title: "흐름 A", sessionTaskIndex: 2, status: "latest", codeBasis: null });
    const id = (ref: string) => g.steps.find((st) => st.ref === ref)!.id;
    expect(g.steps.map((st) => st.ref)).toEqual(["s1", "g", "c1", "s2", "s3"]);
    // group and child
    const grp = g.steps.find((st) => st.ref === "g")!;
    expect(grp).toMatchObject({ node: null, group: { name: "묶음", ownerStepId: id("s1") }, child: null });
    expect(g.steps.find((st) => st.ref === "c1")!.child).toEqual({ groupStepId: id("g"), order: 0 });
    expect(g.steps.find((st) => st.ref === "s1")!.group).toBeNull();
    // node with observation values and verdicts
    expect(g.steps.find((st) => st.ref === "s1")!.node).toEqual({ key: "route", repoKey: "shop", kind: "endpoint", locator: "src/route.ts#route", name: "route", path: "src/route.ts", lineStart: 1, lineEnd: 9, registrationEnd: 3, inputs: ["a"], outputs: ["b"], role: null, notes: [], verdict: OK });
    expect(g.steps.find((st) => st.ref === "c1")!.node!.verdict).toEqual({ confirmed: false, reason: "symbol_missing" });
    expect(g.steps.find((st) => st.ref === "s3")!.isError).toBe(true);
    // sessionSeen: only match
    expect(g.steps.map((st) => [st.ref, st.sessionSeen])).toEqual([["s1", false], ["g", false], ["c1", false], ["s2", true], ["s3", false]]);
    // links in order
    expect(g.links).toEqual([
      { fromStepId: id("s1"), toStepId: id("s2"), kind: "call", evidence: { repoKey: "shop", path: "src/route.ts", line: 2 }, claimed: { repoKey: "shop", path: "src/route.ts", line: 2 }, linkKey: { type: "http", value: "GET /x" }, why: null, verdict: OK },
      { fromStepId: id("s1"), toStepId: id("c1"), kind: "register", evidence: null, claimed: null, linkKey: null, why: null, verdict: { confirmed: false, reason: "no_evidence" } },
      { fromStepId: id("s2"), toStepId: id("s3"), kind: "call", evidence: { repoKey: "shop", path: "src/svc.ts", line: 5 }, claimed: { repoKey: "shop", path: "src/svc.ts", line: 6 }, linkKey: null, why: null, verdict: OK },
    ]);
    // entries
    expect(g.entries).toEqual([
      { stepId: id("s1"), role: "main", basis: "error_request", basisActivitySeq: null, basisVerdict: "accepted", trigger: null },
      { stepId: id("s2"), role: "other", basis: "session_activity", basisActivitySeq: 1, basisVerdict: "rejected", trigger: null },
      { stepId: id("c1"), role: "other", basis: "none", basisActivitySeq: null, basisVerdict: null, trigger: null },
    ]);
    // debug with three cause shapes
    expect(g.debug).toEqual({
      symptom: { source: "web", errorType: "TypeError", message: "boom", stackFiles: [{ repo: "shop", path: "src/boom.ts" }] },
      errorStepId: id("s3"),
      causes: [
        { stepId: id("s3"), line: { kind: "state", repoKey: "shop", path: "src/state.ts", line: 7 }, name: "상태 원인", activitySeqs: [1], verdict: OK },
        { stepId: id("s2"), line: { kind: "edit", fileEditIndex: 0, beforeLine: 4 }, name: "수정 원인", activitySeqs: [], verdict: { confirmed: false, reason: "edit_not_found" } },
        { stepId: id("s1"), line: { kind: "unresolved", repoKey: "shop", path: "src/route.ts", beforeLine: 3 }, name: "미해결", activitySeqs: [1, 2], verdict: { confirmed: false, reason: "edit_not_found" } },
      ],
    });
    // activities: match, guess, null
    expect(g.activities).toEqual([
      { seq: 1, kind: "read", summary: "읽음", stepId: id("s2"), verdict: "match" },
      { seq: 2, kind: "edit", summary: "고침", stepId: id("s1"), verdict: "guess" },
      { seq: 3, kind: "run", summary: "실행", stepId: null, verdict: null },
    ]);
  });

  it("R172: the claimed place of an unconfirmed link is read back, from the flow's own run", () => {
    const { db, workspaceId } = setup();
    const mk = (path: string, line: number) => {
      const r = simpleRun(1, [node("a"), node("b")]);
      r.links = [{ fromKey: "a", toKey: "b", kind: "call", evidence: null, claimedLine: line, claimed: { repoKey: "shop", path, line }, linkKey: null, why: null, verdict: { confirmed: false, reason: "evidence_outside_from" } }];
      r.flows[0]!.links = [{ fromRef: "s0", toRef: "s1", linkIdx: 0 }];
      return r;
    };
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", mk("src/other.ts", 40));
    addRun(db, workspaceId, "r2");
    save(db, workspaceId, "r2", mk("src/a.ts", 3));
    const claimedOf = (runId: string) => loadFlowGraph(db, listFlowsByRun(db, runId)[0]!.id)!.links.map((l) => [l.evidence, l.claimed]);
    expect(claimedOf("r1")).toEqual([[null, { repoKey: "shop", path: "src/other.ts", line: 40 }]]);
    expect(claimedOf("r2")).toEqual([[null, { repoKey: "shop", path: "src/a.ts", line: 3 }]]);
  });

  it("R125: a flow without a debug path reads debug null; an unknown id reads null", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", simpleRun());
    const [item] = listFlowsByRun(db, "r1");
    expect(loadFlowGraph(db, item!.id)!.debug).toBeNull();
    expect(loadFlowGraph(db, 9999)).toBeNull();
    expect(loadFlowFiles(db, 9999)).toBeNull();
  });

  it("R125: reads the flow's own run's observations, not the latest run's", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    const first = simpleRun(1, [node("a", { name: "old", lineStart: 3, lineEnd: 5 })]);
    first.links = [];
    save(db, workspaceId, "r1", first);
    addRun(db, workspaceId, "r2");
    save(db, workspaceId, "r2", simpleRun(1, [node("a", { name: "new", lineStart: 40, lineEnd: 50, verdict: { confirmed: false, reason: "line_out_of_range" } })]));
    const [old] = listFlowsByRun(db, "r1");
    const n = loadFlowGraph(db, old!.id)!.steps[0]!.node!;
    expect(n).toMatchObject({ lineStart: 3, lineEnd: 5, verdict: OK });
    const [fresh] = listFlowsByRun(db, "r2");
    expect(loadFlowGraph(db, fresh!.id)!.steps[0]!.node).toMatchObject({ lineStart: 40, lineEnd: 50, verdict: { confirmed: false, reason: "line_out_of_range" } });
  });

  it("R125: link verdicts and evidence also come from the flow's own run", () => {
    const { db, workspaceId } = setup();
    const mk = (verdict: VerifiedRun["links"][number]["verdict"], line: number) => {
      const r = simpleRun(1, [node("a"), node("b")]);
      r.links = [{ fromKey: "a", toKey: "b", kind: "call", evidence: { repoKey: "shop", path: "src/a.ts", line }, claimedLine: line, claimed: { repoKey: "shop", path: "src/a.ts", line }, linkKey: null, why: null, verdict }];
      r.flows[0]!.links = [{ fromRef: "s0", toRef: "s1", linkIdx: 0 }];
      return r;
    };
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", mk(OK, 2));
    addRun(db, workspaceId, "r2");
    save(db, workspaceId, "r2", mk({ confirmed: false, reason: "string_missing" }, 8));
    const [old] = listFlowsByRun(db, "r1");
    expect(loadFlowGraph(db, old!.id)!.links[0]).toMatchObject({ verdict: OK, evidence: { line: 2 } });
  });

  it("R125: reads a flow with a constant number of queries, whatever the step count", () => {
    const { db, workspaceId } = setup();
    const countQueries = (n: number) => {
      const nodes = Array.from({ length: n }, (_, i) => node(`n${n}_${i}`));
      const run = simpleRun(1, nodes);
      run.links = nodes.slice(1).map((nd, i) => ({ fromKey: nodes[i]!.key, toKey: nd.key, kind: "call" as const, evidence: null, claimedLine: null, claimed: null, linkKey: null, why: null, verdict: OK }));
      run.flows[0]!.links = run.links.map((_, i) => ({ fromRef: `s${i}`, toRef: `s${i + 1}`, linkIdx: i }));
      const rid = `c${n}`;
      addRun(db, workspaceId, rid, `${rid}-session`);
      save(db, workspaceId, rid, run, `${rid}-session`);
      const flowId = listFlowsByRun(db, rid)[0]!.id;
      const orig = db.prepare.bind(db);
      let q = 0;
      (db as unknown as { prepare: unknown }).prepare = (sql: string) => {
        q++;
        return orig(sql);
      };
      try {
        loadFlowGraph(db, flowId);
      } finally {
        (db as unknown as { prepare: unknown }).prepare = orig;
      }
      return q;
    };
    expect(countQueries(3)).toBe(countQueries(30));
  });
});

describe("sharing", () => {
  it("R123: nodes and links shared by steps and by flows of one run are stored once and every flow loads back whole", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    const run = simpleRun(0, [node("a"), node("b")]);
    run.links = [{ fromKey: "a", toKey: "b", kind: "call", evidence: null, claimedLine: null, claimed: null, linkKey: null, why: null, verdict: OK }];
    const step = (ref: string, nodeKey: string) => ({ ref, nodeKey, group: null, child: null, isError: false });
    run.flows = [
      {
        index: 0,
        title: "f0",
        sessionTaskIndex: null,
        steps: [step("p1", "a"), step("p2", "b"), step("q1", "a"), step("q2", "b")],
        links: [
          { fromRef: "p1", toRef: "p2", linkIdx: 0 },
          { fromRef: "q1", toRef: "q2", linkIdx: 0 },
        ],
        entries: [],
        debug: null,
      },
      { index: 1, title: "f1", sessionTaskIndex: null, steps: [step("x1", "a"), step("x2", "b")], links: [{ fromRef: "x1", toRef: "x2", linkIdx: 0 }], entries: [], debug: null },
    ];
    save(db, workspaceId, "r1", run);
    expect([count(db, "map_nodes"), count(db, "node_observations"), count(db, "map_links"), count(db, "link_observations")]).toEqual([2, 2, 1, 1]);
    const [f0, f1] = listFlowsByRun(db, "r1").map((i) => loadFlowGraph(db, i.id)!);
    expect(f0!.steps.map((st) => [st.ref, st.node!.key])).toEqual([["p1", "a"], ["p2", "b"], ["q1", "a"], ["q2", "b"]]);
    expect(f0!.links).toHaveLength(2);
    expect(f1!.steps.map((st) => st.ref)).toEqual(["x1", "x2"]);
    expect(f1!.links).toHaveLength(1);
    expect(f1!.links[0]).toMatchObject({ kind: "call", verdict: OK });
  });
});

describe("loadFlowGraph missing observations", () => {
  it("R125: a node step or link without an observation for the flow's run throws", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    const run = simpleRun(1, [node("a"), node("b")]);
    run.links = [{ fromKey: "a", toKey: "b", kind: "call", evidence: null, claimedLine: null, claimed: null, linkKey: null, why: null, verdict: OK }];
    run.flows[0]!.links = [{ fromRef: "s0", toRef: "s1", linkIdx: 0 }];
    save(db, workspaceId, "r1", run);
    const id = listFlowsByRun(db, "r1")[0]!.id;
    db.exec("DELETE FROM link_observations");
    expect(() => loadFlowGraph(db, id)).toThrow(/link observation/);
    db.exec("DELETE FROM node_observations");
    expect(() => loadFlowGraph(db, id)).toThrow(/node observation/);
  });
});

describe("listFlows", () => {
  it("R127: listFlowsByRun reports stepCount, confirmedSteps and countedSteps from computeStepVerdicts, in the analyzer's flow order", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", richRun());
    const [item] = listFlowsByRun(db, "r1");
    const v = computeStepVerdicts(loadFlowGraph(db, item!.id)!);
    expect(item).toMatchObject({ runId: "r1", sessionId: SESSION, title: "흐름 A", sessionTaskIndex: 2, status: "latest", stepCount: 5, confirmedSteps: v.confirmedSteps, countedSteps: v.countedSteps });
    expect(v.countedSteps).toBeGreaterThan(0);
    const { db: db2, workspaceId: w2 } = setup();
    addRun(db2, w2, "r");
    save(db2, w2, "r", simpleRun(3));
    expect(listFlowsByRun(db2, "r").map((f) => f.title)).toEqual(["흐름 0", "흐름 1", "흐름 2"]);
    expect(listFlowsByRun(db2, "unknown")).toEqual([]);
  });
});

describe("loadFlowFiles", () => {
  it("R126: returns the file states of node files, link evidence files and state cause files, without duplicates, and nothing else", () => {
    const { db, workspaceId } = setup();
    addRun(db, workspaceId, "r1");
    save(db, workspaceId, "r1", richRun());
    const r = loadFlowFiles(db, listFlowsByRun(db, "r1")[0]!.id)!;
    expect(r.runId).toBe("r1");
    const paths = r.files.map((f) => f.path).sort();
    // route/svc/child/boom node files, evidence route.ts and svc.ts (duplicates), state cause state.ts; not unused.ts
    expect(paths).toEqual(["src/boom.ts", "src/child.ts", "src/route.ts", "src/state.ts", "src/svc.ts"]);
    expect(r.files.find((f) => f.path === "src/boom.ts")).toEqual({ repoKey: "shop", path: "src/boom.ts", state: "missing", blobSha1: null });
    expect(r.files.find((f) => f.path === "src/route.ts")).toEqual({ repoKey: "shop", path: "src/route.ts", state: "ok", blobSha1: "a".repeat(40) });
  });
});
