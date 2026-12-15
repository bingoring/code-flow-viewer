import { describe, it, expect, afterEach } from "vitest";
import { symlinkSync } from "node:fs";
import type { SessionSummary } from "../../../src/shared/api";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { scratch } from "../../helpers/scratch";
import { SessionBuilder, enc } from "../../helpers/sessionBuilder";
import { dataDirPaths, ensureDataDir } from "../../../src/server/dataDir";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { dedupeSessionSummaries, listSessions, ownerOf, type Owners } from "../../../src/server/sessions/listSessions";
import { candidateProjectDirs } from "../../../src/server/sessions/projects";

const s = scratch();
let t: TestHome;
afterEach(() => { t?.cleanup(); s.cleanup(); });

function setup() {
  t = makeTestHome();
  const d = dataDirPaths(t.home);
  ensureDataDir(d);
  const db = s.db(openDatabase(d.db));
  migrate(db);
  return { db };
}
const list = (db: ReturnType<typeof setup>["db"], owners: Owners, workspaceId = 1) => listSessions({ home: t.home, db, workspaceId, owners });
const ids = (r: { sessions: { id: string }[] }) => r.sessions.map((x) => x.id).sort();

describe("listSessions", () => {
  it("R63: a session belongs when its first cwd is inside the root; a sibling with a longer name does not", async () => {
    const { db } = setup();
    const root = "/w/root";
    const inside = new SessionBuilder({ home: t.home, cwd: `${root}/api` }).user("a");
    inside.write();
    new SessionBuilder({ home: t.home, cwd: `${root}-x` }).user("b").write();
    const later = new SessionBuilder({ home: t.home, cwd: "/elsewhere", projectDir: `${enc(root)}-web` });
    later.user("c").record({ type: "user", cwd: `${root}/web`, message: { role: "user", content: "d" } }); // a later cwd inside the root
    later.write();
    const r = await list(db, [{ path: root, workspaceId: 1 }]);
    expect(ids(r)).toEqual([inside.sessionId]);
  });

  it("R63: with workspaces /x/b and /x/b-c, a session started in /x/b-c that later worked in /x/b is listed only under /x/b-c", async () => {
    const { db } = setup();
    const owners: Owners = [{ path: "/x/b", workspaceId: 1 }, { path: "/x/b-c", workspaceId: 2 }];
    const b = new SessionBuilder({ home: t.home, cwd: "/x/b-c" });
    b.user("one").record({ type: "user", cwd: "/x/b", message: { role: "user", content: "two" } });
    b.write();
    expect(ids(await list(db, owners, 1))).toEqual([]);
    expect(ids(await list(db, owners, 2))).toEqual([b.sessionId]);
  });

  it("R63: ownerOf — nested owner paths pick the longest; equal paths pick the smaller workspace id", () => {
    const owners: Owners = [
      { path: "/a", workspaceId: 3 },
      { path: "/a/b", workspaceId: 2 },
      { path: "/a/b", workspaceId: 1 },
    ];
    expect(ownerOf("/a/b/c", owners)).toBe(1);
    expect(ownerOf("/a/x", owners)).toBe(3);
    expect(ownerOf("/ab", owners)).toBeNull();
  });

  it("R63: symlinked start path — ownerOf(<symlink to root>/api) is null and enc(<symlink>/api) is not a candidate folder (residual risk)", async () => {
    setup();
    const real = s.realDir("cfv-ls-");
    const link = join(s.realDir("cfv-ls-link-"), "link");
    symlinkSync(real, link);
    const owners: Owners = [{ path: real, workspaceId: 1 }];
    expect(ownerOf(`${link}/api`, owners)).toBeNull();
    new SessionBuilder({ home: t.home, cwd: `${link}/api` }).user("x").write();
    expect(await candidateProjectDirs(t.home, [real])).toEqual([]);
  });

  it("R63: a session with no cwd records has no owner and is not listed", async () => {
    const { db } = setup();
    const b = new SessionBuilder({ home: t.home, cwd: "/w/root", projectDir: enc("/w/root") });
    b.record({ type: "user", cwd: undefined, message: { role: "user", content: "x" } });
    b.write();
    expect(ids(await list(db, [{ path: "/w/root", workspaceId: 1 }]))).toEqual([]);
  });

  it("R63: a session in a worktree copy outside the root belongs to the workspace", async () => {
    const { db } = setup();
    const b = new SessionBuilder({ home: t.home, cwd: "/out/api-wt" }).user("x");
    b.write();
    const owners: Owners = [{ path: "/w/root", workspaceId: 1 }, { path: "/out/api-wt", workspaceId: 1 }];
    expect(ids(await list(db, owners))).toEqual([b.sessionId]);
  });

  it("R63: a session started outside the root and its copies is not listed even if it later works inside", async () => {
    const { db } = setup();
    const b = new SessionBuilder({ home: t.home, cwd: "/elsewhere", projectDir: enc("/w/root") });
    b.user("x").record({ type: "user", cwd: "/w/root/api", message: { role: "user", content: "y" } });
    b.write();
    expect(ids(await list(db, [{ path: "/w/root", workspaceId: 1 }]))).toEqual([]);
  });

  it("R63: sorted by endedAt desc then id; a session with no timestamps is left out", async () => {
    const { db } = setup();
    const a = new SessionBuilder({ home: t.home, cwd: "/w/root", start: "2026-01-01T00:00:00.000Z" }).user("a");
    const b = new SessionBuilder({ home: t.home, cwd: "/w/root", start: "2026-02-01T00:00:00.000Z" }).user("b");
    const c = new SessionBuilder({ home: t.home, cwd: "/w/root", start: "2026-01-01T00:00:00.000Z" }).user("c");
    const none = new SessionBuilder({ home: t.home, cwd: "/w/root" });
    none.record({ type: "user", timestamp: undefined, message: { role: "user", content: "n" } });
    for (const x of [a, b, c, none]) x.write();
    const r = await list(db, [{ path: "/w/root", workspaceId: 1 }]);
    const tied = [a.sessionId, c.sessionId].sort();
    expect(r.sessions.map((x) => x.id)).toEqual([b.sessionId, ...tied]);
    expect(r.skippedFiles).toBe(0);
  });

  it("R63: endedAt is ordered by time, not by text (…00.500Z ended after …00Z)", async () => {
    const { db } = setup();
    const at = (timestamp: string, content: string) => ({ type: "user", timestamp, message: { role: "user", content } });
    const whole = new SessionBuilder({ home: t.home, cwd: "/w/root", sessionId: "00000000-0000-4000-8000-000000000001" });
    whole.record(at("2026-03-01T00:00:00Z", "whole second"));
    const half = new SessionBuilder({ home: t.home, cwd: "/w/root", sessionId: "00000000-0000-4000-8000-000000000002" });
    half.record(at("2026-03-01T00:00:00.500Z", "half a second later"));
    for (const x of [whole, half]) x.write();
    const r = await list(db, [{ path: "/w/root", workspaceId: 1 }]);
    expect(r.sessions.map((x) => x.id)).toEqual([half.sessionId, whole.sessionId]);
  });
});

describe("dedupeSessionSummaries (R86)", () => {
  const sum = (id: string, file: string, endedAt: string | null): SessionSummary => ({
    id, file, title: "", firstPrompt: "", startedAt: "2026-01-01T00:00:00Z", endedAt, cwds: ["/w"], branches: [], cliVersions: [],
    instructionCount: 0, hasSubagents: false, sizeBytes: 0, unknownRecords: 0, badLines: 0,
  });

  it("R86: deduplicates same session id across two project dirs by Date.parse(endedAt), mtimeMs, then file path", async () => {
    const mtimes: Record<string, number> = { "/p/b/s.jsonl": 5, "/p/a/s.jsonl": 5, "/p/c/s.jsonl": 9 };
    const mtime = (f: string): number => mtimes[f] ?? 0;
    // by time, not text: ...00.500Z is later than ...00Z; null is last
    expect(await dedupeSessionSummaries([sum("s", "/p/a/s.jsonl", "2026-03-01T00:00:00Z"), sum("s", "/p/b/s.jsonl", "2026-03-01T00:00:00.500Z"), sum("s", "/p/c/s.jsonl", null)], mtime))
      .toEqual([sum("s", "/p/b/s.jsonl", "2026-03-01T00:00:00.500Z")]);
    // same end instant in different notation: the larger mtime wins
    expect((await dedupeSessionSummaries([sum("s", "/p/a/s.jsonl", "2026-03-01T00:00:00Z"), sum("s", "/p/c/s.jsonl", "2026-03-01T00:00:00.000Z")], mtime))[0]!.file).toBe("/p/c/s.jsonl");
    // same end and mtime: the smaller path wins
    expect((await dedupeSessionSummaries([sum("s", "/p/b/s.jsonl", "2026-03-01T00:00:00Z"), sum("s", "/p/a/s.jsonl", "2026-03-01T00:00:00Z")], mtime))[0]!.file).toBe("/p/a/s.jsonl");
    // unparsable endedAt counts as -Infinity; other ids are untouched and keep their order
    const r = await dedupeSessionSummaries([sum("x", "/p/a/x.jsonl", "bad"), sum("s", "/p/a/s.jsonl", "bad"), sum("s", "/p/b/s.jsonl", "2020-01-01T00:00:00Z")], mtime);
    expect(r.map((x) => x.file)).toEqual(["/p/a/x.jsonl", "/p/b/s.jsonl"]);
  });

  it("R86: listSessions lists a session id found in two project dirs once, the one that ended later", async () => {
    const { db } = setup();
    const id = "00000000-0000-4000-8000-0000000000aa";
    const old = new SessionBuilder({ home: t.home, cwd: "/w/root", sessionId: id, start: "2026-01-01T00:00:00.000Z" }).user("old");
    const fresh = new SessionBuilder({ home: t.home, cwd: "/w/root", sessionId: id, start: "2026-02-01T00:00:00.000Z", projectDir: `${enc("/w/root")}-b` }).user("new");
    old.write();
    fresh.write();
    const r = await list(db, [{ path: "/w/root", workspaceId: 1 }]);
    expect(r.sessions.map((x) => [x.id, x.startedAt])).toEqual([[id, "2026-02-01T00:00:00.000Z"]]);
  });
});
