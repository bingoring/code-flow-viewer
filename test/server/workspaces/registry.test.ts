import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { scratch } from "../../helpers/scratch";
import { waitFor } from "../../helpers/wait";
import { makeGitRepo, materializeShop } from "../../helpers/exampleRepos";
import type { ServerEvent, SessionRead } from "../../../src/shared/api";
import { dataDirPaths, ensureDataDir, type DataDir } from "../../../src/server/dataDir";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { insertAnalysisRun } from "../../../src/server/store/analysisStore";
import { saveVerifiedRun } from "../../../src/server/store/mapStore";
import { insertCall } from "../../../src/server/store/callStore";
import { codeSteps, saveExplained, startExplainJob } from "../../../src/server/store/explainStore";
import { savePartialBatch, savePartialFlow } from "../../../src/server/store/partialStore";
import { runGit } from "../../../src/server/git/git";
import { deleteWorkspace, getWorkspace, insertWorkspace, listOutsideCopies, upsertOutsideCopies } from "../../../src/server/store/workspaceStore";
import { RegistryStoppedError, ScanTimeoutError, WorkspaceRegistry } from "../../../src/server/workspaces/registry";
import { chooseDefaultCopy, scanWorkspace, type ScanOutcome } from "../../../src/server/repos/scan";
import type { VerifiedNode, VerifiedRun } from "../../../src/server/verify/types";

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

  it("R370: a folder that holds the data folder, lies in it or is it, is refused, also through a symlink", async () => {
    const { reg, base } = setup();
    const link = join(base, "home");
    symlinkSync(t.home, link);
    for (const p of [t.home, link, d.root, d.worktrees]) expect(await reg.register(p)).toEqual({ ok: false, status: 400, error: "data_folder" });
    if (process.platform === "darwin") {
      for (const p of [t.home, "", d.root]) expect(await reg.register(`/System/Volumes/Data${p}`)).toEqual({ ok: false, status: 400, error: "data_folder" });
    }
    expect(reg.list()).toEqual([]);
    expect(await reg.register(dir(t.home, "projects"))).toMatchObject({ ok: true });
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

describe("WorkspaceRegistry.scan when git fails (R-1)", () => {
  /** From now on git exits with 128 when its arguments match the shell pattern, for `cwd` if one is given; the returned call undoes it. */
  function breakGit(pattern: string, cwd = ""): () => void {
    const real = execFileSync("/bin/sh", ["-c", "command -v git"], { env: t.env, encoding: "utf8" }).trim();
    const file = join(t.fakeBin, "git");
    writeFileSync(file, `#!/bin/sh\ncase "$*" in ${cwd === "" ? "" : `*"-C ${cwd} "`}${pattern}) exit 128;; esac\nexec "${real}" "$@"\n`);
    chmodSync(file, 0o755);
    return () => rmSync(file);
  }
  /** The same for one such call only, the first one or the one that is given. Calls that match `always` fail each time. */
  function breakGitOnce(pattern: string, cwd: string, { nth = 1, always = "-" } = {}): () => void {
    const mend = breakGit(always, cwd);
    const file = join(t.fakeBin, "git");
    const calls = join(t.home, "calls");
    rmSync(calls, { force: true });
    writeFileSync(file, readFileSync(file, "utf8").replace("exec ", `case "$*" in *"-C ${cwd} "${pattern}) echo x >> "${calls}"; [ "$(wc -l < "${calls}")" -ne ${nth} ] || exit 128;; esac\nexec `));
    return () => {
      expect(readFileSync(calls, "utf8").length / 2).toBeGreaterThanOrEqual(nth);
      mend();
    };
  }
  /** The owner chose a worktree of the api: outside the workspace unless a name in it is given, and on the history of `feature` or on its own. */
  async function withOwnerChoice(opts: { inside?: string; ownHistory?: "a commit" | "no commit" } = {}) {
    const { reg, base } = setup();
    const root = dir(base, "ws");
    const shop = materializeShop(root, t.env);
    const wt = opts.inside ? join(root, opts.inside) : join(s.realDir("cfv-reg-out-"), "api-wt");
    git(shop.api, "worktree", "add", wt, "-b", "feature");
    if (opts.ownHistory) git(wt, "checkout", "-q", "--orphan", "pages");
    if (opts.ownHistory === "a commit") git(wt, "-c", "user.name=n", "-c", "user.email=n@example.com", "commit", "-q", "--allow-empty", "-m", "pages");
    const id = okOf(await reg.register(root)).workspace.id;
    const api = () => reg.repos(id)!.find((r) => r.copies.some((c) => c.path === wt || c.path === shop.api));
    expect(reg.setDefaultCopy(id, api()!.key, wt, () => false)).toMatchObject({ ok: true });
    return { reg, id, shop, wt, api, before: (await reg.scan(id))!.repos };
  }

  const FAILURES = [
    ["the worktree list", "*worktree*list*", "api"],
    ["the remote", "*config*remote.origin.url*", "api"],
    ["the top level of the chosen copy", "*show-toplevel*", "wt"],
    ["the git folder of the chosen copy", "*git-common-dir*", "wt"],
    ["the git folder of the repo", "*git-common-dir*", "api"],
    ["anything of the repo", "*", "api"],
    ["everything", "*", "all"],
  ] as const;
  it.each(FAILURES)("R378: a rescan in which git cannot tell %s keeps the repo, its copies and the owner's choice", async (_, pattern, where) => {
    const { reg, id, shop, wt, before } = await withOwnerChoice();
    const mend = breakGit(pattern, where === "all" ? "" : where === "wt" ? wt : shop.api);
    const failed = (await reg.scan(id))!;
    mend();
    // The folders that are in the repos all the same are none that were left out.
    expect(failed.skipped).toEqual([]);
    expect(failed.kept).toEqual((where === "all" ? [shop.api, shop.web, shop.worker] : [where === "wt" ? wt : shop.api]).map((path) => ({ path, reason: "git_failed" })));
    expect(failed.repos).toEqual(before);
    expect(reg.repos(id)).toEqual(before);
    expect((await reg.scan(id))!.repos).toEqual(before);
  });

  it.each<[string, Parameters<typeof withOwnerChoice>[0]]>([
    ["outside the workspace", { ownHistory: "a commit" }],
    ["outside the workspace, without a commit", { ownHistory: "no commit" }],
    ["beside the repo", { ownHistory: "a commit", inside: "pages" }],
    ["beside the repo, without a commit", { ownHistory: "no commit", inside: "pages" }],
    ["beside the repo and found before it", { ownHistory: "a commit", inside: "a-pages" }],
  ])("R378: so it does when the chosen copy is a worktree with a history of its own %s: only another key tells no other repo", async (_, opts) => {
    const { reg, id, shop, wt, before } = await withOwnerChoice(opts);
    expect(before.find((r) => r.defaultCopyPath === wt)).toMatchObject({ defaultCopyBy: "owner", copies: [{}, {}] });
    for (const [what, pattern, where] of FAILURES) {
      const mend = breakGit(pattern, where === "all" ? "" : where === "wt" ? wt : shop.api);
      const failed = (await reg.scan(id))!;
      mend();
      expect([what, failed.repos]).toEqual([what, before]);
      expect(reg.repos(id)).toEqual(before);
    }
    expect((await reg.scan(id))!.repos).toEqual(before);
  });

  it.each([
    ["*worktree*list*", "api"],
    ["*git-common-dir*", "wt"],
  ] as const)("R378: a repo that got a remote, or lost it, is known by its new key, also when git cannot tell all of it (%s of %s)", async (pattern, where) => {
    const { reg, id, shop, wt, api, before } = await withOwnerChoice({ ownHistory: "a commit" });
    const [byHistory, byRemote] = [api()!.key, "example.com/acme/api"];
    for (const [change, key] of [[["add", "origin", "https://example.com/acme/api.git"], byRemote], [["remove", "origin"], byHistory]] as const) {
      git(shop.api, "remote", ...change);
      const mend = breakGit(pattern, where === "wt" ? wt : shop.api);
      const { repos } = (await reg.scan(id))!;
      mend();
      expect(repos.filter((r) => r.copies.some((c) => c.path === shop.api || c.path === wt)).map((r) => r.key)).toEqual([key]);
      expect((await reg.scan(id))!.repos.length).toBe(before.length);
      expect(api()).toMatchObject({ key, copies: [{ path: shop.api }, { path: wt }] });
    }
  });

  // R513: a folder that is another repo now is not told to be a worktree of the old one by itself.
  it.each([
    ["the worktree list", (folder: string) => breakGit("*worktree*list*", folder)],
    ["the top level, once", (folder: string) => breakGitOnce("*show-toplevel*", folder)],
    ["the git folder, once", (folder: string) => breakGitOnce("*git-common-dir*", folder)],
    ["the worktree list, and then the first commit", (folder: string) => breakGitOnce("*rev-list*", folder, { nth: 2, always: "*worktree*list*" })],
  ])("R378, R513: a repo without a remote whose folder is another one now has the new key, also when git cannot tell %s", async (_, fail) => {
    const { reg, id, shop, before } = await withOwnerChoice();
    const web = before.find((r) => r.defaultCopyPath === shop.web)!;
    expect(web.key).toMatch(/^root:/);
    rmSync(shop.web, { recursive: true });
    makeGitRepo(shop.web, { "other.txt": "x" }, { env: t.env });
    const mend = fail(shop.web);
    const { repos } = (await reg.scan(id))!;
    mend();
    // It is left out where git told nothing of it on the way to it.
    expect(repos.find((r) => r.key === web.key)).toBeUndefined();
    const now = (await reg.scan(id))!.repos;
    expect(now.filter((r) => r.copies.some((c) => c.path === shop.web))).toHaveLength(1);
    expect(now.filter((r) => repos.some((o) => o.key === r.key))).toEqual(repos);
  });

  it.each([
    ["the top level, once", (folder: string) => breakGitOnce("*show-toplevel*", folder)],
    ["the remote, each time", (folder: string) => breakGit("*config*remote.origin.url*", folder)],
    ["the first commit, each time", (folder: string) => breakGit("*rev-list*", folder)],
  ])("R378, R513: a repo without a remote whose folder is a worktree of another one now is that one's copy, also when git cannot tell %s", async (_, fail) => {
    const { reg, id, shop, before } = await withOwnerChoice();
    const worker = before.find((r) => r.defaultCopyPath === shop.worker)!;
    rmSync(shop.web, { recursive: true });
    git(shop.worker, "worktree", "add", shop.web, "-b", "web");
    const mend = fail(shop.web);
    const { repos } = (await reg.scan(id))!;
    mend();
    expect(repos.filter((r) => r.copies.some((c) => c.path === shop.web)).map((r) => r.key)).toEqual([worker.key]);
  });

  it("R378, R513: a repo without a remote whose first commit is another one now has the new key, while git cannot list its worktrees", async () => {
    const { reg, id, shop, before } = await withOwnerChoice();
    const web = before.find((r) => r.defaultCopyPath === shop.web)!;
    git(shop.web, "worktree", "add", join(shop.web, "..", "hotfix"), "-b", "hotfix");
    await reg.scan(id);
    // As `git worktree add` leaves it when it is ended: from then on `git worktree list` fails each time.
    rmSync(join(shop.web, "..", "hotfix"), { recursive: true });
    writeFileSync(join(shop.web, ".git", "worktrees", "hotfix", "commondir"), "");
    git(shop.web, "checkout", "-q", "--orphan", "again");
    git(shop.web, "-c", "user.name=n", "-c", "user.email=n@example.com", "commit", "-q", "--allow-empty", "-m", "again");
    const now = (await reg.scan(id))!.repos.filter((r) => r.copies.some((c) => c.path === shop.web));
    expect(now).toHaveLength(1);
    expect(now[0]!.key).not.toBe(web.key);
  });

  it("R378: a copy whose folder is a link to another copy now is not kept", async () => {
    const { reg, id, shop, wt, api } = await withOwnerChoice();
    rmSync(wt, { recursive: true });
    symlinkSync(shop.api, wt);
    const mend = breakGit("*worktree*list*", shop.api);
    await reg.scan(id);
    mend();
    expect(api()).toMatchObject({ defaultCopyPath: shop.api, defaultCopyBy: "auto", copies: [{ path: shop.api }] });
  });

  it("R378, R225: a server that stops does not wait for the git that is asked about the copies it keeps", async () => {
    const { reg, shop, wt, id } = await withOwnerChoice();
    const asked = join(t.home, "asked");
    const real = execFileSync("/bin/sh", ["-c", "command -v git"], { env: t.env, encoding: "utf8" }).trim();
    writeFileSync(join(t.fakeBin, "git"), `#!/bin/sh\ncase "$*" in *"-C ${shop.api} "*worktree*list*) exit 128;; *"-C ${wt} "*) echo x > "${asked}"; exec sleep 30;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
    const scan = reg.scan(id).catch((err: unknown) => err);
    expect(await waitFor(() => existsSync(asked), 15_000, 20)).toBe(true);
    const at = Date.now();
    await reg.shutdown();
    expect(await scan).toBeInstanceOf(RegistryStoppedError);
    expect(Date.now() - at).toBeLessThan(3000);
  });

  it("R378: a copy whose folder is gone, or is another repo's now, is not kept", async () => {
    const { reg, id, shop, wt, api } = await withOwnerChoice();
    const web = reg.repos(id)!.find((r) => r.defaultCopyPath === shop.web)!;
    rmSync(wt, { recursive: true });
    const mend = breakGit("*worktree*list*", shop.api);
    await reg.scan(id);
    expect(api()).toMatchObject({ defaultCopyPath: shop.api, defaultCopyBy: "auto", copies: [{ path: shop.api }] });
    mend();
    git(shop.web, "worktree", "add", join(shop.api, "..", "moved"), "-b", "moved");
    expect((await reg.scan(id))!.repos.find((r) => r.key === web.key)!.copies).toHaveLength(2);
    rmSync(join(shop.api, "..", "moved"), { recursive: true });
    makeGitRepo(join(shop.api, "..", "moved"), { "x.txt": "x" }, { env: t.env });
    breakGit("*worktree*list*", shop.web);
    const repos = (await reg.scan(id))!.repos;
    expect(repos.find((r) => r.key === web.key)!.copies.map((c) => c.path)).toEqual([shop.web]);
    expect(repos.filter((r) => r.copies.some((c) => basename(c.path) === "moved"))).toHaveLength(1);
  });

  it.each([
    ["*show-toplevel*", "second"],
    ["*worktree*list*", "api"],
    ["*git-common-dir*", "wt"],
  ] as const)("R378: a copy outside the workspace whose folder is another repo's now is not kept beside one that could not be read (%s of %s)", async (pattern, where) => {
    const { reg, id, shop, wt, api } = await withOwnerChoice();
    const second = join(wt, "..", "second");
    git(shop.api, "worktree", "add", second, "-b", "second");
    expect((await reg.scan(id))!.repos.find((r) => r.key === api()!.key)!.copies).toHaveLength(3);
    rmSync(wt, { recursive: true });
    makeGitRepo(wt, { "x.txt": "x" }, { env: t.env });
    const mended = breakGit(pattern, { second, api: shop.api, wt }[where]);
    await reg.scan(id);
    mended();
    expect(api()).toMatchObject({ defaultCopyPath: shop.api, defaultCopyBy: "auto", copies: [{ path: shop.api }, { path: second }] });
    // Without a commit it has no key, and is another repo all the same.
    rmSync(second, { recursive: true });
    mkdirSync(second);
    git(second, "init", "-q");
    const mend = breakGit("*worktree*list*", shop.api);
    await reg.scan(id);
    mend();
    expect(api()!.copies.map((c) => c.path)).toEqual([shop.api]);
  });

  it.each(["a folder above it", "the worktree's folder"])("R378: a rescan that may not read %s keeps the repo, its copies and the owner's choice", async (which) => {
    const { reg, base } = setup();
    const root = dir(base, "ws");
    makeGitRepo(join(root, "group", "api"), { "x.txt": "x" }, { env: t.env });
    const out = s.realDir("cfv-reg-out-");
    const wt = join(out, "in", "api-wt");
    git(join(root, "group", "api"), "worktree", "add", wt, "-b", "feature");
    const id = okOf(await reg.register(root)).workspace.id;
    reg.setDefaultCopy(id, reg.repos(id)![0]!.key, wt, () => false);
    const before = (await reg.scan(id))!.repos;
    expect(before).toMatchObject([{ defaultCopyPath: wt, defaultCopyBy: "owner", copies: [{}, {}] }]);
    const closed = which === "a folder above it" ? join(root, "group") : join(out, "in");
    chmodSync(closed, 0o000);
    try {
      const scan = (await reg.scan(id))!;
      expect([scan.skipped, scan.kept]).toEqual([[], [{ path: which === "a folder above it" ? closed : wt, reason: "unreadable" }]]);
      expect(reg.repos(id)).toEqual(before);
    } finally {
      chmodSync(closed, 0o700);
    }
    expect((await reg.scan(id))!.repos).toEqual(before);
  });

  it("R378: a rescan that stops at the folder limit keeps the repos in the folders it did not come to", async () => {
    let maxDirs: number | undefined;
    const { reg, base } = setup({ scan: (root, env, opts) => scanWorkspace(root, env, { ...opts, maxDirs }) });
    const root = dir(base, "ws");
    for (const name of ["a", "b", "c"]) makeGitRepo(join(root, name, "repo"), { "x.txt": name }, { env: t.env });
    const id = okOf(await reg.register(root)).workspace.id;
    const before = reg.repos(id);
    expect(before).toHaveLength(3);
    for (maxDirs of [2, 5]) {
      expect(await reg.scan(id)).toMatchObject({ truncated: true, skipped: [] });
      expect(reg.repos(id)).toEqual(before);
    }
  });

  it("R378: of the copies the scan did not find, one that is no git folder any more goes, also beside one git failed on", async () => {
    const { reg, id, shop, wt, api } = await withOwnerChoice();
    rmSync(join(wt, ".git"));
    const mend = breakGit("*worktree*list*", shop.api);
    await reg.scan(id);
    mend();
    expect(api()).toMatchObject({ defaultCopyPath: shop.api, defaultCopyBy: "auto", copies: [{ path: shop.api }] });
  });

  it("R378: a repo that git reads and no longer finds a copy of loses it as before", async () => {
    const { reg, id, shop, wt, api } = await withOwnerChoice();
    git(shop.api, "worktree", "remove", "--force", wt);
    const mend = breakGit("*worktree*list*", shop.web);
    await reg.scan(id);
    mend();
    expect(api()).toMatchObject({ defaultCopyPath: shop.api, defaultCopyBy: "auto", copies: [{ path: shop.api }] });
  });
});

describe("WorkspaceRegistry owners and outside copies", () => {
  it("R377: the worktree an analysis of an earlier version worked in is no copy of the repo, neither for a scan nor for a refresh", async () => {
    const { reg, base } = setup();
    const root = dir(base, "ws");
    const shop = materializeShop(root, t.env);
    const id = okOf(await reg.register(root)).workspace.id;
    const mine = join(s.realDir("cfv-reg-out-"), "mine");
    git(shop.api, "worktree", "add", mine, "-b", "mine");
    const temp = join(d.worktrees, "run1-0");
    git(shop.api, "worktree", "add", "-q", "--detach", temp, "mine");
    await reg.refreshOutsideCopies(id);
    expect(listOutsideCopies(db).map((c) => c.path)).toEqual([mine]);
    const scan = (await reg.scan(id))!;
    expect(scan.repos.flatMap((r) => r.copies.map((c) => c.path)).sort()).toEqual([mine, shop.api, shop.web, shop.worker].sort());
    expect(listOutsideCopies(db).map((c) => c.path)).toEqual([mine]);
  });

  it("R379: a refresh asked for while one runs ends when that one has stored what it found", async () => {
    const slow: typeof runGit = async (cwd, args, opts) => {
      await new Promise((r) => setTimeout(r, 20));
      return runGit(cwd, args, opts);
    };
    const { reg, base } = setup({ git: slow });
    const root = dir(base, "ws");
    const shop = materializeShop(root, t.env);
    const id = okOf(await reg.register(root)).workspace.id;
    const wt = join(s.realDir("cfv-reg-out-"), "late");
    git(shop.api, "worktree", "add", wt, "-b", "late");
    const first = reg.refreshOutsideCopies(id);
    await reg.refreshOutsideCopies(id);
    expect(reg.owners()).toContainEqual({ path: wt, workspaceId: id });
    await first;
  });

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
    upsertOutsideCopies(db, id2, [{ path: "/o/shared", repoKey: "example.com/acme/shared" }], "t");
    upsertOutsideCopies(db, id1, [{ path: "/o/shared", repoKey: "example.com/acme/shared" }], "t");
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

// ---- 2-6: remove, default copy, shutdown, outside-copy keys, notifications ----

type Gate<T> = { promise: Promise<T>; release(v: T): void };
function gate<T>(): Gate<T> {
  let release!: (v: T) => void;
  const promise = new Promise<T>((r) => (release = r));
  return { promise, release };
}
/** A clock that moves 1 ms on every read, so two registrations never share registered_at (R211). */
const ticking = (): (() => Date) => {
  let ms = Date.UTC(2026, 0, 1);
  return () => new Date(ms++);
};
/** A scan outcome with one repo: a checkout inside the root and a worktree outside it. */
const outcomeFor = (root: string, opts: { key?: string; outside?: string; timedOut?: boolean } = {}): ScanOutcome => {
  const inside = join(root, "api");
  const outside = opts.outside ?? `/outside/${basename(root)}-wt`;
  return {
    result: {
      repos: [
        {
          key: opts.key ?? `example.com/acme/${basename(root)}`,
          displayName: "api",
          defaultCopyPath: inside,
          defaultCopyBy: "auto",
          copies: [
            { path: inside, kind: "checkout", branch: "main" },
            { path: outside, kind: "worktree", branch: "f" },
          ],
        },
      ],
      skipped: [],
      truncated: opts.timedOut ?? false,
    },
    timedOut: opts.timedOut ?? false,
  };
};
const wsEvent = (workspaceId: number): ServerEvent => ({ kind: "workspace", data: { workspaceId } });
const STOPPED = { ok: false, status: 503, error: "server_stopping" };
const idle = (): boolean => false;

const tableNames = (): string[] =>
  (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
const columnsOf = (table: string): string[] => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const countWhere = (table: string, where = "1", ...args: (string | number)[]): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(...args) as { n: number }).n;
const countsOf = (): Record<string, number> => Object.fromEntries(tableNames().map((n) => [n, countWhere(n)]));

const OK = { confirmed: true } as const;
const SNAPSHOT = { summary: { sessionId: "x" }, instructions: [], activities: [], fileEdits: [], info: {} } as unknown as SessionRead;
const vnode = (key: string, repoKey: string): VerifiedNode => ({
  key, repoKey, kind: "function", locator: `src/${key}.ts#${key}`, name: key, path: `src/${key}.ts`,
  lineStart: 1, lineEnd: 9, inputs: [], outputs: [], role: null, notes: [], verdict: OK, registrationEnd: null,
});
/** A verified run with one flow that puts rows in every map, flow, debug, activity and file table. */
const richRun = (repoKey: string): VerifiedRun => ({
  nodes: [vnode("a", repoKey), vnode("b", repoKey)],
  links: [{ fromKey: "a", toKey: "b", kind: "call", evidence: { repoKey, path: "src/a.ts", line: 2 }, claimedLine: 2, claimed: { repoKey, path: "src/a.ts", line: 2 }, linkKey: null, why: null, verdict: OK }],
  flows: [
    {
      index: 0,
      title: "흐름",
      sessionTaskIndex: null,
      steps: [
        { ref: "s1", nodeKey: "a", group: null, child: null, isError: false },
        { ref: "s2", nodeKey: "b", group: null, child: null, isError: true },
      ],
      links: [{ fromRef: "s1", toRef: "s2", linkIdx: 0 }],
      entries: [{ stepRef: "s1", role: "main", basis: "none", basisActivitySeq: null, basisVerdict: null, trigger: null }],
      debug: {
        symptom: { source: "web", errorType: "TypeError", message: "boom", stackFiles: [{ repo: "api", path: "src/b.ts" }] },
        errorStepRef: "s2",
        causes: [{ stepRef: "s2", line: { kind: "state", repoKey, path: "src/b.ts", line: 3 }, name: "원인", activitySeqs: [1], verdict: OK }],
      },
    },
  ],
  activities: [{ seq: 1, kind: "read", summary: "읽음", targets: [], mappings: [{ flowIndex: 0, stepRef: "s1", verdict: "match" }] }],
  fileStates: [{ repoKey, path: "src/a.ts", state: "ok", blobSha1: "a".repeat(40) }],
  warnings: [],
});
/** Two runs of one session: the first stored with a flow and its explanations (2-14), the second without flows and with what a stopped run keeps (2-10). */
function seedRuns(workspaceId: number, prefix: string, sessionId: string, repoKey: string): string[] {
  const ids = [`${prefix}-1`, `${prefix}-2`];
  for (const id of ids) {
    insertAnalysisRun(db, { id, workspaceId, sessionId, sessionFile: "/f.jsonl", analyzerVersion: "1", model: null, batchSize: 20, concurrency: 2, startedAt: "2026-12-10T00:00:01Z" });
  }
  saveVerifiedRun(db, { runId: ids[0]!, workspaceId, sessionId, verified: richRun(repoKey), complete: { sessionSnapshot: SNAPSHOT, output: { flows: [] }, finishedAt: "2026-12-10T00:00:09Z", durationMs: 1 } });
  startExplainJob(db, { runId: ids[0]!, flowId: null, model: null, totalCalls: 1, startedAt: "t" });
  const steps = codeSteps(db, ids[0]!, null).map(({ nodeId }) => ({ nodeId, explanation: { how: null, notes: [], sources: [], missing: [] }, dropped: 0, sourceFiles: [] }));
  saveExplained(db, ids[0]!, { steps, skipped: [], version: "1", at: "t" });
  insertCall(db, { runId: ids[1]!, kind: "flow", batchIndex: null, outcome: "ok", durationMs: 1, finishedAt: "t", model: null });
  savePartialFlow(db, { workspaceId, sessionId }, { runId: ids[1]!, flow: { flows: [], truncatedFields: [], leftOut: 0 }, files: [], texts: [], copies: [], activityCount: 1, sessionGz: new Uint8Array(1), savedAt: "t" });
  savePartialBatch(db, ids[1]!, 0, { value: { activities: [] }, truncated: [], seqOf: [] });
  return ids;
}

describe("WorkspaceRegistry.remove", () => {
  /** Workspace b with its rows, a snapshot of every table, then workspace a with repos, outside copies, two runs, a flow and a session index row. */
  async function seeded() {
    let failWrite = false;
    let held: Gate<ScanOutcome> | null = null;
    const events: ServerEvent[] = [];
    const { reg, base } = setup({
      scan: (root) => (held ? held.promise : Promise.resolve(outcomeFor(root))),
      writeFile: (path, text) => {
        if (failWrite) throw Object.assign(new Error("no space"), { code: "ENOSPC" });
        writeFileSync(path, text, { mode: 0o600 });
      },
      notify: (e) => events.push(e),
    });
    const rootB = dir(base, "b");
    const b = okOf(await reg.register(rootB)).workspace.id;
    seedRuns(b, "b", "22222222-2222-4222-8222-222222222222", `example.com/acme/b`);
    db.prepare("INSERT INTO session_start_events VALUES ('33333333-3333-4333-8333-333333333333', ?, ?, 't', 't', '[]')").run(rootB, rootB);
    const snapshot = countsOf();

    const rootA = dir(base, "a");
    const a = okOf(await reg.register(rootA)).workspace.id;
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const runIds = seedRuns(a, "a", sessionId, `example.com/acme/a`);
    const sessionFile = join(t.home, `${sessionId}.jsonl`);
    writeFileSync(sessionFile, "{}\n");
    db.prepare("INSERT INTO session_index (file, size, mtime_ms, offset, prefix_sha256, summary_version, state_json, scanned_at) VALUES (?, 3, 0, 3, '', 1, '{}', 't')").run(sessionFile);
    events.length = 0;
    return {
      reg, a, b, rootA, rootB, runIds, sessionFile, snapshot, events,
      failWrites: (on: boolean) => (failWrite = on),
      hold: (g: Gate<ScanOutcome> | null) => (held = g),
    };
  }

  it("R210: refuses while the runner uses the workspace, while it is scanned, or when the analysis count changed, and deletes nothing then", async () => {
    const x = await seeded();
    const full = countsOf();
    expect(x.reg.remove(x.a, 2, (id) => id === x.a)).toEqual({ ok: false, status: 409, error: "analysis_running" });
    const g = gate<ScanOutcome>();
    x.hold(g);
    const scan = x.reg.scan(x.a);
    x.hold(null);
    expect(x.reg.scanning(x.a)).toBe(true);
    expect(x.reg.scanning(x.b)).toBe(false);
    expect(x.reg.remove(x.a, 2, idle)).toEqual({ ok: false, status: 409, error: "scan_running" });
    g.release(outcomeFor(x.rootA));
    await scan;
    expect(x.reg.scanning(x.a)).toBe(false);
    x.events.length = 0;
    expect(x.reg.remove(x.a, 1, idle)).toEqual({ ok: false, status: 409, error: "analyses_changed", analyses: 2, flows: 1 });
    expect(x.reg.remove(999, 0, idle)).toEqual({ ok: false, status: 404, error: "workspace_not_found" });
    x.failWrites(true);
    expect(x.reg.remove(x.a, 2, idle)).toEqual({ ok: false, status: 500, error: "workspaces_file_write_failed" });
    x.failWrites(false);
    expect(countsOf()).toEqual(full);
    expect(x.reg.list().map((w) => w.id)).toEqual([x.b, x.a]);
    expect(readFileSync(d.workspaces, "utf8")).toBe(`${x.rootA}\n${x.rootB}\n`);
    expect(readdirSync(d.root).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    expect(x.events).toEqual([]);
  });

  it("R210: deletes the workspace's rows from every table, keeps session_index, the session file and the other workspace, and drops it from the workspaces file", async () => {
    const x = await seeded();
    const full = countsOf();
    const flowIds = (db.prepare("SELECT id FROM flows WHERE workspace_id = ?").all(x.a) as { id: number }[]).map((r) => r.id);
    expect(flowIds).toHaveLength(1);
    // Every table that holds a workspace's rows: a workspace_id column, or a link to its runs or flows.
    const linked = tableNames().filter((n) => columnsOf(n).some((c) => c === "workspace_id" || c === "run_id" || c === "flow_id"));
    for (const n of [...linked, "workspaces", "session_index"]) expect(full[n], n).toBeGreaterThan(x.snapshot[n]!);

    expect(x.reg.remove(x.a, 2, idle)).toEqual({ ok: true, deleted: { analyses: 2, flows: 1 } });

    for (const n of tableNames()) {
      const cols = columnsOf(n);
      if (cols.includes("workspace_id")) expect(countWhere(n, "workspace_id = ?", x.a), n).toBe(0);
      if (cols.includes("run_id")) expect(countWhere(n, "run_id IN (?, ?)", ...x.runIds), n).toBe(0);
      if (cols.includes("flow_id")) expect(countWhere(n, `flow_id IN (${flowIds.join(",")})`), n).toBe(0);
    }
    // Workspace b and the unlinked tables are as they were; the session index keeps a's row.
    expect(countsOf()).toEqual({ ...x.snapshot, session_index: x.snapshot.session_index! + 1 });
    expect(countWhere("session_index", "file = ?", x.sessionFile)).toBe(1);
    expect(existsSync(x.sessionFile)).toBe(true);
    expect(x.reg.list().map((w) => w.id)).toEqual([x.b]);
    expect(readFileSync(d.workspaces, "utf8")).toBe(`${x.rootB}\n`);
    expect(x.events).toEqual([wsEvent(x.a)]);
  });

  it("R210: when COMMIT fails the delete is rolled back and the workspaces file is rewritten from the table", async () => {
    let failCommit = false;
    const wrap = (real: DatabaseSync): DatabaseSync =>
      new Proxy(real, {
        get(target, prop) {
          if (prop === "exec") {
            return (sql: string) => {
              if (sql === "COMMIT" && failCommit) {
                failCommit = false;
                throw new Error("commit failed");
              }
              return target.exec(sql);
            };
          }
          const v = Reflect.get(target, prop);
          return typeof v === "function" ? v.bind(target) : v;
        },
      });
    const events: ServerEvent[] = [];
    const { reg, base } = setup({ scan: (root) => Promise.resolve(outcomeFor(root)), notify: (e) => events.push(e) }, wrap);
    const root = dir(base, "w");
    const id = okOf(await reg.register(root)).workspace.id;
    events.length = 0;
    const before = countsOf();
    failCommit = true;
    expect(reg.remove(id, 0, idle)).toEqual({ ok: false, status: 500, error: "internal_error" });
    expect(countsOf()).toEqual(before);
    expect(readFileSync(d.workspaces, "utf8")).toBe(`${root}\n`);
    expect(events).toEqual([]);
  });
});

describe("WorkspaceRegistry R211: a late scan or refresh of a deleted workspace", () => {
  it("R211: a scan that ends after its workspace was deleted returns null and stores no repo rows", async () => {
    const held = gate<ScanOutcome>();
    const events: ServerEvent[] = [];
    const { reg, base } = setup({ scan: () => held.promise, notify: (e) => events.push(e) });
    const root = dir(base, "w");
    const id = insertWorkspace(db, { root, name: "w", registeredAt: "2026-01-01T00:00:00.000Z" });
    const late = reg.scan(id);
    // remove() answers scan_running while the scan runs (R210), so the row goes through the store.
    expect(reg.remove(id, 0, idle)).toMatchObject({ ok: false, error: "scan_running" });
    deleteWorkspace(db, id);
    held.release(outcomeFor(root));
    expect(await late).toBeNull();
    expect(countWhere("repos", "workspace_id = ?", id)).toBe(0);
    expect(countWhere("repo_copies", "workspace_id = ?", id)).toBe(0);
    expect(countWhere("outside_copies", "workspace_id = ?", id)).toBe(0);
    expect(events).toEqual([]);
  });

  it("R211: when a new workspace takes the deleted largest id, the old scan neither stands in for its first scan nor writes to it", async () => {
    const held = gate<ScanOutcome>();
    let hold = false;
    const { reg, base } = setup({ now: ticking(), scan: (root) => (hold ? held.promise : Promise.resolve(outcomeFor(root))) });
    okOf(await reg.register(dir(base, "a")));
    const oldRoot = dir(base, "b");
    const old = okOf(await reg.register(oldRoot)).workspace;
    hold = true;
    const late = reg.scan(old.id);
    hold = false;
    deleteWorkspace(db, old.id);
    const fresh = okOf(await reg.register(dir(base, "c")));
    expect(fresh.workspace.id).toBe(old.id);
    expect(fresh.workspace.registeredAt).not.toBe(old.registeredAt);
    expect(fresh.scan.repos.map((r) => r.key)).toEqual(["example.com/acme/c"]);
    const repos = reg.repos(old.id);
    const outside = listOutsideCopies(db);
    held.release(outcomeFor(oldRoot, { key: "example.com/acme/old" }));
    expect(await late).toBeNull();
    expect(reg.repos(old.id)).toEqual(repos);
    expect(listOutsideCopies(db)).toEqual(outside);
    expect(countWhere("repos", "key = ?", "example.com/acme/old")).toBe(0);
  });

  it("R211: when a new workspace takes the deleted largest id, the old outside-copy refresh does not write to it", async () => {
    const held = gate<void>();
    let first = true;
    const out = s.realDir("cfv-reg-out-");
    const oldWt = dir(out, "old-wt");
    const fakeGit = async (cwd: string, args: string[]) => {
      if (first) {
        first = false;
        await held.promise;
      }
      if (args[0] === "worktree") return { ok: true as const, stdout: `worktree ${oldWt}\nHEAD 1111\nbranch refs/heads/b\n` };
      if (!args.includes("--show-toplevel")) return { ok: true as const, stdout: "/common/repo\n" };
      return { ok: true as const, stdout: `${cwd}\n/common/repo\n` };
    };
    const { reg, base } = setup({ now: ticking(), scan: (root) => Promise.resolve(outcomeFor(root)), git: fakeGit });
    okOf(await reg.register(dir(base, "a")));
    const old = okOf(await reg.register(dir(base, "b"))).workspace;
    const refresh = reg.refreshOutsideCopies(old.id);
    expect(reg.remove(old.id, 0, idle)).toEqual({ ok: true, deleted: { analyses: 0, flows: 0 } });
    const fresh = okOf(await reg.register(dir(base, "c"))).workspace;
    expect(fresh.id).toBe(old.id);
    expect(fresh.registeredAt).not.toBe(old.registeredAt);
    const outside = listOutsideCopies(db);
    held.release();
    await refresh;
    expect(listOutsideCopies(db)).toEqual(outside);
    expect(listOutsideCopies(db).some((c) => c.path === oldWt)).toBe(false);
  });
});

describe("WorkspaceRegistry.setDefaultCopy", () => {
  async function shopWithOutsideWorktree(extra: Partial<ConstructorParameters<typeof WorkspaceRegistry>[0]> = {}) {
    const x = setup(extra);
    const root = dir(x.base, "ws");
    const shop = materializeShop(root, t.env);
    const wt = join(s.realDir("cfv-reg-out-"), "api-wt");
    git(shop.api, "worktree", "add", wt, "-b", "feature");
    const id = okOf(await x.reg.register(root)).workspace.id;
    const api = () => x.reg.repos(id)!.find((r) => r.copies.some((c) => c.path === wt))!;
    return { ...x, root, shop, wt, id, api };
  }

  it("R212: a copy path becomes the owner's default and survives a rescan; null goes back to the copy R55 picks", async () => {
    const x = await shopWithOutsideWorktree();
    const auto = x.api();
    expect([auto.defaultCopyPath, auto.defaultCopyBy]).toEqual([x.shop.api, "auto"]);
    const owner = x.reg.setDefaultCopy(x.id, auto.key, x.wt, idle);
    expect(owner).toEqual({ ok: true, repos: x.reg.repos(x.id) });
    expect(x.api()).toMatchObject({ defaultCopyPath: x.wt, defaultCopyBy: "owner" });
    await x.reg.scan(x.id);
    expect(x.api()).toMatchObject({ defaultCopyPath: x.wt, defaultCopyBy: "owner" });

    expect(x.reg.setDefaultCopy(x.id, auto.key, null, idle)).toMatchObject({ ok: true });
    expect(x.api()).toMatchObject({ defaultCopyPath: auto.defaultCopyPath, defaultCopyBy: "auto" });
    await x.reg.scan(x.id);
    expect(x.api()).toMatchObject({ defaultCopyPath: auto.defaultCopyPath, defaultCopyBy: "auto" });
  });

  it("R212: a path that is not one of the repo's copies is copy_not_found, an unknown repo repo_not_found, and nothing changes", async () => {
    const x = await shopWithOutsideWorktree();
    const key = x.api().key;
    const before = x.reg.repos(x.id);
    // Another spelling of the copy is not the copy: the path has to match letter for letter.
    for (const path of [`${x.wt}/`, `${x.wt}/.`, x.wt.replace("/api-wt", "//api-wt"), x.shop.web, x.root]) {
      expect(x.reg.setDefaultCopy(x.id, key, path, idle), path).toEqual({ ok: false, status: 400, error: "copy_not_found" });
    }
    expect(x.reg.setDefaultCopy(x.id, "example.com/acme/none", null, idle)).toEqual({ ok: false, status: 404, error: "repo_not_found" });
    expect(x.reg.setDefaultCopy(999, key, null, idle)).toEqual({ ok: false, status: 404, error: "workspace_not_found" });
    expect(x.reg.repos(x.id)).toEqual(before);
  });

  it("R212: null stores exactly the copy R55 picks, also when that copy is not first in storage order", async () => {
    const key = "example.com/acme/api";
    let copies: { path: string; kind: "checkout" | "worktree"; branch: string | null }[] = [];
    const { reg, base } = setup({
      scan: () =>
        Promise.resolve({
          result: { repos: [{ key, displayName: "api", defaultCopyPath: copies[0]!.path, defaultCopyBy: "auto" as const, copies }], skipped: [], truncated: false },
          timedOut: false,
        }),
    });
    const root = dir(base, "ws");
    // Stored checkout first, then by path. R55 keeps the copies inside the root and prefers the folder named like the
    // repo over a shorter one, so it picks the last copy inside the root, not the first or the shortest.
    copies = [
      { path: join(root, "c"), kind: "checkout", branch: "main" },
      { path: "/o/api", kind: "worktree", branch: "f0" },
      { path: join(root, "work", "api"), kind: "worktree", branch: "f1" },
      { path: join(root, "work", "b"), kind: "worktree", branch: "f2" },
    ];
    const id = okOf(await reg.register(root)).workspace.id;
    const stored = reg.repos(id)![0]!;
    expect(stored.copies.map((c) => c.path)).toEqual([join(root, "c"), "/o/api", join(root, "work", "api"), join(root, "work", "b")]);
    const pick = chooseDefaultCopy(key, stored.copies, { root }).path;
    expect(pick).toBe(join(root, "work", "api"));
    expect(reg.setDefaultCopy(id, key, join(root, "work", "b"), idle)).toMatchObject({ ok: true });
    expect(reg.setDefaultCopy(id, key, null, idle)).toMatchObject({ ok: true });
    expect(reg.repos(id)![0]).toMatchObject({ defaultCopyPath: pick, defaultCopyBy: "auto" });
  });

  it("R212: refused with 409 while the runner uses the workspace or a scan runs", async () => {
    const x = await shopWithOutsideWorktree();
    const key = x.api().key;
    const before = x.reg.repos(x.id);
    expect(x.reg.setDefaultCopy(x.id, key, x.wt, (id) => id === x.id)).toEqual({ ok: false, status: 409, error: "analysis_running" });
    const scan = x.reg.scan(x.id);
    expect(x.reg.setDefaultCopy(x.id, key, x.wt, idle)).toEqual({ ok: false, status: 409, error: "scan_running" });
    await scan;
    expect(x.reg.repos(x.id)).toEqual(before);
  });
});

describe("WorkspaceRegistry R223: repo keys of outside copies", () => {
  it("R223: the scan and the refresh store the key of the repo each outside copy belongs to, and a row without a key gets one", async () => {
    const { reg, base } = setup();
    const root = dir(base, "ws");
    const shop = materializeShop(root, t.env);
    const out = s.realDir("cfv-reg-out-");
    const apiWt = join(out, "api-wt");
    const webWt = join(out, "web-wt");
    git(shop.api, "worktree", "add", apiWt, "-b", "a1");
    git(shop.web, "worktree", "add", webWt, "-b", "w1");
    const id = okOf(await reg.register(root)).workspace.id;
    const keyOf = (path: string) => reg.repos(id)!.find((r) => r.defaultCopyPath === path)!.key;
    const [apiKey, webKey] = [keyOf(shop.api), keyOf(shop.web)];
    expect(apiKey).not.toBe(webKey);
    const keys = () => Object.fromEntries(listOutsideCopies(db).filter((c) => c.workspaceId === id).map((c) => [c.path, c.repoKey]));
    expect(keys()).toEqual({ [apiWt]: apiKey, [webWt]: webKey });

    db.prepare("UPDATE outside_copies SET repo_key = NULL").run(); // rows stored before migration 6
    await reg.scan(id);
    expect(keys()).toEqual({ [apiWt]: apiKey, [webWt]: webKey });

    const late = join(out, "late");
    const later = join(out, "later");
    git(shop.api, "worktree", "add", late, "-b", "l1");
    git(shop.web, "worktree", "add", later, "-b", "l2");
    db.prepare("INSERT INTO outside_copies (workspace_id, path, first_seen_at, last_seen_at) VALUES (?, ?, 't', 't')").run(id, late);
    db.prepare("UPDATE outside_copies SET repo_key = NULL").run();
    await reg.refreshOutsideCopies(id);
    expect(keys()).toEqual({ [apiWt]: apiKey, [webWt]: webKey, [late]: apiKey, [later]: webKey });
  });
});

describe("WorkspaceRegistry R223: a stored key is replaced only after the R53 check", () => {
  it("R223: when two repos list the same outside folder, the refresh keeps the key of the repo the folder belongs to", async () => {
    // A deleted worktree's folder reused by another repo is still listed by the old repo (R53). Repo alpha sorts
    // first and lists the folder, but its common git dir is beta's.
    const out = s.realDir("cfv-reg-out-");
    const shared = dir(out, "shared");
    const [alpha, beta] = ["example.com/acme/alpha", "example.com/acme/beta"];
    const checks: string[] = [];
    let clock = 0;
    const fakeGit = async (cwd: string, args: string[]) => {
      if (args[0] === "worktree") return { ok: true as const, stdout: `worktree ${cwd}\nHEAD 1111\nbranch refs/heads/main\n\nworktree ${shared}\nHEAD 2222\nbranch refs/heads/f\n` };
      if (!args.includes("--show-toplevel")) return { ok: true as const, stdout: cwd.endsWith("alpha") ? "/common/alpha\n" : "/common/beta\n" };
      checks.push(cwd);
      return { ok: true as const, stdout: `${cwd}\n/common/beta\n` };
    };
    const repo = (root: string, key: string, name: string) => ({
      key,
      displayName: name,
      defaultCopyPath: join(root, name),
      defaultCopyBy: "auto" as const,
      copies: [{ path: join(root, name), kind: "checkout" as const, branch: "main" }, ...(name === "beta" ? [{ path: shared, kind: "worktree" as const, branch: "f" }] : [])],
    });
    const { reg, base } = setup({
      git: fakeGit,
      now: () => new Date(clock),
      scan: (root) => Promise.resolve({ result: { repos: [repo(root, alpha, "alpha"), repo(root, beta, "beta")], skipped: [], truncated: false }, timedOut: false }),
    });
    const id = okOf(await reg.register(dir(base, "ws"))).workspace.id;
    const keyOf = () => listOutsideCopies(db).find((c) => c.path === shared)?.repoKey;
    expect(keyOf()).toBe(beta); // the scan stores the checked key

    await reg.refreshOutsideCopies(id);
    expect(keyOf()).toBe(beta);
    expect(checks).toEqual([shared]); // alpha's claim was checked; beta's stored key needed no git call

    db.prepare("UPDATE outside_copies SET repo_key = NULL").run(); // a row stored before migration 6
    checks.length = 0;
    clock = 10_000;
    await reg.refreshOutsideCopies(id);
    expect(keyOf()).toBe(beta);
    expect(checks).toEqual([shared, shared]);
  });
});

describe("WorkspaceRegistry.shutdown", () => {
  /** A git that records each start in the marker file and then sleeps far past its own 10 s limit. */
  const slowGit = (marker: string): void => {
    const f = join(t.fakeBin, "git");
    writeFileSync(f, `#!/bin/sh\necho started >> "${marker}"\nexec sleep 30\n`);
    chmodSync(f, 0o755);
  };
  const startedCount = (marker: string): number => (existsSync(marker) ? readFileSync(marker, "utf8").split("\n").filter(Boolean).length : 0);

  it("R225: shutdown during a scan and a registration cuts their git at once, refuses new requests, and saves nothing", async () => {
    const events: ServerEvent[] = [];
    const { reg, base } = setup({ notify: (e) => events.push(e) });
    const root1 = dir(base, "ws1");
    materializeShop(root1, t.env);
    const root2 = dir(base, "ws2");
    makeGitRepo(join(root2, "one"), { "a.txt": "a" }, { env: t.env });
    const id1 = okOf(await reg.register(root1)).workspace.id;
    const repos1 = reg.repos(id1)!;
    const scannedAt1 = getWorkspace(db, id1)!.scannedAt;
    const marker = join(t.home, "git-started");
    slowGit(marker);

    const outcomes: unknown[] = [];
    const scanning = reg.scan(id1).then((r) => outcomes.push(r), (e: unknown) => outcomes.push(e));
    const registering = reg.register(root2).then((r) => outcomes.push(r), (e: unknown) => outcomes.push(e));
    expect(await waitFor(() => startedCount(marker) >= 2, 10_000, 10)).toBe(true);

    const t0 = Date.now();
    const done = reg.shutdown();
    expect(reg.remove(id1, 0, idle)).toEqual(STOPPED);
    expect(reg.setDefaultCopy(id1, repos1[0]!.key, null, idle)).toEqual(STOPPED);
    await expect(reg.scan(id1)).rejects.toBeInstanceOf(RegistryStoppedError);
    await expect(reg.register(dir(base, "ws3"))).rejects.toBeInstanceOf(RegistryStoppedError);
    await expect(reg.refreshOutsideCopies(id1)).rejects.toBeInstanceOf(RegistryStoppedError);
    await done;
    // git sleeps 30 s and its own limit is 10 s: only the abort ends it this soon.
    expect(Date.now() - t0).toBeLessThan(5000);
    await Promise.all([scanning, registering]);
    expect(outcomes).toHaveLength(2);
    for (const o of outcomes) expect(o).toBeInstanceOf(RegistryStoppedError);

    expect(reg.repos(id1)).toEqual(repos1);
    expect(getWorkspace(db, id1)!.scannedAt).toBe(scannedAt1);
    const id2 = reg.list().find((w) => w.root === root2)!.id; // committed before its first scan started
    expect(reg.repos(id2)).toEqual([]);
    expect(getWorkspace(db, id2)!.scannedAt).toBeNull();
    expect(reg.list().map((w) => w.root)).toEqual([root1, root2]);
    // R181: the cut registration's row stays committed, so it sends its one event; the cut scan sends none.
    expect(events).toEqual([wsEvent(id1), wsEvent(id2)]);
  });

  it("R225: the shutdown promise settles only after the in-flight scan and refresh end, and what ends after shutdown is not saved", async () => {
    const scanGate = gate<ScanOutcome>();
    const gitGate = gate<void>();
    let holdScan = false;
    let scanSignal: AbortSignal | undefined;
    let gitSignal: AbortSignal | undefined;
    const out = s.realDir("cfv-reg-out-");
    const wt = dir(out, "wt");
    const fakeGit = async (cwd: string, args: string[], opts: { env: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal }) => {
      gitSignal = opts.signal;
      await gitGate.promise;
      if (args[0] === "worktree") return { ok: true as const, stdout: `worktree ${wt}\nHEAD 1111\nbranch refs/heads/b\n` };
      if (!args.includes("--show-toplevel")) return { ok: true as const, stdout: "/common/repo\n" };
      return { ok: true as const, stdout: `${cwd}\n/common/repo\n` };
    };
    const events: ServerEvent[] = [];
    const { reg, base } = setup({
      scan: (root, _env, opts) => {
        if (!holdScan) return Promise.resolve(outcomeFor(root));
        scanSignal = opts?.signal;
        return scanGate.promise;
      },
      git: fakeGit,
      notify: (e) => events.push(e),
    });
    const root = dir(base, "ws");
    const id = okOf(await reg.register(root)).workspace.id;
    const repos = reg.repos(id)!;
    const outside = listOutsideCopies(db);
    const scannedAt = getWorkspace(db, id)!.scannedAt;

    holdScan = true;
    const errors: unknown[] = [];
    const scanning = reg.scan(id).catch((e: unknown) => errors.push(e));
    const refreshing = reg.refreshOutsideCopies(id).catch((e: unknown) => errors.push(e));
    const registering = reg.register(dir(base, "late")).catch((e: unknown) => errors.push(e)); // checking its path when shutdown comes
    let settled = false;
    const done = reg.shutdown().then(() => (settled = true));

    expect(scanSignal?.aborted).toBe(true);
    expect(gitSignal?.aborted).toBe(true);
    expect(reg.remove(id, 0, idle)).toEqual(STOPPED);
    expect(reg.setDefaultCopy(id, repos[0]!.key, null, idle)).toEqual(STOPPED);
    await expect(reg.scan(id)).rejects.toBeInstanceOf(RegistryStoppedError);
    await expect(reg.register(dir(base, "w2"))).rejects.toBeInstanceOf(RegistryStoppedError);
    await expect(reg.refreshOutsideCopies(id)).rejects.toBeInstanceOf(RegistryStoppedError);
    await registering;
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);

    scanGate.release(outcomeFor(root, { key: "example.com/acme/after" })); // the scan ends normally after shutdown
    await scanning;
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false); // the refresh still runs
    gitGate.release();
    await refreshing;
    await done;

    expect(errors).toHaveLength(3);
    for (const e of errors) expect(e).toBeInstanceOf(RegistryStoppedError);
    expect(reg.repos(id)).toEqual(repos);
    expect(listOutsideCopies(db)).toEqual(outside);
    expect(getWorkspace(db, id)!.scannedAt).toBe(scannedAt);
    expect(reg.list().map((w) => w.root)).toEqual([root]);
    expect(events).toEqual([wsEvent(id)]);
  });
});

describe("WorkspaceRegistry R226: the scan time limit", () => {
  it("R226: a first scan that runs out of time stores what it found and answers truncated", async () => {
    const { reg, base } = setup({ scan: (root) => Promise.resolve(outcomeFor(root, { timedOut: true })) });
    const r = okOf(await reg.register(dir(base, "ws")));
    expect(r.scan.truncated).toBe(true);
    expect(r.scan.repos).toHaveLength(1);
    expect(reg.repos(r.workspace.id)).toEqual(r.scan.repos);
  });

  it("R226: a rescan that runs out of time is ScanTimeoutError and keeps the stored repos and the owner's default copy", async () => {
    let outOfTime = false;
    // The real scan; for the rescan its clock jumps past the budget after the first read.
    const { reg, base } = setup({
      scan: (root, env, opts) => {
        if (!outOfTime) return scanWorkspace(root, env, opts);
        let reads = 0;
        return scanWorkspace(root, env, { ...opts, budgetMs: 1000, now: () => (reads++ === 0 ? 0 : 5000) });
      },
    });
    const root = dir(base, "ws");
    const shop = materializeShop(root, t.env);
    const wt = join(s.realDir("cfv-reg-out-"), "api-wt");
    git(shop.api, "worktree", "add", wt, "-b", "feature");
    const id = okOf(await reg.register(root)).workspace.id;
    const key = reg.repos(id)!.find((r) => r.defaultCopyPath === shop.api)!.key;
    expect(reg.setDefaultCopy(id, key, wt, idle).ok).toBe(true);
    const before = reg.repos(id);
    const scannedAt = getWorkspace(db, id)!.scannedAt;
    const outside = listOutsideCopies(db);

    outOfTime = true;
    await expect(reg.scan(id)).rejects.toBeInstanceOf(ScanTimeoutError);
    expect(reg.repos(id)).toEqual(before);
    expect(reg.repos(id)!.find((r) => r.key === key)).toMatchObject({ defaultCopyPath: wt, defaultCopyBy: "owner" });
    expect(getWorkspace(db, id)!.scannedAt).toBe(scannedAt);
    expect(listOutsideCopies(db)).toEqual(outside);
    expect(reg.scanning(id)).toBe(false);
  });
});

describe("WorkspaceRegistry R181: workspace events", () => {
  it("R181: register, scan save, remove and default-copy change each send one workspace event; failed requests send none", async () => {
    const events: ServerEvent[] = [];
    let outOfTime = false;
    let failWrite = false;
    const { reg, base } = setup({
      scan: (root) => Promise.resolve(outcomeFor(root, { timedOut: outOfTime })),
      writeFile: (path, text) => {
        if (failWrite) throw Object.assign(new Error("no space"), { code: "ENOSPC" });
        writeFileSync(path, text, { mode: 0o600 });
      },
      notify: (e) => events.push(e),
    });
    const root = dir(base, "ws");
    const id = okOf(await reg.register(root)).workspace.id;
    expect(events).toEqual([wsEvent(id)]);
    events.length = 0;

    const key = reg.repos(id)![0]!.key;
    expect((await reg.register(root)).ok).toBe(false);
    expect((await reg.register(join(base, "missing"))).ok).toBe(false);
    failWrite = true;
    expect((await reg.register(dir(base, "other"))).ok).toBe(false);
    expect(reg.remove(id, 0, idle).ok).toBe(false);
    failWrite = false;
    expect(await reg.scan(999)).toBeNull();
    outOfTime = true;
    await expect(reg.scan(id)).rejects.toBeInstanceOf(ScanTimeoutError);
    outOfTime = false;
    expect(reg.setDefaultCopy(id, key, "/not/a/copy", idle).ok).toBe(false);
    expect(reg.setDefaultCopy(id, "example.com/acme/none", null, idle).ok).toBe(false);
    expect(reg.setDefaultCopy(id, key, null, () => true).ok).toBe(false);
    expect(reg.remove(id, 3, idle).ok).toBe(false);
    expect(reg.remove(id, 0, () => true).ok).toBe(false);
    expect(reg.remove(999, 0, idle).ok).toBe(false);
    expect(events).toEqual([]);

    await Promise.all([reg.scan(id), reg.scan(id)]); // one shared scan, one save
    expect(events).toEqual([wsEvent(id)]);
    expect(reg.setDefaultCopy(id, key, join(root, "api"), idle).ok).toBe(true);
    expect(events).toEqual([wsEvent(id), wsEvent(id)]);
    expect(reg.setDefaultCopy(id, key, null, idle).ok).toBe(true);
    expect(events).toEqual([wsEvent(id), wsEvent(id), wsEvent(id)]);
    expect(reg.remove(id, 0, idle).ok).toBe(true);
    expect(events).toEqual([wsEvent(id), wsEvent(id), wsEvent(id), wsEvent(id)]);
  });

  it("R181: a registration whose first scan fails after the commit answers 500 and sends one event, since its row stays", async () => {
    const events: ServerEvent[] = [];
    const { reg, base } = setup({ scan: () => Promise.reject(Object.assign(new Error("scan broke"), { code: "EIO" })), notify: (e) => events.push(e) });
    const root = dir(base, "ws");
    expect(await reg.register(root)).toEqual({ ok: false, status: 500, error: "internal_error" });
    const id = reg.list().find((w) => w.root === root)!.id;
    expect(events).toEqual([wsEvent(id)]);
  });
});
