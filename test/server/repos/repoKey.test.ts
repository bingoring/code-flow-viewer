import { describe, it, expect, afterEach } from "vitest";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { scratch } from "../../helpers/scratch";
import { makeGitRepo } from "../../helpers/exampleRepos";
import { realPathWithMissingTail } from "../../../src/server/paths";
import { identifyRepoAt, remoteKey, repoKeyAt } from "../../../src/server/repos/repoKey";

let t: TestHome;
const s = scratch();
afterEach(() => { t?.cleanup(); s.cleanup(); });
const setup = (): { dir: string; env: NodeJS.ProcessEnv } => {
  t = makeTestHome();
  const dir = join(s.realDir("cfv-rk-"), "repo");
  makeGitRepo(dir, { "a.txt": "a", "src/x.ts": "x" }, { env: t.env });
  return { dir, env: t.env };
};
const git = (cwd: string, env: NodeJS.ProcessEnv, ...a: string[]): string =>
  execFileSync("git", a, { cwd, env: { ...env, GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8" });

describe("remoteKey (R50)", () => {
  it.each([
    ["git@github.com:acme/example-api.git", "github.com/acme/example-api"],
    ["git@github.com:acme/example-api", "github.com/acme/example-api"],
    ["https://github.com/acme/example-api", "github.com/acme/example-api"],
    ["https://github.com/acme/example-api/", "github.com/acme/example-api"],
    ["https://user:token@GitHub.com/acme/example-api.git/", "github.com/acme/example-api"],
    ["ssh://git@github.com:22/acme/example-api.git", "github.com/acme/example-api"],
    ["ssh://git@GitHub.com/acme/example-api.git", "github.com/acme/example-api"],
    ["git@GitHub.com:acme/example-api.git", "github.com/acme/example-api"],
    ["git://example.org/team//repo.git", "example.org/team/repo"],
    ["/srv/git/repo.git", null], ["file:///srv/git/repo.git", null], ["../repo", null], ["https://github.com/", null], ["ftp://h/x", null],
  ])("R50: %s → %s", (url, key) => expect(remoteKey(url)).toBe(key));
  it("R50: credentials never appear in the key", () => expect(remoteKey("https://u:s3cret@host.example/a/b.git")).not.toContain("s3cret"));
});

describe("repoKeyAt (R50, R51)", () => {
  it("R51: a repo without origin gets root:<smallest root hash>", async () => {
    const { dir, env } = setup();
    const hash = git(dir, env, "rev-list", "--max-parents=0", "HEAD").trim();
    expect(await repoKeyAt(dir, env)).toEqual({ ok: true, key: `root:${hash}`, remote: false });
  });
  it("R50: an origin URL gives the remote key", async () => {
    const { dir, env } = setup();
    git(dir, env, "remote", "add", "origin", "git@GitHub.com:acme/example-api.git");
    expect(await repoKeyAt(dir, env)).toEqual({ ok: true, key: "github.com/acme/example-api", remote: true });
  });
  it("R51: a local clone shares the root key (its origin is a local path)", async () => {
    const { dir, env } = setup();
    const clone = join(dir, "..", "clone2");
    git(dir, env, "clone", "-q", dir, clone);
    const a = await repoKeyAt(dir, env), b = await repoKeyAt(clone, env);
    expect(b).toEqual(a);
    expect(b).toMatchObject({ ok: true, remote: false });
  });
  it("R51: a repo with no commits is no_commits", async () => {
    t = makeTestHome();
    const dir = s.realDir("cfv-empty-");
    git(dir, t.env, "init", "-q", "-b", "main");
    expect(await repoKeyAt(dir, t.env)).toEqual({ ok: false, reason: "no_commits" });
  });
  it("R50/R51: a git failure other than exit 1 is git_failed", async () => {
    const { dir, env } = setup();
    const f = join(t.fakeBin, "git");
    writeFileSync(f, "#!/bin/sh\nexit 128\n");
    chmodSync(f, 0o755);
    expect(await repoKeyAt(dir, env)).toEqual({ ok: false, reason: "git_failed" });
  });
});

describe("identifyRepoAt (R53)", () => {
  it("R53: identifyRepoAt resolves a nested file to its top level and key", async () => {
    const { dir, env } = setup();
    const k = await repoKeyAt(dir, env);
    expect(await identifyRepoAt(join(dir, "src", "x.ts"), env)).toEqual({ ok: true, topLevel: dir, key: (k as { key: string }).key });
  });
  it("R53: identifyRepoAt on a plain folder is not_a_repo", async () => {
    t = makeTestHome();
    const dir = s.realDir("cfv-plain-");
    mkdirSync(join(dir, "sub"));
    expect(await identifyRepoAt(join(dir, "sub"), t.env)).toEqual({ ok: false, reason: "not_a_repo" });
  });
});

describe("identifyRepoAt missing paths (R85)", () => {
  it("R85: identifyRepoAt resolves realPathOrSelf and finds repo from missing file/folder path via nearest existing ancestor", async () => {
    const { dir, env } = setup();
    const expected = await identifyRepoAt(dir, env);
    expect(expected.ok).toBe(true);
    // a deleted file and a folder that exists only on another branch
    expect(await identifyRepoAt(join(dir, "src/gone.ts"), env)).toEqual(expected);
    expect(await identifyRepoAt(join(dir, "feature/deep/new.ts"), env)).toEqual(expected);
    // through a symlink to the repo: the top level is the real path
    const link = join(s.realDir("cfv-rk-link-"), "link");
    symlinkSync(dir, link);
    expect(await identifyRepoAt(join(link, "feature/new.ts"), env)).toEqual(expected);
    // outside any repo, a missing path is not a repo
    expect(await identifyRepoAt(join(s.realDir("cfv-rk-none-"), "x/y.ts"), env)).toEqual({ ok: false, reason: "not_a_repo" });
  });
});

describe("realPathWithMissingTail (R85)", () => {
  it("R85: resolves the longest existing ancestor and appends the missing tail", async () => {
    const real = s.realDir("cfv-rp-");
    const link = join(s.realDir("cfv-rp-l-"), "link");
    symlinkSync(real, link);
    expect(await realPathWithMissingTail(join(link, "a/b.ts"))).toBe(join(real, "a/b.ts"));
    expect(await realPathWithMissingTail(real)).toBe(real);
  });
});

describe("repoKeyAt signal and timeout (R225, R226)", () => {
  const slowGit = (): void => {
    const f = join(t.fakeBin, "git");
    writeFileSync(f, "#!/bin/sh\nexec sleep 5\n");
    chmodSync(f, 0o755);
  };
  it("R226: a given timeoutMs is used by the git call", async () => {
    const { dir } = setup();
    slowGit();
    const t0 = Date.now();
    expect(await repoKeyAt(dir, t.env, { timeoutMs: 200 })).toEqual({ ok: false, reason: "git_failed" });
    expect(Date.now() - t0).toBeLessThan(3000);
  });
  it("R226: each sequential git call is limited to the time left, not the first snapshot", async () => {
    const { dir } = setup();
    const f = join(t.fakeBin, "git");
    writeFileSync(f, '#!/bin/sh\ncase "$*" in\n*"config --get"*) exit 1;;\n*) exec sleep 5;;\nesac\n');
    chmodSync(f, 0o755);
    let calls = 0;
    const t0 = Date.now();
    const r = await repoKeyAt(dir, t.env, { timeoutMs: 10000, remainingMs: () => (calls++ === 0 ? 5000 : 200) });
    expect(r).toEqual({ ok: false, reason: "git_failed" });
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
  it("R225: an abort during the call returns reason aborted, not git_failed", async () => {
    const { dir } = setup();
    slowGit();
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    expect(await repoKeyAt(dir, t.env, { signal: ac.signal })).toEqual({ ok: false, reason: "aborted" });
  });
  it("R225: identifyRepoAt passes the signal on", async () => {
    const { dir } = setup();
    slowGit();
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    expect(await identifyRepoAt(dir, t.env, { signal: ac.signal })).toEqual({ ok: false, reason: "aborted" });
  });
});
