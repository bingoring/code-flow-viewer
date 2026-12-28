import { describe, it, expect, afterEach, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { makeGitRepo, materializeShop } from "../../helpers/exampleRepos";
import {
  commonGitDirAt,
  dropGoneWorktrees,
  hasLocalBranch,
  makeTempCopy,
  readRepoGitState,
  removeTempCopy,
  removeTree,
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

/** Every file and folder below `dir` with its mode and content: the same text means that nothing changed. */
function contentsOf(dir: string): string {
  const out: string[] = [];
  const walk = (at: string): void => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name);
      const st = lstatSync(path);
      out.push(`${path} ${st.mode} ${st.isFile() ? `${st.mtimeMs} ${createHash("sha1").update(readFileSync(path)).digest("hex")}` : ""}`);
      if (st.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return out.join("\n");
}
/** A git in front of the real one: a shell script whose last act is to call it. */
function wrapGit(env: NodeJS.ProcessEnv, body: string): void {
  rmSync(join(t!.fakeBin, "git"), { force: true });
  const real = execFileSync("/bin/sh", ["-c", "command -v git"], { env, encoding: "utf8" }).trim();
  writeFileSync(join(t!.fakeBin, "git"), `#!/bin/sh\n${body}\nexec "${real}" "$@"\n`);
  chmodSync(join(t!.fakeBin, "git"), 0o755);
}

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

  it("R90: a status that fails leaves the commit and the branch known, and counts as dirty", async () => {
    const { env, repo } = setup();
    const head = git(repo, env, "rev-parse", "HEAD").trim();
    writeFileSync(join(repo, ".git", "index"), "broken");
    expect(await readRepoGitState(repo, env)).toEqual({ commit: head, branch: "main", dirty: true });
  });

  it("R90: a file that git does not know counts as a change, also when the settings leave such files out", async () => {
    const { env, repo } = setup();
    git(repo, env, "config", "status.showUntrackedFiles", "no");
    expect(await readRepoGitState(repo, env)).toMatchObject({ dirty: false });
    writeFileSync(join(repo, "untracked.txt"), "x");
    expect(await readRepoGitState(repo, env)).toMatchObject({ dirty: true });
  });

  it("R410: the shared git folder of a repo, also asked from a worktree of it; null when git fails", async () => {
    const { env, base, repo } = setup();
    const wt = join(base, "linked");
    git(repo, env, "worktree", "add", "-q", "--detach", wt, "main");
    expect(await commonGitDirAt(repo, env)).toBe(join(repo, ".git"));
    expect(await commonGitDirAt(wt, env)).toBe(join(repo, ".git"));
    expect(await commonGitDirAt(join(base, "nowhere"), env)).toBeNull();
  });

  it("R387: a tree goes as with rm -rf, links not followed", async () => {
    const { base } = setup();
    const at = join(base, "tree");
    mkdirSync(join(at, "a", "b"), { recursive: true });
    writeFileSync(join(at, "a", "b", "f"), "");
    mkdirSync(join(base, "kept"));
    writeFileSync(join(base, "kept", "f"), "");
    symlinkSync(join(base, "kept"), join(at, "a", "link"));
    await removeTree(at);
    await removeTree(at); // gone already
    expect([existsSync(at), existsSync(join(base, "kept", "f"))]).toEqual([false, true]);
  });

  it("R387: what cannot be removed from a tree is told, and the rest of it goes, as with rm -rf", async () => {
    const { base } = setup();
    const at = join(base, "tree");
    for (const name of ["a", "b", "c"]) {
      mkdirSync(join(at, name, "in"), { recursive: true });
      writeFileSync(join(at, name, "in", "f"), "");
    }
    for (const name of ["a", "b"]) chmodSync(join(at, name, "in"), 0o500);
    await expect(removeTree(at)).rejects.toMatchObject({ code: "EACCES" });
    expect(readdirSync(at).sort()).toEqual(["a", "b"]);
    for (const name of ["a", "b"]) chmodSync(join(at, name, "in"), 0o700);
    await removeTree(at);
    expect(existsSync(at)).toBe(false);
  });
});

describe("R89, R411 (R-1): a temporary copy", () => {
  it("has the files of the branch and its commit, and the repo of the user stays as it is", async () => {
    const { env, base, repo } = setup();
    git(repo, env, "checkout", "-q", "-b", "side");
    writeFileSync(join(repo, "only-side.txt"), "side\r\n");
    writeFileSync(join(repo, "run.sh"), "#!/bin/sh\n", { mode: 0o755 });
    git(repo, env, "add", ".");
    git(repo, env, "-c", "user.name=n", "-c", "user.email=n@example.com", "commit", "-qm", "side");
    const commit = git(repo, env, "rev-parse", "HEAD").trim();
    git(repo, env, "checkout", "-q", "main");
    writeFileSync(join(repo, "staged.txt"), "x");
    git(repo, env, "add", "staged.txt");
    const before = contentsOf(repo);
    const dir = join(base, "copy-0");
    expect(await makeTempCopy(repo, dir, "refs/heads/side", env)).toBe(commit);
    expect(readFileSync(join(dir, "only-side.txt"), "utf8")).toBe("side\r\n");
    expect(statSync(join(dir, "run.sh")).mode & 0o111).toBe(0o111);
    expect(existsSync(join(dir, "staged.txt"))).toBe(false);
    expect(await readRepoGitState(dir, env)).toEqual({ commit, branch: null, dirty: false });
    expect(await removeTempCopy(dir)).toBe(true);
    expect(existsSync(dir)).toBe(false);
    expect(contentsOf(repo)).toBe(before);
  });

  it("no branch of that name, or a folder that is there already, is a failure and no exception", async () => {
    const { env, base, repo } = setup();
    expect(await makeTempCopy(repo, join(base, "copy-1"), "refs/heads/nope", env)).toBeNull();
    expect(await makeTempCopy(repo, join(base, "copy-1"), "refs/heads/main..main", env)).toBeNull();
    expect(existsSync(join(base, "copy-1"))).toBe(false);
    mkdirSync(join(base, "copy-2"));
    writeFileSync(join(base, "copy-2", "mine"), "");
    expect(await makeTempCopy(repo, join(base, "copy-2"), "refs/heads/main", env)).toBeNull();
    expect(readdirSync(join(base, "copy-2"))).toEqual(["mine"]);
    expect(await makeTempCopy(join(base, "no-repo"), join(base, "copy-3"), "refs/heads/main", env)).toBeNull();
  });

  it.each<[string, (x: { env: NodeJS.ProcessEnv; base: string; repo: string }) => string]>([
    ["a worktree of the user", ({ env, base, repo }) => (git(repo, env, "worktree", "add", "-q", "--detach", join(base, "linked"), "main"), join(base, "linked"))],
    ["a repo whose git folder lies elsewhere", ({ env, base, repo }) => (git(base, env, "clone", "-q", "--separate-git-dir", join(base, "kept.git"), repo, join(base, "apart")), join(base, "apart"))],
    ["a clone that reads the objects of another repo", ({ env, base, repo }) => (git(base, env, "clone", "-q", "--shared", repo, join(base, "shared")), join(base, "shared"))],
    ["a shallow clone", ({ env, base, repo }) => {
      git(repo, env, "-c", "user.name=n", "-c", "user.email=n@example.com", "commit", "-q", "--allow-empty", "-m", "second");
      git(base, env, "clone", "-q", "--depth", "1", `file://${repo}`, join(base, "shallow"));
      return join(base, "shallow");
    }],
    ["a repo with refs in a reftable", ({ env, base, repo }) => (git(base, env, "clone", "-q", "--ref-format=reftable", repo, join(base, "tables")), join(base, "tables"))],
    ["a repo of SHA-256", ({ env, base }) => {
      const at = join(base, "sha256");
      git(base, env, "init", "-q", "-b", "main", "--object-format=sha256", at);
      writeFileSync(join(at, "a.txt"), "a");
      git(at, env, "add", ".");
      git(at, env, "-c", "user.name=n", "-c", "user.email=n@example.com", "commit", "-qm", "a");
      return at;
    }],
  ])("is made of %s", async (_, make) => {
    const x = setup();
    const from = make(x);
    const files = git(from, x.env, "ls-tree", "-r", "--name-only", "main").trim().split("\n");
    const before = contentsOf(from);
    const dir = join(x.base, "copy");
    expect(await makeTempCopy(from, dir, "refs/heads/main", x.env)).toBe(git(from, x.env, "rev-parse", "main").trim());
    expect(files.filter((p) => !existsSync(join(dir, p)))).toEqual([]);
    expect(contentsOf(from)).toBe(before);
  });

  /** Commits `files` on a new branch "side" without writing them to the disk, which may not take all of their names. */
  function commitAsNamed({ env, base, repo }: { env: NodeJS.ProcessEnv; base: string; repo: string }, files: [string, string][]): string {
    for (const [name, text] of files) {
      writeFileSync(join(base, "blob"), text);
      const blob = git(repo, env, "hash-object", "-w", "--no-filters", join(base, "blob")).trim();
      git(repo, env, "-c", "core.ignorecase=false", "-c", "core.precomposeunicode=false", "update-index", "--add", "--cacheinfo", `100644,${blob},${name}`);
    }
    const commit = git(repo, env, "-c", "user.name=n", "-c", "user.email=n@example.com", "commit-tree", git(repo, env, "write-tree").trim(), "-p", "main", "-m", "side").trim();
    git(repo, env, "branch", "side", commit);
    return commit;
  }

  it.each<[string, string, string]>([
    ["two files whose names differ in case", "src/Orders.ts", "src/orders.ts"],
    ["two files whose names are the same in another form of Unicode", "src/가.ts".normalize("NFC"), "src/가.ts".normalize("NFD")],
    ["a file and a folder whose names differ in case", "src/basket", "src/Basket/a.ts"],
  ])("of a commit with %s, it is a failure on a disk that takes them for one", async (_, first, second) => {
    const x = setup();
    const commit = commitAsNamed(x, [[first, "export function createOrder() {}\n"], [second, "export function cancelOrder() {}\n"]]);
    const nameIn = (path: string): string => join(x.base, path.split("/")[1]!);
    writeFileSync(nameIn(first), "");
    const same = existsSync(nameIn(second));
    expect(await makeTempCopy(x.repo, join(x.base, "copy"), "refs/heads/side", x.env)).toBe(same ? null : commit);
  });

  it("has files whose line ends are not as .gitattributes wants them, and a submodule as an empty folder", async () => {
    const x = setup();
    const commit = commitAsNamed(x, [[".gitattributes", "*.bat text eol=crlf\n"], ["run.bat", "a\r\nb\r\n"], ["한글 이름.txt", "x"]]);
    const sub = git(x.repo, x.env, "rev-parse", "main").trim();
    git(x.repo, x.env, "update-index", "--add", "--cacheinfo", `160000,${sub},lib/sub`);
    const tree = git(x.repo, x.env, "write-tree").trim();
    const withSub = git(x.repo, x.env, "-c", "user.name=n", "-c", "user.email=n@example.com", "commit-tree", tree, "-p", commit, "-m", "sub").trim();
    git(x.repo, x.env, "branch", "-f", "side", withSub);
    const dir = join(x.base, "copy");
    expect(await makeTempCopy(x.repo, dir, "refs/heads/side", x.env)).toBe(withSub);
    expect([readFileSync(join(dir, "run.bat"), "utf8"), readdirSync(join(dir, "lib", "sub"))]).toEqual(["a\r\nb\r\n", []]);
  });

  it("is made by a git that makes repos of SHA-256 when it is not told otherwise", async () => {
    const { env, base, repo } = setup();
    wrapGit(env, 'export GIT_DEFAULT_HASH="${GIT_DEFAULT_HASH:-sha256}"');
    expect(await makeTempCopy(repo, join(base, "copy"), "refs/heads/main", env)).toBe(git(repo, env, "rev-parse", "main").trim());
  });

  it("is not made of a repo in a folder with a line break in its name, which the list of object folders cannot hold", async () => {
    const { env, base } = setup();
    const repo = join(base, "two\nlines");
    makeGitRepo(repo, { "a.txt": "a" }, { env });
    expect(await makeTempCopy(repo, join(base, "copy"), "refs/heads/main", env)).toBeNull();
    expect(existsSync(join(base, "copy"))).toBe(false);
  });

  it("in a folder that lies in another repo, it is its own: neither that repo nor its settings have a part in it", async () => {
    const { env, base, repo } = setup();
    const outer = join(base, "outer");
    makeGitRepo(outer, { "o.txt": "o\n" }, { env });
    git(outer, env, "config", "core.autocrlf", "true");
    const before = contentsOf(join(outer, ".git"));
    const dir = join(outer, "copy");
    expect(await makeTempCopy(repo, dir, "refs/heads/main", env)).not.toBeNull();
    expect(git(dir, env, "rev-parse", "--show-toplevel").trim()).toBe(dir);
    const path = git(repo, env, "ls-tree", "-r", "--name-only", "main").trim().split("\n")[0]!;
    expect(readFileSync(join(dir, path), "utf8")).not.toContain("\r");
    // Also when no repo came to be in the folder: git then looks for no other one, which would lose what is not committed.
    writeFileSync(join(outer, "o.txt"), "not committed\n");
    wrapGit(env, 'case "$*" in *" init "*) exit 0;; esac');
    expect(await makeTempCopy(outer, join(outer, "copy-2"), "refs/heads/main", env)).toBeNull();
    rmSync(join(t!.fakeBin, "git"));
    expect(readFileSync(join(outer, "o.txt"), "utf8")).toBe("not committed\n");
    expect(contentsOf(join(outer, ".git"))).toBe(before);
  });

  it("R103, R355: an abort starts nothing more, ends what runs, and the folder can be removed", async () => {
    const { env, base, repo } = setup();
    const before = contentsOf(repo);
    expect(await makeTempCopy(repo, join(base, "copy-a"), "refs/heads/main", env, AbortSignal.abort())).toBeNull();
    expect(existsSync(join(base, "copy-a"))).toBe(false);
    const pids = join(base, "pids");
    wrapGit(env, `case "$*" in *" checkout "*) echo $$ >> '${pids}'; sleep 20 & echo $! >> '${pids}'; wait;; esac`);
    const stop = new AbortController();
    const dir = join(base, "copy-b");
    const made = makeTempCopy(repo, dir, "refs/heads/main", env, stop.signal);
    await vi.waitFor(() => expect(readFileSync(pids, "utf8").trim().split("\n")).toHaveLength(2), { timeout: 10_000, interval: 10 });
    stop.abort();
    expect(await made).toBeNull();
    for (const pid of readFileSync(pids, "utf8").trim().split("\n")) expect(() => process.kill(Number(pid), 0)).toThrow();
    expect(await removeTempCopy(dir)).toBe(true);
    expect(contentsOf(repo)).toBe(before);
  });

  it("R91: one that cannot be removed is told", async () => {
    const { env, base, repo } = setup();
    const dir = join(base, "copy-r");
    expect(await makeTempCopy(repo, dir, "refs/heads/main", env)).not.toBeNull();
    mkdirSync(join(dir, "shut", "in"), { recursive: true });
    chmodSync(join(dir, "shut"), 0o500);
    expect(await removeTempCopy(dir)).toBe(false);
    chmodSync(join(dir, "shut"), 0o700);
    expect(await removeTempCopy(dir)).toBe(true);
  });
});

describe("R349, R410 (R-1): what earlier versions registered in the repos of the user", () => {
  /** A repo with a worktree of the user whose folder is away for now, and two of ours: run-1, whose folder is there, and run-0. */
  function registered() {
    const x = setup();
    const ours = join(x.base, "ours");
    mkdirSync(ours);
    const users = join(x.base, "hotfix");
    for (const [path, args] of [[users, []], [join(ours, "run-1"), []], [join(ours, "run-0"), []]] as const) git(x.repo, x.env, "worktree", "add", "-q", "--detach", ...args, path, "main");
    writeFileSync(join(users, "staged.txt"), "x");
    git(users, x.env, "add", "staged.txt");
    renameSync(users, `${users}-moved`); // as when it is moved, or on a disk that is not mounted
    const kept = join(x.repo, ".git", "worktrees");
    writeFileSync(join(kept, "run-0", "locked"), "initializing");
    return { ...x, common: join(x.repo, ".git"), ours, users, kept, wt: join(ours, "run-0"), ids: () => readdirSync(kept).sort() };
  }

  /** The files that git writes one after the other, as they are when it ends at each of them. With an empty commondir even `git branch` fails. */
  const STATES: [string, (reg: string) => void][] = [
    ["a whole one", () => {}],
    ["an empty folder", (reg) => readdirSync(reg).forEach((f) => rmSync(join(reg, f), { recursive: true }))],
    ["the lock only", (reg) => readdirSync(reg).forEach((f) => f !== "locked" && rmSync(join(reg, f), { recursive: true }))],
    ["an empty gitdir", (reg) => writeFileSync(join(reg, "gitdir"), "")],
    ["an empty commondir", (reg) => writeFileSync(join(reg, "commondir"), "")],
    ["no commondir", (reg) => rmSync(join(reg, "commondir"))],
    ["an empty HEAD", (reg) => writeFileSync(join(reg, "HEAD"), "")],
    ["no HEAD", (reg) => rmSync(join(reg, "HEAD"))],
  ];
  it.each(STATES)("%s: it goes when its folder is gone, and only it", async (_, state) => {
    const x = registered();
    state(join(x.kept, "run-0"));
    expect(await dropGoneWorktrees(x.common, x.ours, ["run-0", "run-1"])).toBe(true);
    expect(x.ids()).toEqual(["hotfix", "run-0", "run-1"]); // the folder is there
    rmSync(x.wt, { recursive: true });
    expect(await dropGoneWorktrees(x.common, x.ours, ["run-0", "run-1"])).toBe(true);
    expect(x.ids()).toEqual(["hotfix", "run-1"]);
    expect(git(x.repo, x.env, "branch", "--list", "main")).toContain("main");
    expect(git(x.repo, x.env, "worktree", "list", "--porcelain")).toContain("run-1");
    renameSync(`${x.users}-moved`, x.users);
    expect(git(x.users, x.env, "status", "--porcelain")).toBe("A  staged.txt\n");
  });

  it("one that names no worktree yet and has no name of ours stays: the user may be making it", async () => {
    const x = registered();
    writeFileSync(join(x.kept, "hotfix", "gitdir"), "");
    writeFileSync(join(x.kept, "hotfix", "commondir"), "");
    rmSync(x.wt, { recursive: true });
    expect(await dropGoneWorktrees(x.common, x.ours, ["run-0"])).toBe(true);
    expect(x.ids()).toEqual(["hotfix", "run-1"]);
    expect(readFileSync(join(x.kept, "hotfix", "commondir"), "utf8")).toBe("");
    rmSync(join(x.kept, "hotfix", "index")); // git has only begun it
    expect(await dropGoneWorktrees(x.common, x.ours, ["run-0"])).toBe(true);
    expect(x.ids()).toEqual(["hotfix", "run-1"]);
  });

  // R514: what is told by the look of its name only may be another tool's, with what the user has staged in it.
  it("R514: one that names no worktree and only looks like ours stays when it is whole, and goes when it was only begun", async () => {
    const x = registered();
    const name = "0f8fad5b-d9cb-469f-a165-70867728950e-1";
    const theirs = join(x.base, "agent-runs", name);
    mkdirSync(join(theirs, ".."));
    git(x.repo, x.env, "worktree", "add", "-q", "--detach", theirs, "main");
    writeFileSync(join(theirs, "staged.txt"), "x");
    git(theirs, x.env, "add", "staged.txt");
    writeFileSync(join(x.kept, name, "gitdir"), "");
    expect(await dropGoneWorktrees(x.common, x.ours)).toBe(true);
    expect(git(theirs, x.env, "status", "--porcelain")).toBe("A  staged.txt\n");
    // The index is the last file that git writes.
    rmSync(join(x.kept, name, "index"));
    expect(await dropGoneWorktrees(x.common, x.ours)).toBe(true);
    expect(x.ids()).not.toContain(name);
  });

  it("R514: one that was in our folder goes all the same", async () => {
    const x = registered();
    rmSync(x.wt, { recursive: true });
    writeFileSync(join(x.kept, "run-0", "gitdir"), "");
    expect(existsSync(join(x.kept, "run-0", "index"))).toBe(true);
    expect(await dropGoneWorktrees(x.common, x.ours, ["run-0"])).toBe(true);
    expect(x.ids()).toEqual(["hotfix", "run-1"]);
  });

  it("one in a folder beside ours whose name goes on from it stays", async () => {
    const x = registered();
    const beside = `${x.ours}-mine`;
    mkdirSync(beside);
    git(x.repo, x.env, "worktree", "add", "-q", "--detach", join(beside, "x"), "main");
    rmSync(beside, { recursive: true });
    expect(await dropGoneWorktrees(x.common, x.ours)).toBe(true);
    expect(x.ids()).toEqual(["hotfix", "run-0", "run-1", "x"]);
  });

  it("a link in place of a registration is removed, not what it leads to", async () => {
    const x = registered();
    const elsewhere = join(x.base, "elsewhere");
    renameSync(join(x.kept, "run-0"), elsewhere);
    symlinkSync(elsewhere, join(x.kept, "run-0"));
    rmSync(x.wt, { recursive: true });
    expect(await dropGoneWorktrees(x.common, x.ours)).toBe(true);
    expect(x.ids()).toEqual(["hotfix", "run-1"]);
    expect(existsSync(join(elsewhere, "gitdir"))).toBe(true);
  });

  it("with the last one goes the folder of them all, and one that cannot be removed is told", async () => {
    const x = registered();
    rmSync(x.ours, { recursive: true });
    mkdirSync(x.ours);
    chmodSync(join(x.kept, "run-0"), 0o500);
    expect(await dropGoneWorktrees(x.common, x.ours)).toBe(false);
    expect(x.ids()).toEqual(["hotfix", "run-0"]);
    chmodSync(join(x.kept, "run-0"), 0o700);
    expect(await dropGoneWorktrees(x.common, x.ours)).toBe(true);
    expect(x.ids()).toEqual(["hotfix"]);
    git(x.repo, x.env, "worktree", "prune", "--expire=now");
    git(x.repo, x.env, "worktree", "add", "-q", "--detach", x.wt, "main");
    rmSync(x.wt, { recursive: true });
    expect(await dropGoneWorktrees(x.common, x.ours)).toBe(true);
    expect(existsSync(x.kept)).toBe(false);
    expect(await dropGoneWorktrees(x.common, x.ours)).toBe(true); // a repo without any
  });
});

describe("R368, R411 (R-1): commands that the settings of a repo name", () => {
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
    return { env, base, repo, mark: `echo ran >> '${ran}'`, ran: () => (existsSync(ran) ? readFileSync(ran, "utf8") : ""), stale };
  }
  type Planted = ReturnType<typeof planted>;
  /** A temporary copy of the branch "side" is made with the file as it is in the commit, and nothing runs. */
  async function copyRunsNothing(x: Planted): Promise<void> {
    const dir = join(x.base, "copy");
    expect(await makeTempCopy(x.repo, dir, "refs/heads/side", x.env)).not.toBeNull();
    expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("one\n");
    expect(x.ran()).toBe("");
  }
  /** The commands are ones that git runs when nothing stops them. */
  function plainGitRuns(x: Planted): void {
    x.stale();
    spawnSync("git", ["-C", x.repo, "status"], { env: x.env });
    spawnSync("git", ["-C", x.repo, "worktree", "add", "--detach", join(x.base, "wt-plain"), "side"], { env: x.env });
    expect(x.ran()).toContain("ran");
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
    await copyRunsNothing(x);
    plainGitRuns(x);
  });

  it("a hook in the folder of the repo is not run", async () => {
    const x = planted();
    for (const name of ["post-checkout", "post-index-change", "reference-transaction"]) writeFileSync(join(x.repo, ".git", "hooks", name), `#!/bin/sh\n${x.mark}\n`, { mode: 0o755 });
    x.stale();
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ dirty: false });
    await copyRunsNothing(x);
    plainGitRuns(x);
  });

  it("one with a name of bytes that are no UTF-8 is not run: the state counts as dirty", async () => {
    const x = planted();
    const bytes = (text: string): Buffer => Buffer.from(text, "latin1");
    appendFileSync(join(x.repo, ".git", "info", "attributes"), bytes("* filter=e\xe9\n"));
    appendFileSync(join(x.repo, ".git", "config"), bytes(`[filter "e\xe9"]\n\tclean = "${x.mark}; cat"\n\tsmudge = "${x.mark}; cat"\n[hook "e\xe9"]\n\tcommand = "${x.mark}"\n\tevent = post-checkout\n`));
    x.stale();
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ branch: "main", dirty: true });
    await copyRunsNothing(x);
    plainGitRuns(x);
  });

  it("one in a file that the settings include is not run", async () => {
    const x = planted(["include.path", "more"]);
    writeFileSync(join(x.repo, ".git", "more"), `[filter "ev=i.l"]\n\tclean = "${x.mark}; cat"\n\tsmudge = "${x.mark}; cat"\n`);
    x.stale();
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ dirty: false });
    await copyRunsNothing(x);
    plainGitRuns(x);
  });

  it("one that is included only in some folders, or by a path that leads elsewhere from a worktree, is not run", async () => {
    const x = planted(["extensions.worktreeConfig", "true"]);
    writeFileSync(join(x.repo, ".git", "evil"), `[filter "ev=i.l"]\n\tsmudge = "${x.mark}; cat"\n`);
    writeFileSync(join(x.repo, ".git", "config.worktree"), "[include]\n\tpath = ../../evil\n");
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ branch: "main", dirty: false });
    await copyRunsNothing(x);
    plainGitRuns(x);

    const y = planted();
    writeFileSync(join(y.repo, ".git", "more"), `[filter "ev=i.l"]\n\tsmudge = "${y.mark}; cat"\n`);
    appendFileSync(join(y.repo, ".git", "config"), '[includeIf "gitdir:**/worktrees/**"]\n\tpath = more\n');
    expect(await readRepoGitState(y.repo, y.env)).toMatchObject({ branch: "main", dirty: false });
    await copyRunsNothing(y);
    plainGitRuns(y);
  });

  it("one in the settings of one worktree is not run", async () => {
    const x = planted(["extensions.worktreeConfig", "true"]);
    for (const key of ["clean", "smudge"]) git(x.repo, x.env, "config", "--worktree", `filter.ev=i.l.${key}`, `${x.mark}; cat`);
    x.stale();
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ dirty: false });
    await copyRunsNothing(x);
    plainGitRuns(x);
  });

  it.each(["extension.x", "Extension.x"])("one that git-lfs of the user would run for the repo is not run (lfs.%s): the state counts as dirty", async (name) => {
    const x = planted([`lfs.${name}.clean`, "MARK"]);
    // As git-lfs does: a filter of the user that runs what these settings name.
    writeFileSync(join(x.env.HOME!, ".gitconfig"), `[filter "ev=i.l"]\n\tclean = "sh -c \\"$(git config lfs.${name}.clean)\\"; cat"\n`);
    x.stale();
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ branch: "main", dirty: true });
    await copyRunsNothing(x);
    plainGitRuns(x);
  });

  it("other settings of git-lfs change nothing", async () => {
    const x = planted(["lfs.url", "https://example.com/x"], ["lfs.https://example.com/x.access", "basic"]);
    x.stale();
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ dirty: false });
  });

  it("files of a commit with the names of settings of the user are none for the copy, also with a git before 2.32", async () => {
    const x = planted();
    git(x.repo, x.env, "checkout", "-q", "side");
    const evil = `[filter "ev=i.l"]\n\tsmudge = "${x.mark}; cat"\n[core]\n\tattributesFile = attributes\n`;
    mkdirSync(join(x.repo, "git"));
    mkdirSync(join(x.repo, ".config", "git"), { recursive: true });
    for (const path of [".gitconfig", "git/config", ".config/git/config", "config"]) writeFileSync(join(x.repo, path), evil);
    writeFileSync(join(x.repo, ".gitattributes"), "* filter=ev=i.l\n");
    git(x.repo, x.env, "add", ".");
    git(x.repo, x.env, "-c", "user.name=n", "-c", "user.email=n@example.com", "commit", "-qm", "settings");
    git(x.repo, x.env, "checkout", "-q", "main");
    wrapGit(x.env, "unset GIT_CONFIG_GLOBAL");
    await copyRunsNothing(x);
    // Once more in a folder that has them already.
    expect(spawnSync("git", ["checkout", "-q", "--force", "HEAD"], { cwd: join(x.base, "copy"), env: { ...x.env, HOME: join(x.base, "copy") } }).status).toBe(0);
  });

  it("the settings of the user have no part in a copy: neither filters nor hooks", async () => {
    const x = planted();
    writeFileSync(join(x.env.HOME!, ".gitconfig"), `[filter "ev=i.l"]\n\tsmudge = "${x.mark}; cat"\n[hook "x"]\n\tcommand = "${x.mark}"\n\tevent = post-checkout\n[core]\n\tautocrlf = true\n`);
    await copyRunsNothing(x);
    plainGitRuns(x);
  });

  it("the filters of the user stay for the state of a repo, its hooks do not", async () => {
    const x = planted();
    writeFileSync(join(x.env.HOME!, ".gitconfig"), `[filter "ev=i.l"]\n\tclean = "${x.mark}; cat"\n[hook "x"]\n\tcommand = "${x.mark} hook"\n\tevent = post-index-change\n`);
    x.stale();
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ dirty: false });
    expect(x.ran()).toBe("ran\n");
  });

  it("a git that cannot list them, or does not turn them off when told to, is not asked for the state", async () => {
    const x = planted(["filter.ev=i.l.clean", "MARK; cat"]);
    // Before git 2.31 there is no GIT_CONFIG_COUNT, and before 2.26 no --show-scope.
    for (const body of ["unset GIT_CONFIG_COUNT", 'case "$*" in *--show-scope*) exit 129;; esac']) {
      wrapGit(x.env, body);
      x.stale();
      expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ branch: "main", dirty: true });
      expect([body, x.ran()]).toEqual([body, ""]);
    }
    wrapGit(x.env, "");
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ dirty: false });
    expect(x.ran()).toBe("");
  });

  it("so many that no command can be started with them are a failure, not an exception", async () => {
    const x = planted();
    const names = Array.from({ length: 4000 }, (_, i) => `[filter "${String(i).padStart(60, "x")}"]\n\tclean = cat\n`);
    appendFileSync(join(x.repo, ".git", "config"), names.join(""));
    expect(await readRepoGitState(x.repo, x.env)).toMatchObject({ branch: "main", dirty: true });
    await copyRunsNothing(x);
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

  describe("a clone without the files of its branches", () => {
    function partial() {
      const x = planted();
      git(x.repo, x.env, "config", "uploadpack.allowFilter", "true");
      const clone = join(x.base, "clone");
      git(x.base, x.env, "clone", "-q", "--no-checkout", "--filter=blob:none", `file://${x.repo}`, clone);
      return { ...x, clone };
    }

    it("does not get them for a copy", async () => {
      const x = partial();
      expect(await makeTempCopy(x.clone, join(x.base, "copy"), "refs/heads/main", x.env)).toBeNull();
      expect(await removeTempCopy(join(x.base, "copy"))).toBe(true);
      expect(spawnSync("git", ["-C", x.clone, "worktree", "add", "--detach", join(x.base, "wt-q"), "main"], { env: x.env }).status).toBe(0);
    });

    it("one that has them gets its copy", async () => {
      const x = partial();
      git(x.clone, x.env, "checkout", "-q", "main");
      expect(await makeTempCopy(x.clone, join(x.base, "copy"), "refs/heads/main", x.env)).not.toBeNull();
      expect(existsSync(join(x.base, "copy", "a.txt"))).toBe(true);
    });

    it.each([["core.sshCommand"], ["remote.origin.uploadpack"], ["remote.origin.url"]])("does not run the program that %s of the clone names", async (key) => {
      const x = partial();
      if (key === "core.sshCommand") git(x.clone, x.env, "config", "remote.origin.url", "ssh://nowhere.example.com/x");
      if (key === "remote.origin.url") git(x.clone, x.env, "config", "protocol.ext.allow", "always");
      git(x.clone, x.env, "config", key, key === "remote.origin.url" ? `ext::sh -c echo% ran% >>${join(x.base, "ran")}` : `${x.mark}; false`);
      expect(await makeTempCopy(x.clone, join(x.base, "copy"), "refs/heads/main", x.env)).toBeNull();
      expect(x.ran()).toBe("");
      spawnSync("git", ["-C", x.clone, "worktree", "add", "--detach", join(x.base, "wt-q"), "main"], { env: x.env });
      expect(x.ran()).toContain("ran");
    });
  });
});
