import { describe, it, expect, afterEach, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { makeGitRepo, materializeShop } from "../../helpers/exampleRepos";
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

  describe("R410 (R-1): a registration that `git worktree add` had only begun when it was ended", () => {
    /** The files that git writes one after the other, as they are when it ends at each of them. With an empty commondir even `git branch` fails. */
    const STATES: [string, (reg: string, wt: string) => void][] = [
      ["an empty folder", (reg) => readdirSync(reg).forEach((f) => rmSync(join(reg, f), { recursive: true }))],
      ["the lock only", (reg) => readdirSync(reg).forEach((f) => f !== "locked" && rmSync(join(reg, f), { recursive: true }))],
      ["an empty gitdir", (reg) => writeFileSync(join(reg, "gitdir"), "")],
      ["no .git in the worktree", (_, wt) => rmSync(join(wt, ".git"))],
      ["an empty .git in the worktree", (_, wt) => writeFileSync(join(wt, ".git"), "")],
      ["an empty commondir", (reg) => writeFileSync(join(reg, "commondir"), "")],
      ["no commondir", (reg) => rmSync(join(reg, "commondir"))],
      ["an empty HEAD", (reg) => writeFileSync(join(reg, "HEAD"), "")],
      ["no HEAD", (reg) => rmSync(join(reg, "HEAD"))],
    ];
    /** A repo with a worktree of the user whose folder is away, one of ours that is there, and one of ours in this state. */
    async function begun(state: (reg: string, wt: string) => void) {
      const x = setup();
      const ours = join(x.base, "ours");
      mkdirSync(ours);
      const users = join(x.base, "hotfix");
      git(x.repo, x.env, "worktree", "add", "-q", "--detach", users, "main");
      renameSync(users, `${users}-moved`);
      expect(await addDetachedWorktree(x.repo, join(ours, "run-1"), "main", x.env)).toBe(true);
      const wt = join(ours, "run-0");
      expect(await addDetachedWorktree(x.repo, wt, "main", x.env)).toBe(true);
      const kept = join(x.repo, ".git", "worktrees");
      writeFileSync(join(kept, "run-0", "locked"), "initializing");
      state(join(kept, "run-0"), wt);
      return { ...x, ours, wt, registered: () => readdirSync(kept).sort() };
    }

    it.each(STATES)("%s: it goes with the worktree, and the repo works", async (_, state) => {
      const { env, repo, wt, registered } = await begun(state);
      expect(await removeTempWorktree(repo, wt, env)).toBe(true);
      expect(existsSync(wt)).toBe(false);
      expect(registered()).toEqual(["hotfix", "run-1"]);
      expect(git(repo, env, "branch", "--list", "main")).toContain("main");
      expect(git(repo, env, "worktree", "list", "--porcelain")).toContain("run-1");
    });

    it.each(STATES.slice(3))("%s: the next start removes it when its folder is gone", async (_, state) => {
      const { env, repo, ours, wt, registered } = await begun(state);
      rmSync(wt, { recursive: true });
      expect(await dropGoneWorktrees(repo, ours, env)).toBe(true);
      expect(registered()).toEqual(["hotfix", "run-1"]);
      expect(git(repo, env, "branch", "--list", "main")).toContain("main");
    });

    it("one of the user that is broken in the same way is left as it is", async () => {
      const { env, repo, ours, wt, registered } = await begun(() => {});
      writeFileSync(join(repo, ".git", "worktrees", "hotfix", "commondir"), "");
      expect(await removeTempWorktree(repo, wt, env)).toBe(true);
      expect(await dropGoneWorktrees(repo, ours, env)).toBe(true);
      expect(registered()).toEqual(["hotfix", "run-1"]);
      expect(readFileSync(join(repo, ".git", "worktrees", "hotfix", "commondir"), "utf8")).toBe("");
    });

    it("a link in place of a registration is removed, not what it leads to", async () => {
      const { env, base, repo, wt, registered } = await begun((reg) => {
        renameSync(reg, join(reg, "..", "..", "..", "..", "elsewhere"));
        symlinkSync(join(reg, "..", "..", "..", "..", "elsewhere"), reg);
      });
      writeFileSync(join(wt, ".git"), "");
      expect(await removeTempWorktree(repo, wt, env)).toBe(true);
      expect(registered()).toEqual(["hotfix", "run-1"]);
      expect(existsSync(join(base, "elsewhere", "gitdir")) || existsSync(join(repo, "..", "elsewhere", "gitdir"))).toBe(true);
    });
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
    expect(git(repo, env, "worktree", "list", "--porcelain")).not.toContain(join(base, "wt-a"));
  });

  it("R355: an add that is aborted while it writes files leaves no process, and the folder can be removed", async () => {
    const { env, base, repo } = setup();
    // The files are written by a child of `git worktree add`, which waits for this filter.
    const pids = join(base, "pids");
    writeFileSync(join(env.HOME!, ".gitconfig"), `[filter "slow"]\n\tsmudge = "echo $$ >> '${pids}'; sleep 20; cat"\n`);
    writeFileSync(join(repo, ".git", "info", "attributes"), "* filter=slow\n");
    const stop = new AbortController();
    const wt = join(base, "wt-b");
    const added = addDetachedWorktree(repo, wt, "main", env, stop.signal);
    await vi.waitFor(() => expect(existsSync(pids)).toBe(true), { timeout: 10_000, interval: 10 });
    stop.abort();
    expect(await added).toBe(false);
    for (const pid of readFileSync(pids, "utf8").trim().split("\n")) expect(() => process.kill(Number(pid), 0)).toThrow();
    expect(spawnSync("pgrep", ["-f", wt], { encoding: "utf8" }).stdout).toBe("");
    expect(await removeTempWorktree(repo, wt, env)).toBe(true);
    expect(existsSync(wt)).toBe(false);
  });

  it("R349: a folder that git refuses to remove loses its registration too", async () => {
    const { env, base, repo } = setup();
    const wt = join(base, "wt-r");
    expect(await addDetachedWorktree(repo, wt, "main", env)).toBe(true);
    // git does not take a folder without its `.git` for a worktree.
    writeFileSync(join(wt, ".git"), "nothing\n");
    expect(await removeTempWorktree(repo, wt, env)).toBe(true);
    expect(git(repo, env, "worktree", "list", "--porcelain")).not.toContain(wt);
  });

  it("R90: a temporary worktree leaves the settings of the repo as they are", async () => {
    const { env, base, repo } = setup();
    writeFileSync(join(env.HOME!, ".gitconfig"), "[worktree]\n\tuseRelativePaths = true\n");
    const before = readFileSync(join(repo, ".git", "config"), "utf8");
    const wt = join(base, "wt-s");
    expect(await addDetachedWorktree(repo, wt, "main", env)).toBe(true);
    expect(await removeTempWorktree(repo, wt, env)).toBe(true);
    expect(readFileSync(join(repo, ".git", "config"), "utf8")).toBe(before);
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

describe("R368 (R-1): commands that the settings of a repo name", () => {
  /** A repo with a branch and a filter for its files, and the file that every planted command writes to. */
  function planted(...settings: [string, string][]) {
    const { env, base } = setup();
    const repo = join(base, "planted");
    makeGitRepo(repo, { "a.txt": "one\n" }, { env });
    const ran = join(base, "ran");
    git(repo, env, "branch", "side");
    appendFileSync(join(repo, ".git", "info", "attributes"), "* filter=ev=i.l\n");
    for (const [key, value] of settings) git(repo, env, "config", "--add", key, value.replaceAll("MARK", `echo ran >> '${ran}'`));
    // A file whose times changed makes `git status` read it again, through its filter.
    const stale = (): void => utimesSync(join(repo, "a.txt"), new Date(0), new Date(0));
    return { env, base, repo, ran: () => (existsSync(ran) ? readFileSync(ran, "utf8") : ""), stale };
  }

  it.each<[string, [string, string][]]>([
    ["a program that watches files", [["core.fsmonitor", "MARK; false"]]],
    ["a filter", [["filter.ev=i.l.clean", "MARK; cat"], ["filter.ev=i.l.smudge", "MARK; cat"], ["filter.ev=i.l.required", "true"]]],
    ["a filter that goes on running", [["filter.ev=i.l.process", "MARK; false"], ["filter.ev=i.l.required", "true"]]],
    ["a hook", [["hook.a=b.c.command", "MARK"], ["hook.a=b.c.event", "post-checkout"], ["hook.a=b.c.event", "reference-transaction"], ["hook.a=b.c.enabled", "true"]]],
  ])("%s is not run", async (_, settings) => {
    const x = planted(...settings);
    x.stale();
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ branch: "main", dirty: false });
    const wt = join(x.base, "wt-r");
    expect(await addDetachedWorktree(x.repo, wt, "side", x.env)).toBe(true);
    expect(readFileSync(join(wt, "a.txt"), "utf8")).toBe(readFileSync(join(x.repo, "a.txt"), "utf8"));
    expect(await readRepoGitState(wt, x.env)).toMatchObject({ dirty: false });
    expect(await removeTempWorktree(x.repo, wt, x.env)).toBe(true);
    expect(x.ran()).toBe("");
    // The commands are ones that git runs when nothing stops them.
    x.stale();
    spawnSync("git", ["-C", x.repo, "status"], { env: x.env });
    spawnSync("git", ["-C", x.repo, "worktree", "add", "--detach", join(x.base, "wt-plain"), "side"], { env: x.env });
    expect(x.ran()).toContain("ran");
  });

  it("one in a file that the settings include is not run", async () => {
    const x = planted(["include.path", "more"]);
    writeFileSync(join(x.repo, ".git", "more"), `[filter "ev=i.l"]\n\tclean = "echo ran >> '${join(x.base, "ran")}'; cat"\n`);
    x.stale();
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ dirty: false });
    expect(x.ran()).toBe("");
  });

  it("one that the settings include for other folders only is not run: no worktree is made", async () => {
    const x = planted();
    writeFileSync(join(x.repo, ".git", "more"), `[filter "ev=i.l"]\n\tsmudge = "echo ran >> '${join(x.base, "ran")}'; cat"\n`);
    appendFileSync(join(x.repo, ".git", "config"), '[includeIf "gitdir:**/worktrees/**"]\n\tpath = more\n');
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ branch: "main", dirty: false });
    expect(await addDetachedWorktree(x.repo, join(x.base, "wt-i"), "side", x.env)).toBe(false);
    expect(x.ran()).toBe("");
    spawnSync("git", ["-C", x.repo, "worktree", "add", "--detach", join(x.base, "wt-plain"), "side"], { env: x.env });
    expect(x.ran()).toContain("ran");
  });

  it("the same in the settings of the user does not stop it", async () => {
    const x = planted();
    writeFileSync(join(x.env.HOME!, ".gitconfig"), '[includeIf "gitdir:**/nowhere/**"]\n\tpath = more\n');
    expect(await addDetachedWorktree(x.repo, join(x.base, "wt-i"), "side", x.env)).toBe(true);
  });

  it("one in the settings of one worktree is not run", async () => {
    const x = planted(["extensions.worktreeConfig", "true"]);
    git(x.repo, x.env, "config", "--worktree", "filter.ev=i.l.smudge", `echo ran >> '${join(x.base, "ran")}'; cat`);
    expect(await addDetachedWorktree(x.repo, join(x.base, "wt-w"), "side", x.env)).toBe(true);
    expect(x.ran()).toBe("");
    spawnSync("git", ["-C", x.repo, "worktree", "add", "--detach", join(x.base, "wt-plain"), "side"], { env: x.env });
    expect(x.ran()).toContain("ran");
  });

  it("a git that cannot list them, or does not turn them off when told to, is not called", async () => {
    const x = planted(["filter.ev=i.l.smudge", "MARK; cat"]);
    const real = execFileSync("/bin/sh", ["-c", "command -v git"], { env: x.env, encoding: "utf8" }).trim();
    const older = (body: string): void => {
      writeFileSync(join(t!.fakeBin, "git"), `#!/bin/sh\n${body}\nexec "${real}" "$@"\n`);
      chmodSync(join(t!.fakeBin, "git"), 0o755);
    };
    // Before git 2.31 there is no GIT_CONFIG_COUNT, and before 2.26 no --show-scope.
    for (const body of ["unset GIT_CONFIG_COUNT", 'case "$*" in *--show-scope*) exit 129;; esac']) {
      older(body);
      expect(await addDetachedWorktree(x.repo, join(x.base, "wt-o"), "side", x.env)).toBe(false);
      expect([body, x.ran()]).toEqual([body, ""]);
    }
    older("");
    expect(await addDetachedWorktree(x.repo, join(x.base, "wt-o"), "side", x.env)).toBe(true);
    expect(x.ran()).toBe("");
  });

  it("so many that no command can be started with them are a failure, not an exception", async () => {
    const x = planted();
    const names = Array.from({ length: 4000 }, (_, i) => `[filter "${String(i).padStart(60, "x")}"]\n\tclean = cat\n`);
    appendFileSync(join(x.repo, ".git", "config"), names.join(""));
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ branch: "main", dirty: true });
    expect(await addDetachedWorktree(x.repo, join(x.base, "wt-m"), "side", x.env)).toBe(false);
  });

  it("a hook in the settings of the user is not run for a temporary worktree either (R90)", async () => {
    const x = planted();
    writeFileSync(join(x.env.HOME!, ".gitconfig"), `[hook "x"]\n\tcommand = "echo ran >> '${join(x.base, "ran")}'"\n\tevent = post-checkout\n`);
    expect(await addDetachedWorktree(x.repo, join(x.base, "wt-h"), "side", x.env)).toBe(true);
    expect(x.ran()).toBe("");
    spawnSync("git", ["-C", x.repo, "worktree", "add", "--detach", join(x.base, "wt-plain"), "side"], { env: x.env });
    expect(x.ran()).toContain("ran");
  });

  it("one of a submodule is not run", async () => {
    const x = planted();
    const sub = join(x.base, "sub-source");
    mkdirSync(sub);
    git(sub, x.env, "init", "-q");
    writeFileSync(join(sub, "a.txt"), "a\n");
    git(sub, x.env, "add", ".");
    git(sub, x.env, "-c", "user.name=n", "-c", "user.email=n@example.com", "commit", "-qm", "a");
    git(x.repo, x.env, "-c", "protocol.file.allow=always", "submodule", "add", "-q", sub, "sub");
    git(x.repo, x.env, "-c", "user.name=n", "-c", "user.email=n@example.com", "commit", "-qm", "sub");
    git(join(x.repo, "sub"), x.env, "config", "filter.x.clean", `echo ran >> '${join(x.base, "ran")}'; cat`);
    appendFileSync(join(x.repo, ".git", "modules", "sub", "info", "attributes"), "* filter=x\n");
    utimesSync(join(x.repo, "sub", "a.txt"), new Date(0), new Date(0));
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ dirty: false });
    expect(x.ran()).toBe("");
  });

  it("the filters of the user stay", async () => {
    const x = planted();
    writeFileSync(join(x.env.HOME!, ".gitconfig"), `[filter "ev=i.l"]\n\tsmudge = "echo ran >> '${join(x.base, "ran")}'; cat"\n`);
    expect(await addDetachedWorktree(x.repo, join(x.base, "wt-u"), "side", x.env)).toBe(true);
    expect(x.ran()).toContain("ran");
  });

  describe("a clone without the files of its branches", () => {
    function partial() {
      const x = planted();
      git(x.repo, x.env, "config", "uploadpack.allowFilter", "true");
      const clone = join(x.base, "clone");
      git(x.base, x.env, "clone", "-q", "--no-checkout", "--filter=blob:none", `file://${x.repo}`, clone);
      return { ...x, clone };
    }

    it("does not get them for a worktree", async () => {
      const x = partial();
      expect(await addDetachedWorktree(x.clone, join(x.base, "wt-p"), "main", x.env)).toBe(false);
      expect(await removeTempWorktree(x.clone, join(x.base, "wt-p"), x.env)).toBe(true);
      expect(spawnSync("git", ["-C", x.clone, "worktree", "add", "--detach", join(x.base, "wt-q"), "main"], { env: x.env }).status).toBe(0);
    });

    it("one that has them gets its worktree", async () => {
      const x = partial();
      git(x.clone, x.env, "checkout", "-q", "main");
      expect(await addDetachedWorktree(x.clone, join(x.base, "wt-p"), "main", x.env)).toBe(true);
      expect(existsSync(join(x.base, "wt-p", "a.txt"))).toBe(true);
    });

    it.each([["core.sshCommand"], ["remote.origin.uploadpack"], ["remote.origin.url"]])("does not run the program that %s of the clone names", async (key) => {
      const x = partial();
      const mark = `echo ran >> '${join(x.base, "ran")}'`;
      if (key === "core.sshCommand") git(x.clone, x.env, "config", "remote.origin.url", "ssh://nowhere.example.com/x");
      if (key === "remote.origin.url") git(x.clone, x.env, "config", "protocol.ext.allow", "always");
      git(x.clone, x.env, "config", key, key === "remote.origin.url" ? `ext::sh -c echo% ran% >>${join(x.base, "ran")}` : `${mark}; false`);
      expect(await addDetachedWorktree(x.clone, join(x.base, "wt-p"), "main", x.env)).toBe(false);
      expect(x.ran()).toBe("");
      spawnSync("git", ["-C", x.clone, "worktree", "add", "--detach", join(x.base, "wt-q"), "main"], { env: x.env });
      expect(x.ran()).toContain("ran");
    });
  });
});
