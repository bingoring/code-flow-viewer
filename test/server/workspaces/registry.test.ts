import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { scratch } from "../../helpers/scratch";
import { makeGitRepo, materializeShop } from "../../helpers/exampleRepos";
import { dataDirPaths, ensureDataDir, type DataDir } from "../../../src/server/dataDir";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { insertWorkspace, upsertOutsideCopies } from "../../../src/server/store/workspaceStore";
import { WorkspaceRegistry } from "../../../src/server/workspaces/registry";
import type { ScanOutcome } from "../../../src/server/repos/scan";

const s = scratch();
let t: TestHome;
let d: DataDir;
let db: DatabaseSync;
afterEach(() => { t?.cleanup(); s.cleanup(); });

function setup(extra: Partial<ConstructorParameters<typeof WorkspaceRegistry>[0]> = {}, database?: (db: DatabaseSync) => DatabaseSync) {
  t = makeTestHome();
  d = dataDirPaths(t.home);
  ensureDataDir(d);
  db = s.db(openDatabase(d.db));
  migrate(db);
  const reg = new WorkspaceRegistry({ db: database ? database(db) : db, dataDir: d, env: t.env, ...extra });
  return { reg, base: s.realDir("cfv-reg-") };
}
const git = (cwd: string, ...a: string[]): string =>
  execFileSync("git", a, { cwd, env: { ...t.env, GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8" });
const okOf = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  expect(r.ok).toBe(true);
  return r as Extract<T, { ok: true }>;
};
const dir = (base: string, name: string): string => { const p = join(base, name); mkdirSync(p, { recursive: true }); return p; };

describe("WorkspaceRegistry.register", () => {
  it("R44: invalid inputs map to error codes", async () => {
    const { reg, base } = setup();
    const file = join(base, "f.txt");
    writeFileSync(file, "x");
    expect(await reg.register("rel/path")).toMatchObject({ ok: false, status: 400, error: "invalid_path" });
    expect(await reg.register("/")).toMatchObject({ ok: false, status: 400, error: "invalid_path" });
    expect(await reg.register(join(base, "missing"))).toMatchObject({ ok: false, status: 404, error: "path_not_found" });
    expect(await reg.register(file)).toMatchObject({ ok: false, status: 400, error: "not_a_directory" });
  });

  it("R45: overlap through a symlink, inside, containing and equal roots are 409 with conflictId", async () => {
    const { reg, base } = setup();
    const root = dir(base, "ws");
    const first = okOf(await reg.register(root));
    const id = first.workspace.id;
    const link = join(base, "link");
    symlinkSync(root, link);
    for (const p of [link, dir(root, "sub"), base, root]) {
      expect(await reg.register(p)).toEqual({ ok: false, status: 409, error: "workspace_overlap", conflictId: id });
    }
    expect(reg.list()).toHaveLength(1);
  });

  it("R45: case-only overlap — registering a lower-case spelling of a registered CaseDir is 409", async () => {
    const { reg, base } = setup();
    const upper = dir(base, "CaseDir");
    const lower = join(base, "casedir");
    if (!existsSync(lower)) return; // case-sensitive file system: the two spellings are different folders
    okOf(await reg.register(upper));
    expect(await reg.register(lower)).toMatchObject({ ok: false, status: 409, error: "workspace_overlap" });
  });

  it("R45: two overlapping registrations started together give one ok and one 409", async () => {
    const { reg, base } = setup();
    const a = dir(base, "a");
    const results = await Promise.all([reg.register(a), reg.register(dir(a, "sub"))]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.status === 409)).toHaveLength(1);
    expect(reg.list()).toHaveLength(1);
  });

  it("R44: a folder whose name has a newline is invalid_path and the workspaces file is unchanged", async () => {
    const { reg, base } = setup();
    const bad = dir(base, "a\nb");
    expect(await reg.register(bad)).toMatchObject({ ok: false, status: 400, error: "invalid_path" });
    expect(readFileSync(d.workspaces, "utf8")).toBe("");
  });

  it("R46: the name is the last segment cut to 40 code points", async () => {
    const { reg, base } = setup();
    const r = okOf(await reg.register(dir(base, "가".repeat(45))));
    expect(r.workspace.name).toBe("가".repeat(40));
  });

  it("R47: the workspaces file lists sorted roots one per line with mode 0600", async () => {
    const { reg, base } = setup();
    const a = dir(base, "a");
    const b = dir(base, "b");
    okOf(await reg.register(b));
    okOf(await reg.register(a));
    expect(readFileSync(d.workspaces, "utf8")).toBe(`${a}\n${b}\n`);
    expect(statSync(d.workspaces).mode & 0o777).toBe(0o600);
  });

  it("R47: a failed file write rolls the row back with workspaces_file_write_failed and leaves no .tmp file", async () => {
    const { reg, base } = setup();
    rmSync(d.workspaces);
    mkdirSync(d.workspaces);
    expect(await reg.register(dir(base, "w"))).toMatchObject({ ok: false, status: 500, error: "workspaces_file_write_failed" });
    expect(reg.list()).toEqual([]);
    expect(readdirSync(d.root).filter((n) => n.endsWith(".tmp"))).toEqual([]);
  });

  it("R47: when COMMIT fails the registration is rolled back before the file is rewritten from the table", async () => {
    let failed = false;
    const wrap = (real: DatabaseSync): DatabaseSync =>
      new Proxy(real, {
        get(target, prop) {
          if (prop === "exec") {
            return (sql: string) => {
              if (sql === "COMMIT" && !failed) {
                failed = true;
                throw new Error("commit failed");
              }
              return target.exec(sql);
            };
          }
          const v = Reflect.get(target, prop);
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
    const { reg, base } = setup({}, wrap);
    expect(await reg.register(dir(base, "w"))).toMatchObject({ ok: false, status: 500, error: "internal_error" });
    expect(reg.list()).toEqual([]);
    expect(readFileSync(d.workspaces, "utf8")).toBe("");
  });

  it("R50: a token in the remote never reaches the database", async () => {
    const { reg, base } = setup();
    const root = dir(base, "ws");
    makeGitRepo(join(root, "example-api"), { "a.txt": "a" }, { env: t.env, origin: "https://user:s3cret@github.com/acme/example-api.git" });
    const r = okOf(await reg.register(root));
    expect(r.scan.repos.map((x) => x.key)).toEqual(["github.com/acme/example-api"]);
    const dump = JSON.stringify([db.prepare("SELECT * FROM repos").all(), db.prepare("SELECT * FROM repo_copies").all()]);
    expect(dump).toContain("github.com/acme/example-api");
    expect(dump).not.toContain("s3cret");
  });
});

describe("WorkspaceRegistry.scan", () => {
  it("R56: concurrent scans of one workspace share one run", async () => {
    let calls = 0;
    let release!: (r: ScanOutcome) => void;
    const gate = new Promise<ScanOutcome>((resolve) => (release = resolve));
    const { reg, base } = setup({ scan: () => { calls++; return gate; } });
    const id = insertWorkspace(db, { root: dir(base, "w"), name: "w", registeredAt: "t" });
    const p1 = reg.scan(id);
    const p2 = reg.scan(id);
    release({ result: { repos: [], skipped: [], truncated: false }, timedOut: false });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(calls).toBe(1);
    expect(r1).toBe(r2);
    expect(await reg.scan(999)).toBeNull();
  });

  it("R55: an owner default survives a rescan", async () => {
    const { reg, base } = setup();
    const root = dir(base, "ws");
    const shop = materializeShop(root, t.env);
    const out = s.realDir("cfv-reg-out-");
    git(shop.api, "worktree", "add", join(out, "api-wt"), "-b", "feature");
    const id = okOf(await reg.register(root)).workspace.id;
    const wt = join(out, "api-wt");
    db.prepare("UPDATE repos SET default_copy_path = ?, default_copy_by = 'owner' WHERE default_copy_path = ?").run(wt, shop.api);
    const again = (await reg.scan(id))!;
    const api = again.repos.find((x) => x.copies.some((c) => c.path === wt))!;
    expect([api.defaultCopyPath, api.defaultCopyBy]).toEqual([wt, "owner"]);
    expect(reg.repos(id)!.find((x) => x.copies.some((c) => c.path === wt))).toMatchObject({ defaultCopyPath: wt, defaultCopyBy: "owner" });
  });
});

describe("WorkspaceRegistry owners and outside copies", () => {
  it("R63: owners lists each root and each outside copy; a copy inside another registered root is not an outside copy", async () => {
    const { reg, base } = setup();
    const root1 = dir(base, "ws1");
    const root2 = dir(base, "ws2");
    const shop = materializeShop(root1, t.env);
    const out = s.realDir("cfv-reg-out-");
    git(shop.api, "worktree", "add", join(out, "wt-out"), "-b", "f1");
    git(shop.api, "worktree", "add", join(root2, "wt-in"), "-b", "f2");
    const id1 = okOf(await reg.register(root1)).workspace.id;
    const wtOut = join(out, "wt-out");
    const wtIn = join(root2, "wt-in");
    // Before ws2 exists, both worktrees are outside copies of ws1.
    expect(reg.owners()).toEqual(expect.arrayContaining([{ path: wtOut, workspaceId: id1 }, { path: wtIn, workspaceId: id1 }]));
    const id2 = okOf(await reg.register(root2)).workspace.id;
    const owners = reg.owners();
    expect(owners).toContainEqual({ path: root1, workspaceId: id1 });
    expect(owners).toContainEqual({ path: root2, workspaceId: id2 });
    expect(owners).toContainEqual({ path: wtOut, workspaceId: id1 });
    expect(owners.filter((o) => o.path === wtIn)).toEqual([]);
  });

  it("R63: a shared outside copy goes to the smallest workspace id", () => {
    const { reg, base } = setup();
    const id1 = insertWorkspace(db, { root: dir(base, "w1"), name: "w1", registeredAt: "t" });
    const id2 = insertWorkspace(db, { root: dir(base, "w2"), name: "w2", registeredAt: "t" });
    upsertOutsideCopies(db, id2, ["/o/shared"], "t");
    upsertOutsideCopies(db, id1, ["/o/shared"], "t");
    expect(reg.owners().filter((o) => o.path === "/o/shared")).toEqual([{ path: "/o/shared", workspaceId: id1 }]);
  });

  it("R56: a worktree added outside the root after registration is added by refreshOutsideCopies; after it is removed and the workspace rescanned it is still an owner", async () => {
    const { reg, base } = setup();
    const root = dir(base, "ws");
    const shop = materializeShop(root, t.env);
    const id = okOf(await reg.register(root)).workspace.id;
    const wt = join(s.realDir("cfv-reg-out-"), "late");
    git(shop.api, "worktree", "add", wt, "-b", "late");
    expect(reg.owners().some((o) => o.path === wt)).toBe(false);
    await reg.refreshOutsideCopies(id);
    expect(reg.owners()).toContainEqual({ path: wt, workspaceId: id });
    git(shop.api, "worktree", "remove", "--force", wt);
    await reg.scan(id);
    expect(reg.owners()).toContainEqual({ path: wt, workspaceId: id });
  });

  it("R56: refreshOutsideCopies skips a repo whose git fails or times out, stops at the 3 s budget, and does not run again within 10 s", async () => {
    let clock = 0;
    let calls: string[] = [];
    let mode: "fail" | "timeout" | "ok-slow" = "fail";
    const fakeGit = async (cwd: string) => {
      calls.push(cwd);
      clock += mode === "ok-slow" ? 1500 : 0;
      if (mode === "fail") return { ok: false as const, reason: "exit" as const, code: 128 };
      if (mode === "timeout") return { ok: false as const, reason: "timeout" as const, code: null };
      return { ok: true as const, stdout: "" };
    };
    const { reg, base } = setup({ git: fakeGit, now: () => new Date(clock) });
    const root = dir(base, "ws");
    materializeShop(root, t.env);
    const id = okOf(await reg.register(root)).workspace.id;

    await reg.refreshOutsideCopies(id);
    expect(calls).toHaveLength(3); // a failing repo does not stop the others
    calls = [];
    clock = 10_000;
    mode = "timeout";
    await reg.refreshOutsideCopies(id);
    expect(calls).toHaveLength(3);
    calls = [];
    clock = 20_000;
    mode = "ok-slow";
    await reg.refreshOutsideCopies(id);
    expect(calls).toHaveLength(2); // 1.5 s per call: the third repo is past the 3 s budget
    calls = [];
    clock = 29_999;
    await reg.refreshOutsideCopies(id);
    expect(calls).toHaveLength(0); // within 10 s of the last run
    clock = 30_000; // 10 s after the run that started at 20 s
    await reg.refreshOutsideCopies(id);
    expect(calls.length).toBeGreaterThan(0);
  });

  it("R53/R56: refreshOutsideCopies does not add a deleted outside worktree's folder that another repo now uses", async () => {
    const { reg, base } = setup();
    const root = dir(base, "ws");
    const shop = materializeShop(root, t.env);
    const id = okOf(await reg.register(root)).workspace.id;
    const out = s.realDir("cfv-reg-out-");
    const stale = join(out, "stale");
    const live = join(out, "live");
    git(shop.api, "worktree", "add", stale, "-b", "s1");
    git(shop.api, "worktree", "add", live, "-b", "l1");
    rmSync(stale, { recursive: true, force: true });
    makeGitRepo(stale, { "x.txt": "x" }, { env: t.env });
    expect(git(shop.api, "worktree", "list", "--porcelain")).toContain(`worktree ${stale}\n`);
    await reg.refreshOutsideCopies(id);
    const mine = reg.owners().filter((o) => o.workspaceId === id).map((o) => o.path);
    expect(mine).toContain(live);
    expect(mine).not.toContain(stale);
  });

  it("R56: each refreshOutsideCopies git call gets min(2 s, the remaining budget) as its limit, none starts after 3 s, and only checked worktrees are added", async () => {
    let clock = 0;
    const calls: { cwd: string; args: string[]; at: number; timeoutMs: number | undefined }[] = [];
    const out = s.realDir("cfv-reg-out-");
    const [w1, w2, w3, w4] = ["w1", "w2", "w3", "w4"].map((n) => dir(out, n)) as [string, string, string, string];
    const fakeGit = async (cwd: string, args: string[], opts: { env: NodeJS.ProcessEnv; timeoutMs?: number }) => {
      calls.push({ cwd, args, at: clock, timeoutMs: opts.timeoutMs });
      clock += 700;
      if (args[0] === "worktree") {
        return { ok: true as const, stdout: [w1, w2, w3, w4].map((w) => `worktree ${w}\nHEAD 1111\nbranch refs/heads/b\n`).join("\n") };
      }
      if (!args.includes("--show-toplevel")) return { ok: true as const, stdout: "/common/repo\n" }; // the default copy's common dir
      if (cwd === w2) return { ok: true as const, stdout: `${w2}\n/common/other\n` }; // another repo's folder
      if (cwd === w3) return { ok: true as const, stdout: `${out}\n/common/repo\n` }; // not a top level
      return { ok: true as const, stdout: `${cwd}\n/common/repo\n` };
    };
    const { reg, base } = setup({ git: fakeGit, now: () => new Date(clock) });
    const root = dir(base, "ws");
    materializeShop(root, t.env);
    const id = okOf(await reg.register(root)).workspace.id;
    clock = 0;
    await reg.refreshOutsideCopies(id);
    // 0: worktree list, 700: default copy's common dir, 1400/2100/2800: w1, w2, w3; at 3500 the budget is spent (w4 unchecked)
    expect(calls.map((c) => [c.at, c.timeoutMs])).toEqual([
      [0, 2000],
      [700, 2000],
      [1400, 1600],
      [2100, 900],
      [2800, 200],
    ]);
    for (const c of calls) expect(c.timeoutMs!).toBeLessThanOrEqual(Math.min(2000, 3000 - c.at));
    expect(calls.slice(2).map((c) => c.cwd)).toEqual([w1, w2, w3]);
    const mine = reg.owners().filter((o) => o.workspaceId === id).map((o) => o.path);
    expect(mine).toContain(w1);
    for (const w of [w2, w3, w4]) expect(mine).not.toContain(w);
  });
});
