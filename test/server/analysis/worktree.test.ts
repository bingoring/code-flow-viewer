import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { materializeShop } from "../../helpers/exampleRepos";
import {
  addDetachedWorktree,
  hasLocalBranch,
  dropGoneWorktrees,
  readRepoGitState,
  removeTempWorktree,
} from "../../../src/server/analysis/worktree";

const s = scratch();
let t: TestHome | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
  s.cleanup();
});

function setup() {
  t = makeTestHome();
  const base = s.realDir("cfv-wt-");
  const shop = materializeShop(base, t.env);
  return { env: t.env, base, repo: shop.api };
}
const git = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], { env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8" });

describe("worktree helpers", () => {
  it("R90: reads commit, branch, dirty with --no-optional-locks", async () => {
    const { env, repo } = setup();
    const head = git(repo, env, "rev-parse", "HEAD").trim();
    const clean = await readRepoGitState(repo, env);
    expect(clean).toEqual({ commit: head, branch: "main", dirty: false });

    writeFileSync(join(repo, "untracked.txt"), "x");
    expect((await readRepoGitState(repo, env))?.dirty).toBe(true);

    git(repo, env, "checkout", "-q", "--detach");
    expect(await readRepoGitState(repo, env)).toMatchObject({ commit: head, branch: null });

    expect(await readRepoGitState(join(repo, "no-such-dir"), env)).toBeNull();
    expect(await hasLocalBranch(repo, "main", env)).toBe(true);
    expect(await hasLocalBranch(repo, "nope", env)).toBe(false);
  });

  it("R90: a status listing over the output limit still reports commit and branch, as dirty", async () => {
    const { env, repo } = setup();
    // About 1.2 MiB of `?? <name>` lines, above git.ts's 1 MiB output limit.
    for (let i = 0; i < 5000; i++) writeFileSync(join(repo, `${String(i).padStart(5, "0")}${"x".repeat(235)}`), "");
    const head = git(repo, env, "rev-parse", "HEAD").trim();
    expect(await readRepoGitState(repo, env)).toEqual({ commit: head, branch: "main", dirty: true });
  });

  it("R89/R90: creates a detached worktree with -c core.hooksPath=/dev/null before worktree and removes it cleanly", async () => {
    const { env, base, repo } = setup();
    // A post-checkout hook that would leave a marker if hooks ran during `worktree add`.
    const marker = join(base, "hook-ran");
    writeFileSync(join(repo, ".git", "hooks", "post-checkout"), `#!/bin/sh\ntouch "${marker}"\n`, { mode: 0o755 });

    const wt = join(base, "wt-0");
    const added = await addDetachedWorktree(repo, wt, "main", env);
    expect(added).toBe(true);
    expect(existsSync(join(wt, ".git"))).toBe(true);
    expect(existsSync(marker)).toBe(false);
    expect(git(repo, env, "worktree", "list", "--porcelain")).toContain(wt);
    expect((await readRepoGitState(wt, env))?.branch).toBeNull();

    // A missing branch fails without throwing.
    expect(await addDetachedWorktree(repo, join(base, "wt-1"), "nope", env)).toBe(false);

    expect(await removeTempWorktree(repo, wt, env)).toBe(true);
    expect(existsSync(wt)).toBe(false);
    expect(git(repo, env, "worktree", "list", "--porcelain")).not.toContain(wt);
  });

  it("R91, R349: only the registrations under our own folder go; a worktree of the user whose folder is away for now stays usable", async () => {
    const { env, base, repo } = setup();
    const ours = join(base, "ours");
    mkdirSync(ours);
    const users = join(base, "hotfix");
    git(repo, env, "worktree", "add", "-q", "--detach", users, "main");
    writeFileSync(join(users, "staged.txt"), "x");
    git(users, env, "add", "staged.txt");
    renameSync(users, `${users}-moved`); // as when it is moved, or on a disk that is not mounted

    const gone = join(ours, "run-0");
    expect(await addDetachedWorktree(repo, gone, "main", env)).toBe(true);
    git(repo, env, "worktree", "lock", "--reason", "initializing", gone);
    const there = join(ours, "run-1");
    expect(await addDetachedWorktree(repo, there, "main", env)).toBe(true);
    const wt = join(ours, "run-2");
    expect(await addDetachedWorktree(repo, wt, "main", env)).toBe(true);
    execFileSync("rm", ["-rf", gone]);

    expect(await removeTempWorktree(repo, wt, env)).toBe(true);
    expect(await dropGoneWorktrees(repo, ours, env)).toBe(true);
    const listed = git(repo, env, "worktree", "list", "--porcelain");
    expect(listed).not.toContain("run-0");
    expect(listed).toContain("run-1"); // its folder is there
    expect(listed).not.toContain("run-2");

    renameSync(`${users}-moved`, users);
    expect(git(users, env, "status", "--porcelain")).toBe("A  staged.txt\n");
    expect(await dropGoneWorktrees(join(base, "no-repo"), ours, env)).toBe(false);
  });

  it("R91: a registration whose folder git could not remove goes with the folder", async () => {
    const { env, base, repo } = setup();
    const wt = join(base, "wt-gone");
    expect(await addDetachedWorktree(repo, wt, "main", env)).toBe(true);
    execFileSync("rm", ["-rf", wt]);
    expect(await removeTempWorktree(repo, wt, env)).toBe(true);
    expect(git(repo, env, "worktree", "list", "--porcelain")).not.toContain(wt);
  });

  it("R90: a status that fails leaves the commit and the branch known, and counts as dirty", async () => {
    const { env, repo } = setup();
    const head = git(repo, env, "rev-parse", "HEAD").trim();
    writeFileSync(join(repo, ".git", "index"), "broken");
    expect(await readRepoGitState(repo, env)).toEqual({ commit: head, branch: "main", dirty: true });
  });

  it("R103: an aborted add ends at once", async () => {
    const { env, base, repo } = setup();
    const stop = new AbortController();
    stop.abort();
    expect(await addDetachedWorktree(repo, join(base, "wt-a"), "main", env, stop.signal)).toBe(false);
    expect(git(repo, env, "worktree", "list", "--porcelain")).not.toContain("wt-a");
  });

  it("R91: removes a locked worktree registration too (double --force), not only its folder", async () => {
    const { env, base, repo } = setup();
    const wt = join(base, "wt-locked");
    expect(await addDetachedWorktree(repo, wt, "main", env)).toBe(true);
    // A `worktree add` that dies midway leaves a lock like this ("initializing").
    git(repo, env, "worktree", "lock", "--reason", "initializing", wt);
    expect(await removeTempWorktree(repo, wt, env)).toBe(true);
    expect(existsSync(wt)).toBe(false);
    expect(git(repo, env, "worktree", "list", "--porcelain")).not.toContain(wt);
  });
});
