import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { scratch } from "../../helpers/scratch";
import { makeGitRepo, materializeShop } from "../../helpers/exampleRepos";
import { chooseDefaultCopy, parseWorktreeList, scanWorkspace } from "../../../src/server/repos/scan";

let t: TestHome;
const s = scratch();
afterEach(() => { t?.cleanup(); s.cleanup(); });
const setup = (): { root: string; outside: string } => {
  t = makeTestHome();
  return { root: s.realDir("cfv-scan-"), outside: s.realDir("cfv-scan-out-") };
};
const git = (cwd: string, ...a: string[]): string =>
  execFileSync("git", a, { cwd, env: { ...t.env, GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8" });
const repo = (dir: string, origin?: string): void => makeGitRepo(dir, { "a.txt": dir }, { env: t.env, origin });

describe("scanWorkspace", () => {
  it("R52/R54: the shop repos are three root-key repos named after their folders", async () => {
    const { root } = setup();
    materializeShop(root, t.env);
    const r = (await scanWorkspace(root, t.env)).result;
    expect(r.repos.map((x) => x.displayName).sort()).toEqual(["example-api", "example-web", "example-worker"]);
    expect(r.repos.every((x) => x.key.startsWith("root:"))).toBe(true);
    expect(r.truncated).toBe(false);
  });

  it("R53: a linked worktree outside the workspace joins its repo as a worktree copy", async () => {
    const { root, outside } = setup();
    const shop = materializeShop(root, t.env);
    git(shop.api, "worktree", "add", join(outside, "api-wt"), "-b", "feature");
    const r = (await scanWorkspace(root, t.env)).result;
    const api = r.repos.find((x) => x.copies.some((c) => c.path === shop.api))!;
    expect(api.displayName).toBe("example-api");
    expect(api.defaultCopyPath).toBe(shop.api);
    expect(api.copies).toEqual([
      { path: shop.api, kind: "checkout", branch: "main" },
      { path: realpathSync(join(outside, "api-wt")), kind: "worktree", branch: "feature" },
    ]);
  });

  it("R55: an outside worktree with a shorter path does not become the default copy", async () => {
    const { root, outside } = setup();
    const shop = materializeShop(root, t.env);
    git(shop.api, "worktree", "add", join(outside, "w"), "-b", "feature");
    const api = (await scanWorkspace(root, t.env)).result.repos.find((x) => x.copies.some((c) => c.path === shop.api))!;
    expect(api.defaultCopyPath).toBe(shop.api);
    expect(api.defaultCopyBy).toBe("auto");
  });

  it("R55: outside copies are candidates only when no copy is inside the root", () => {
    const c = (...p: string[]) => p.map((path) => ({ path }));
    expect(chooseDefaultCopy("root:abc", c("/o/zz", "/o/a"), { root: "/w" }).path).toBe("/o/a");
  });

  it("R53: a linked worktree inside the workspace is not counted twice", async () => {
    const { root } = setup();
    const shop = materializeShop(root, t.env);
    git(shop.api, "worktree", "add", join(root, "api-wt"), "-b", "feature");
    const r = (await scanWorkspace(root, t.env)).result;
    expect(r.repos).toHaveLength(3);
    expect(r.repos.find((x) => x.copies.some((c) => c.path === shop.api))!.copies).toHaveLength(2);
  });

  it("R53: a deleted worktree's folder reused by another repo is not a copy; inside the root it is its own repo", async () => {
    const { root, outside } = setup();
    const a = join(root, "a");
    repo(a);
    const inside = join(root, "x", "b"); // deeper than a, so a and its worktree list come first in the walk
    const out = join(outside, "c");
    git(a, "worktree", "add", inside, "-b", "f1");
    git(a, "worktree", "add", out, "-b", "f2");
    for (const p of [inside, out]) {
      rmSync(p, { recursive: true, force: true });
      repo(p);
    }
    const listed = git(a, "worktree", "list", "--porcelain");
    expect(listed).toContain(`worktree ${inside}\n`); // git still lists both entries (not prunable)
    expect(listed).toContain(`worktree ${out}\n`);
    const r = (await scanWorkspace(root, t.env)).result;
    expect(r.repos.map((x) => [x.displayName, x.copies.map((c) => [c.path, c.kind])])).toEqual([
      ["a", [[a, "checkout"]]],
      ["b", [[inside, "checkout"]]],
    ]);
    expect(r.skipped).toEqual([]);
  });

  it("R53: parseWorktreeList leaves out bare and prunable entries", () => {
    const out = [
      "worktree /r/main\nHEAD 1111\nbranch refs/heads/main\n",
      "worktree /r/bare.git\nbare\n",
      "worktree /r/gone\nHEAD 2222\ndetached\nprunable gitdir file points to non-existent location\n",
      "worktree /r/gone2\nHEAD 3333\nbranch refs/heads/x\nprunable\n",
      "worktree /r/live\nHEAD 4444\nbranch refs/heads/y\nlocked in use\n",
    ].join("\n");
    expect(parseWorktreeList(out)).toEqual(["/r/main", "/r/live"]);
    expect(parseWorktreeList("")).toEqual([]);
  });

  it("R53: a folder whose top level is a parent repo is skipped as not_toplevel; a broken .git file is git_failed", async () => {
    const { root: base } = setup();
    const outer = join(base, "outer");
    mkdirSync(outer);
    git(outer, "init", "-q", "-b", "main");
    const root = join(outer, "ws");
    mkdirSync(join(root, "z", ".git"), { recursive: true }); // not a git dir: git finds the outer repo
    mkdirSync(join(root, "y"), { recursive: true });
    writeFileSync(join(root, "y", ".git"), "nonsense"); // invalid gitfile format
    const r = (await scanWorkspace(root, t.env)).result;
    expect(r.repos).toEqual([]);
    expect([...r.skipped].sort((p, q) => (p.path < q.path ? -1 : 1))).toEqual([
      { path: join(root, "y"), reason: "git_failed" },
      { path: join(root, "z"), reason: "not_toplevel" },
    ]);
  });

  it("R52: dot folders, node_modules, symlinks and repos deeper than 4 are not found", async () => {
    const { root } = setup();
    repo(join(root, "r0"));
    repo(join(root, ".hidden", "r"));
    repo(join(root, "node_modules", "r"));
    symlinkSync(join(root, "r0"), join(root, "link"));
    repo(join(root, "a", "b", "c", "d", "r"));
    repo(join(root, "a", "b", "c", "r"));
    const r = (await scanWorkspace(root, t.env)).result;
    expect(r.repos.flatMap((x) => x.copies.map((c) => c.path)).sort()).toEqual(
      [join(root, "r0"), join(root, "a", "b", "c", "r")].sort(),
    );
  });

  it("R52: maxDirs stops the walk with truncated true", async () => {
    const { root } = setup();
    for (const n of ["a", "b", "c", "d"]) mkdirSync(join(root, n));
    const r = (await scanWorkspace(root, t.env, { maxDirs: 3 })).result;
    expect(r.truncated).toBe(true);
    expect((await scanWorkspace(root, t.env)).result.truncated).toBe(false);
  });

  it("R378: a worktree beside its repo that git fails on is told once, and as kept when it is a copy all the same", async () => {
    const { root } = setup();
    const a = join(root, "a");
    repo(a);
    const wt = join(root, "a-wt");
    git(a, "worktree", "add", wt, "-b", "f");
    const real = execFileSync("/bin/sh", ["-c", "command -v git"], { env: t.env, encoding: "utf8" }).trim();
    /** git fails on the worktree the first `times` times it is asked for its top level. */
    const scan = async (times: number) => {
      const asked = join(t.home, "asked");
      rmSync(asked, { force: true });
      writeFileSync(join(t.fakeBin, "git"), `#!/bin/sh\ncase "$*" in *"-C ${wt} "*--show-toplevel*) echo x >> "${asked}"; [ $(wc -l < "${asked}") -le ${times} ] && exit 128;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
      const { repos, skipped, kept } = (await scanWorkspace(root, t.env)).result;
      return { copies: repos.flatMap((r) => r.copies.map((c) => c.path)), skipped, kept };
    };
    const told = [{ path: wt, reason: "git_failed" }];
    expect(await scan(9)).toEqual({ copies: [a], skipped: told, kept: undefined });
    expect(await scan(1)).toEqual({ copies: [a, wt], skipped: [], kept: told });
    expect(await scan(0)).toEqual({ copies: [a, wt], skipped: [], kept: undefined });
  });

  it("R378: a worktree without a commit that the walk comes to before its repo is a copy, and no folder that was left out", async () => {
    const { root } = setup();
    repo(join(root, "b"));
    git(join(root, "b"), "worktree", "add", join(root, "a-wt"), "-b", "f");
    git(join(root, "a-wt"), "checkout", "-q", "--orphan", "empty");
    const { repos, skipped, kept } = (await scanWorkspace(root, t.env)).result;
    expect([repos.map((r) => r.copies.length), skipped, kept]).toEqual([[2], [], undefined]);
  });

  it("R51: a repo without commits is skipped as no_commits", async () => {
    const { root } = setup();
    mkdirSync(join(root, "empty"));
    git(join(root, "empty"), "init", "-q", "-b", "main");
    const r = (await scanWorkspace(root, t.env)).result;
    expect(r.repos).toEqual([]);
    expect(r.skipped).toEqual([{ path: join(root, "empty"), reason: "no_commits" }]);
  });

  it("R53: a repo made with --separate-git-dir (.git is a file) is a checkout, not a worktree", async () => {
    const { root, outside } = setup();
    mkdirSync(join(root, "sep"));
    git(root, "init", "-q", "-b", "main", "--separate-git-dir", join(outside, "sep.git"), join(root, "sep"));
    git(join(root, "sep"), "-c", "user.name=E", "-c", "user.email=e@example.com", "commit", "-q", "--allow-empty", "-m", "x");
    const r = (await scanWorkspace(root, t.env)).result;
    const sep = r.repos.find((x) => x.copies.some((c) => c.path === join(root, "sep")))!;
    expect(sep.copies).toEqual([{ path: join(root, "sep"), kind: "checkout", branch: expect.any(String) }]);
    expect(r.skipped).toEqual([]);
  });

  it("R55: a folder named like the remote repo wins over a shorter path", async () => {
    const { root } = setup();
    const origin = "https://github.com/acme/example-api.git";
    repo(join(root, "x", "example-api"), origin);
    repo(join(root, "ab"), origin);
    repo(join(root, "example-api-2"), origin);
    const r = (await scanWorkspace(root, t.env)).result;
    expect(r.repos).toHaveLength(1);
    expect(r.repos[0]!.key).toBe("github.com/acme/example-api");
    expect(r.repos[0]!.displayName).toBe("example-api");
    expect(r.repos[0]!.defaultCopyPath).toBe(join(root, "x", "example-api"));
    expect(r.repos[0]!.defaultCopyBy).toBe("auto");
  });

  it("R55: without a name match the shortest path wins, then lexicographic order", () => {
    const c = (...p: string[]) => p.map((path) => ({ path }));
    expect(chooseDefaultCopy("root:abc", c("/w/long/dir", "/w/b", "/w/a"), { root: "/w" })).toEqual({ path: "/w/a", by: "auto" });
    expect(chooseDefaultCopy("github.com/acme/zzz", c("/w/long/dir", "/w/b"), { root: "/w" })).toEqual({ path: "/w/b", by: "auto" });
  });

  it("R55: an owner choice that still exists wins with defaultCopyBy owner; a vanished one falls back to auto", async () => {
    const { root } = setup();
    const origin = "https://github.com/acme/example-api.git";
    repo(join(root, "example-api"), origin);
    repo(join(root, "other", "deep"), origin);
    const key = "github.com/acme/example-api";
    const owned = (await scanWorkspace(root, t.env, { ownerDefaults: new Map([[key, join(root, "other", "deep")]]) })).result;
    expect(owned.repos[0]!.defaultCopyPath).toBe(join(root, "other", "deep"));
    expect(owned.repos[0]!.defaultCopyBy).toBe("owner");
    const gone = (await scanWorkspace(root, t.env, { ownerDefaults: new Map([[key, join(root, "vanished")]]) })).result;
    expect(gone.repos[0]!.defaultCopyPath).toBe(join(root, "example-api"));
    expect(gone.repos[0]!.defaultCopyBy).toBe("auto");
  });
});

describe("scanWorkspace budget and signal (R225, R226)", () => {
  const slowGit = (): void => {
    const f = join(t.fakeBin, "git");
    writeFileSync(f, "#!/bin/sh\nexec sleep 5\n");
    chmodSync(f, 0o755);
  };
  it("R226: an exhausted budget stops before the remaining candidates with truncated and timedOut", async () => {
    const { root } = setup();
    materializeShop(root, t.env);
    let calls = 0;
    const out = await scanWorkspace(root, t.env, { budgetMs: 1000, now: () => (calls++ === 0 ? 0 : 5000) });
    expect(out.timedOut).toBe(true);
    expect(out.result.truncated).toBe(true);
    expect(out.result.repos).toEqual([]);
  });
  it("R226: a git call is limited by the time left", async () => {
    const { root } = setup();
    materializeShop(root, t.env);
    slowGit();
    const t0 = Date.now();
    const out = await scanWorkspace(root, t.env, { budgetMs: 300, now: () => 0 });
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(out.result.skipped.length).toBeGreaterThan(0);
  });
  it("R226: finishing within the budget is not timed out", async () => {
    const { root } = setup();
    materializeShop(root, t.env);
    const out = await scanWorkspace(root, t.env);
    expect(out.timedOut).toBe(false);
    expect(out.result.repos).toHaveLength(3);
  });
  it("R225: aborting during the scan throws AbortError, even inside repoKeyAt", async () => {
    const { root } = setup();
    materializeShop(root, t.env);
    slowGit();
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    await expect(scanWorkspace(root, t.env, { signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
  it("R225: an abort during repoKeyAt throws AbortError instead of skipping git_failed", async () => {
    const { root } = setup();
    repo(join(root, "one"));
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const f = join(t.fakeBin, "git");
    writeFileSync(f, `#!/bin/sh\ncase "$*" in\n*"config --get"*) exec sleep 5;;\n*) exec "${real}" "$@";;\nesac\n`);
    chmodSync(f, 0o755);
    const ac = new AbortController();
    const t0 = Date.now();
    setTimeout(() => ac.abort(), 300);
    await expect(scanWorkspace(root, t.env, { signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - t0).toBeLessThan(3000);
  });
  it("R226: a git call cut off by the budget makes the scan timedOut and truncated", async () => {
    const { root } = setup();
    repo(join(root, "one"));
    slowGit();
    const out = await scanWorkspace(root, t.env, { budgetMs: 300 });
    expect(out.timedOut).toBe(true);
    expect(out.result.truncated).toBe(true);
  });
  it("R225: an already aborted signal throws AbortError", async () => {
    const { root } = setup();
    materializeShop(root, t.env);
    const ac = new AbortController();
    ac.abort();
    await expect(scanWorkspace(root, t.env, { signal: ac.signal })).rejects.toMatchObject({ name: "AbortError" });
  });
});
