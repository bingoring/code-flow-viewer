import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { materializeShop } from "../../helpers/exampleRepos";
import {
  addDetachedWorktree,
  hasLocalBranch,
  pruneWorktrees,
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

  it("R89/R90: creates a detached worktree with -c core.hooksPath=/dev/null before worktree and removes + prunes it cleanly", async () => {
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

    // prune clears a registration whose folder was deleted behind git's back.
    const wt2 = join(base, "wt-2");
    expect(await addDetachedWorktree(repo, wt2, "main", env)).toBe(true);
    execFileSync("rm", ["-rf", wt2]);
    expect(await pruneWorktrees(repo, env)).toBe(true);
    expect(git(repo, env, "worktree", "list", "--porcelain")).not.toContain(wt2);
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
