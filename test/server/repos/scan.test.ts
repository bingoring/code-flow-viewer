import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { scratch } from "../../helpers/scratch";
import { makeGitRepo, materializeShop } from "../../helpers/exampleRepos";
import { chooseDefaultCopy, scanWorkspace } from "../../../src/server/repos/scan";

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
    const r = await scanWorkspace(root, t.env);
    expect(r.repos.map((x) => x.displayName).sort()).toEqual(["example-api", "example-web", "example-worker"]);
    expect(r.repos.every((x) => x.key.startsWith("root:"))).toBe(true);
    expect(r.truncated).toBe(false);
  });

  it("R53: a linked worktree outside the workspace joins its repo as a worktree copy", async () => {
    const { root, outside } = setup();
    const shop = materializeShop(root, t.env);
    git(shop.api, "worktree", "add", join(outside, "api-wt"), "-b", "feature");
    const r = await scanWorkspace(root, t.env);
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
    const api = (await scanWorkspace(root, t.env)).repos.find((x) => x.copies.some((c) => c.path === shop.api))!;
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
    const r = await scanWorkspace(root, t.env);
    expect(r.repos).toHaveLength(3);
    expect(r.repos.find((x) => x.copies.some((c) => c.path === shop.api))!.copies).toHaveLength(2);
  });

  it("R52: dot folders, node_modules, symlinks and repos deeper than 4 are not found", async () => {
    const { root } = setup();
    repo(join(root, "r0"));
    repo(join(root, ".hidden", "r"));
    repo(join(root, "node_modules", "r"));
    symlinkSync(join(root, "r0"), join(root, "link"));
    repo(join(root, "a", "b", "c", "d", "r"));
    repo(join(root, "a", "b", "c", "r"));
    const r = await scanWorkspace(root, t.env);
    expect(r.repos.flatMap((x) => x.copies.map((c) => c.path)).sort()).toEqual(
      [join(root, "r0"), join(root, "a", "b", "c", "r")].sort(),
    );
  });

  it("R52: maxDirs stops the walk with truncated true", async () => {
    const { root } = setup();
    for (const n of ["a", "b", "c", "d"]) mkdirSync(join(root, n));
    const r = await scanWorkspace(root, t.env, { maxDirs: 3 });
    expect(r.truncated).toBe(true);
    expect((await scanWorkspace(root, t.env)).truncated).toBe(false);
  });

  it("R51: a repo without commits is skipped as no_commits", async () => {
    const { root } = setup();
    mkdirSync(join(root, "empty"));
    git(join(root, "empty"), "init", "-q", "-b", "main");
    const r = await scanWorkspace(root, t.env);
    expect(r.repos).toEqual([]);
    expect(r.skipped).toEqual([{ path: join(root, "empty"), reason: "no_commits" }]);
  });

  it("R53: a repo made with --separate-git-dir (.git is a file) is a checkout, not a worktree", async () => {
    const { root, outside } = setup();
    mkdirSync(join(root, "sep"));
    git(root, "init", "-q", "-b", "main", "--separate-git-dir", join(outside, "sep.git"), join(root, "sep"));
    git(join(root, "sep"), "-c", "user.name=E", "-c", "user.email=e@example.com", "commit", "-q", "--allow-empty", "-m", "x");
    const r = await scanWorkspace(root, t.env);
    const sep = r.repos.find((x) => x.copies.some((c) => c.path === join(root, "sep")))!;
    expect(sep.copies).toEqual([{ path: join(root, "sep"), kind: "checkout", branch: expect.any(String) }]);
  });

  it("R55: a folder named like the remote repo wins over a shorter path", async () => {
    const { root } = setup();
    const origin = "https://github.com/acme/example-api.git";
    repo(join(root, "x", "example-api"), origin);
    repo(join(root, "ab"), origin);
    repo(join(root, "example-api-2"), origin);
    const r = await scanWorkspace(root, t.env);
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
    const owned = await scanWorkspace(root, t.env, { ownerDefaults: new Map([[key, join(root, "other", "deep")]]) });
    expect(owned.repos[0]!.defaultCopyPath).toBe(join(root, "other", "deep"));
    expect(owned.repos[0]!.defaultCopyBy).toBe("owner");
    const gone = await scanWorkspace(root, t.env, { ownerDefaults: new Map([[key, join(root, "vanished")]]) });
    expect(gone.repos[0]!.defaultCopyPath).toBe(join(root, "example-api"));
    expect(gone.repos[0]!.defaultCopyBy).toBe("auto");
  });
});
