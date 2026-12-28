import { describe, it, expect, afterEach, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeGitRepo } from "../../helpers/exampleRepos";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { readGitBlob, readGitStatus, runGit, runGitInOwnRepo } from "../../../src/server/git/git";

let t: TestHome;
afterEach(() => t?.cleanup());
const fakeGit = (body: string): void => {
  const f = join(t.fakeBin, "git");
  writeFileSync(f, `#!/bin/sh\n${body}\n`);
  chmodSync(f, 0o755);
};

describe("runGit signal (R225)", () => {
  const slowGit = (): string => {
    const marker = join(t.home, "started");
    fakeGit(`echo $$ > "${marker}"\nexec sleep 1`);
    return marker;
  };
  it("R225: aborting 50 ms in returns reason aborted within 200 ms and leaves no child process", async () => {
    t = makeTestHome();
    const marker = slowGit();
    const ac = new AbortController();
    let abortedAt = 0;
    const poll = setInterval(() => {
      if (existsSync(marker)) {
        clearInterval(poll);
        setTimeout(() => { abortedAt = Date.now(); ac.abort(); }, 50);
      }
    }, 5);
    const r = await runGit(t.home, ["x"], { env: t.env, signal: ac.signal });
    clearInterval(poll);
    expect(r).toEqual({ ok: false, reason: "aborted", code: null });
    expect(Date.now() - abortedAt).toBeLessThan(200);
    const pid = Number(readFileSync(marker, "utf8").trim());
    await new Promise((r) => setTimeout(r, 100));
    expect(() => process.kill(pid, 0)).toThrow();
  });
  it("R225: runGitInOwnRepo is aborted the same way", async () => {
    t = makeTestHome();
    slowGit();
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    expect(await runGitInOwnRepo(t.home, ["x"], { env: t.env, signal: ac.signal })).toEqual({ ok: false, reason: "aborted", code: null });
  });
  it("R225: an abort of a call whose git was not found is answered at once", async () => {
    t = makeTestHome();
    const ac = new AbortController();
    const at = Date.now();
    const asked = runGit(t.home, ["x"], { env: { ...t.env, PATH: t.home }, signal: ac.signal });
    ac.abort();
    expect(await asked).toMatchObject({ ok: false, reason: "aborted" });
    expect(Date.now() - at).toBeLessThan(1000);
  });
  it("R225: an already aborted signal starts no process", async () => {
    t = makeTestHome();
    const marker = slowGit();
    const ac = new AbortController();
    ac.abort();
    expect(await runGit(t.home, ["x"], { env: t.env, signal: ac.signal })).toEqual({ ok: false, reason: "aborted", code: null });
    expect(existsSync(marker)).toBe(false);
  });
});

describe("runGit (R49)", () => {
  it("R49: args start with --no-optional-locks -C <cwd>, env is allowlisted plus git variables", async () => {
    t = makeTestHome();
    fakeGit('echo "$@"\necho "$GIT_OPTIONAL_LOCKS $GIT_TERMINAL_PROMPT $LC_ALL $FOO"');
    const dir = t.home;
    const r = await runGit(dir, ["status"], { env: { ...t.env, FOO: "leak" } });
    expect(r).toEqual({ ok: true, stdout: `--no-optional-locks -C ${dir} status\n0 0 C \n` });
  });
  it("R368: no call gets objects from elsewhere, whatever the caller's environment says", async () => {
    t = makeTestHome();
    fakeGit('case "$*" in *get-regexp*) exit 1;; esac\necho "$GIT_NO_LAZY_FETCH [${GIT_ALLOW_PROTOCOL-unset}]"');
    for (const run of [runGit, runGitInOwnRepo]) {
      expect(await run(t.home, ["x"], { env: { ...t.env, GIT_NO_LAZY_FETCH: "0", GIT_ALLOW_PROTOCOL: "file" } })).toEqual({ ok: true, stdout: "1 []\n" });
    }
  });
  it("R411: a call in a repo of our own names it, and leaves out the settings of the computer and of the user", async () => {
    t = makeTestHome();
    const dir = join(t.home, "own");
    mkdirSync(dir);
    fakeGit('echo "$@"\necho "$GIT_DIR|$GIT_WORK_TREE|$HOME|$XDG_CONFIG_HOME|$GIT_CONFIG_GLOBAL|$GIT_CONFIG_NOSYSTEM|$FOO"');
    const own = join(dir, ".git");
    expect(await runGitInOwnRepo(dir, ["x"], { env: { ...t.env, GIT_DIR: "/elsewhere", FOO: "leak" } })).toEqual({
      ok: true,
      stdout: `-c core.fsmonitor=false -c core.hooksPath=/dev/null -C ${dir} x\n${own}|${dir}|${own}|${own}|/dev/null|1|\n`,
    });
  });
  it("R411: a call in a repo of our own reads no attributes of the computer", async () => {
    t = makeTestHome();
    const file = ["var", "GIT_ATTR_SYSTEM"];
    expect(await runGit(t.home, file, { env: t.env })).toMatchObject({ ok: true });
    expect(await runGitInOwnRepo(t.home, file, { env: t.env })).toMatchObject({ ok: false, code: 1 });
  });
  it("R90: a status has 30 seconds, unless told otherwise", async () => {
    t = makeTestHome();
    fakeGit('case "$*" in *get-regexp*) exit 1;; esac\nsleep 1; echo late');
    const limits: number[] = [];
    const real = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => { limits.push(ms ?? 0); return real(fn, ms); }) as typeof setTimeout);
    try {
      expect(await readGitStatus(t.home, { env: t.env })).toEqual({ ok: true, stdout: "late\n" });
      expect(limits).toContain(30_000);
      expect(await readGitStatus(t.home, { env: t.env, timeoutMs: 300 })).toMatchObject({ reason: "timeout" });
    } finally {
      spy.mockRestore();
    }
  });
  it("R368: a read of a repo with a commit missing does not run the program that would get it", async () => {
    t = makeTestHome();
    const repo = join(t.home, "repo");
    makeGitRepo(repo, { "a.txt": "one\n" }, { env: t.env });
    const plain = (...args: string[]): string => spawnSync("git", args, { cwd: repo, env: t.env, encoding: "utf8" }).stdout.trim();
    const head = plain("rev-parse", "HEAD");
    const ran = join(t.home, "ran");
    const settings = { "core.repositoryformatversion": "1", "extensions.partialClone": "origin", "remote.origin.promisor": "true", "remote.origin.url": "/nowhere/x.git", "remote.origin.uploadpack": `echo ran >> '${ran}'; false` };
    for (const [key, value] of Object.entries(settings)) plain("config", key, value);
    rmSync(join(repo, ".git", "objects", head.slice(0, 2), head.slice(2)));
    expect(await runGit(repo, ["rev-list", "--max-parents=0", "HEAD"], { env: t.env })).toMatchObject({ ok: false });
    expect(existsSync(ran)).toBe(false);
    plain("rev-list", "--max-parents=0", "HEAD");
    expect(existsSync(ran)).toBe(true);
  });
  it("R49: arguments that no process can be started with return reason spawn", async () => {
    t = makeTestHome();
    expect(await runGit(t.home, ["x".repeat(4 * 1024 * 1024)], { env: t.env })).toEqual({ ok: false, reason: "spawn", code: null });
  });
  it("R49, R355: a slow command is ended together with what it started", async () => {
    t = makeTestHome();
    const pids = join(t.home, "pids");
    fakeGit(`sleep 20 &\necho $! > "${pids}"\nwait`);
    expect(await runGit(t.home, ["x"], { env: t.env, timeoutMs: 500 })).toEqual({ ok: false, reason: "timeout", code: null });
    expect(() => process.kill(Number(readFileSync(pids, "utf8")), 0)).toThrow();
  });
  it("R49: a failing command returns ok:false reason exit with its code, without throwing", async () => {
    t = makeTestHome();
    fakeGit("exit 3");
    expect(await runGit(t.home, ["x"], { env: t.env })).toEqual({ ok: false, reason: "exit", code: 3 });
  });
  it("R49: a slow command returns reason timeout", async () => {
    t = makeTestHome();
    fakeGit("sleep 5");
    expect(await runGit(t.home, ["x"], { env: t.env, timeoutMs: 200 })).toEqual({ ok: false, reason: "timeout", code: null });
  });
  it("R49: more than 1 MiB of output returns reason output_limit", async () => {
    t = makeTestHome();
    fakeGit("head -c 1100000 /dev/zero | tr '\\0' a");
    expect(await runGit(t.home, ["x"], { env: t.env })).toEqual({ ok: false, reason: "output_limit", code: null });
  });
  it("R49: the 1 MiB limit counts the bytes of git, not those of the decoded text", async () => {
    t = makeTestHome();
    // 1 MiB in all. The last byte is no UTF-8: it becomes U+FFFD, which would be 3 bytes.
    const text = "가".repeat((1024 * 1024 - 1) / 3);
    const file = join(t.home, "output");
    writeFileSync(file, Buffer.concat([Buffer.from(text), Buffer.from([0xff])]));
    fakeGit(`cat "${file}"`);
    for (const run of [runGit, runGitInOwnRepo]) expect(await run(t.home, ["x"], { env: t.env })).toEqual({ ok: true, stdout: `${text}\ufffd` });
    writeFileSync(file, `${text}ab`);
    for (const run of [runGit, runGitInOwnRepo]) expect(await run(t.home, ["x"], { env: t.env })).toEqual({ ok: false, reason: "output_limit", code: null });
  });
  it("R49: a missing git binary returns reason spawn", async () => {
    t = makeTestHome();
    expect(await runGit(t.home, ["x"], { env: { ...t.env, PATH: join(t.home, "empty") } })).toEqual({ ok: false, reason: "spawn", code: null });
  });
});

describe("readGitBlob (R138)", () => {
  const MIB = 1024 * 1024;
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync("git", ["-c", "user.name=Example", "-c", "user.email=example@example.com", ...args], { cwd, env: t.env, encoding: "utf8", stdio: "pipe" }).trim();
  const repoWith = (files: Record<string, string>): string => {
    t = makeTestHome();
    const repo = join(t.home, "repo");
    makeGitRepo(repo, files, { env: t.env });
    return repo;
  };

  it("R138: reads committed content by its hash, byte for byte, also after the file is gone", async () => {
    const repo = repoWith({ "a.txt": "one\r\n안녕\n", "empty.txt": "" });
    const bytes = Buffer.from([0xff, 0x00, 0xfe, 0x0a]);
    writeFileSync(join(repo, "raw.bin"), bytes);
    git(repo, "add", "raw.bin");
    git(repo, "commit", "-qm", "raw");
    git(repo, "rm", "-q", "a.txt");
    git(repo, "commit", "-qm", "gone");
    expect(await readGitBlob(repo, git(repo, "rev-parse", "HEAD~2:a.txt"), { env: t.env })).toEqual(Buffer.from("one\r\n안녕\n"));
    expect(await readGitBlob(repo, git(repo, "rev-parse", "HEAD:raw.bin"), { env: t.env })).toEqual(bytes);
    expect(await readGitBlob(repo, git(repo, "rev-parse", "HEAD:empty.txt"), { env: t.env })).toEqual(Buffer.alloc(0));
  });

  it("R138: an unknown hash, content that was never committed, a tree and a commit are null", async () => {
    const repo = repoWith({ "src/a.txt": "one\n" });
    writeFileSync(join(repo, "src/a.txt"), "not committed\n");
    const hashes = {
      unknown: "d".repeat(40),
      uncommitted: git(repo, "hash-object", "src/a.txt"),
      tree: git(repo, "rev-parse", "HEAD:src"),
      commit: git(repo, "rev-parse", "HEAD"),
    };
    for (const [name, sha1] of Object.entries(hashes)) {
      expect([name, sha1.length, await readGitBlob(repo, sha1, { env: t.env })]).toEqual([name, 40, null]);
    }
  });

  it("R138: content of 8 MiB is read and one byte more is null", async () => {
    const repo = repoWith({ "edge.txt": "a".repeat(8 * MIB), "over.txt": "a".repeat(8 * MIB + 1) });
    expect((await readGitBlob(repo, git(repo, "rev-parse", "HEAD:edge.txt"), { env: t.env }))?.length).toBe(8 * MIB);
    expect(await readGitBlob(repo, git(repo, "rev-parse", "HEAD:over.txt"), { env: t.env })).toBeNull();
  });

  it("R138: git is not called for anything but 40 hex digits", async () => {
    t = makeTestHome();
    const called = join(t.home, "called");
    fakeGit(`touch "${called}"`);
    for (const bad of ["", "HEAD", "--help", "a".repeat(39), "a".repeat(41), "g".repeat(40), `${"a".repeat(40)}\n`, `${"a".repeat(40)}^{tree}`]) {
      expect([bad, await readGitBlob(t.home, bad, { env: t.env }), existsSync(called)]).toEqual([bad, null, false]);
    }
    expect(await readGitBlob(t.home, "a".repeat(40), { env: t.env })).toEqual(Buffer.alloc(0));
    expect(existsSync(called)).toBe(true);
  });

  it("R138: the command and the environment forbid every transport and fetching a missing object, whatever the caller's environment says", async () => {
    t = makeTestHome();
    fakeGit('echo "$@"\necho "$GIT_NO_LAZY_FETCH [${GIT_ALLOW_PROTOCOL-unset}] $GIT_OPTIONAL_LOCKS $GIT_TERMINAL_PROMPT $LC_ALL $FOO"');
    const sha1 = "0123456789abcdef0123456789abcdef01234567";
    const out = await readGitBlob(t.home, sha1, { env: { ...t.env, GIT_NO_LAZY_FETCH: "0", GIT_ALLOW_PROTOCOL: "file:https", FOO: "leak" } });
    expect(out?.toString()).toBe(`-c protocol.allow=never --no-optional-locks -C ${t.home} cat-file blob ${sha1}\n1 [] 0 0 C \n`);
  });

  it("R138: a slow git, a missing git, a folder that is no repo and a folder that is gone are null", async () => {
    t = makeTestHome();
    const sha1 = "a".repeat(40);
    const plain = join(t.home, "plain");
    mkdirSync(plain);
    expect(await readGitBlob(plain, sha1, { env: t.env })).toBeNull();
    expect(await readGitBlob(join(t.home, "gone"), sha1, { env: t.env })).toBeNull();
    expect(await readGitBlob(plain, sha1, { env: { ...t.env, PATH: join(t.home, "empty") } })).toBeNull();
    fakeGit("echo partial\nsleep 5");
    expect(await readGitBlob(plain, sha1, { env: t.env, timeoutMs: 200 })).toBeNull();
  });

  describe("in a partial clone", () => {
    /** A clone without file contents whose source still has the first version of a.txt, and that version's hash. */
    const partialClone = (): { clone: string; sha1: string; has: () => boolean } => {
      const source = repoWith({ "a.txt": "first version\n" });
      const sha1 = git(source, "rev-parse", "HEAD:a.txt");
      writeFileSync(join(source, "a.txt"), "second version\n");
      git(source, "commit", "-qam", "second");
      git(source, "config", "uploadpack.allowFilter", "true");
      const clone = join(t.home, "clone");
      git(t.home, "clone", "-q", "--filter=blob:none", `file://${source}`, clone);
      // The question itself must not fetch either.
      const has = (): boolean => spawnSync("git", ["cat-file", "-e", sha1], { cwd: clone, env: { ...t.env, GIT_ALLOW_PROTOCOL: "" } }).status === 0;
      return { clone, sha1, has };
    };
    /** A git that does not know GIT_NO_LAZY_FETCH, as older versions do not. */
    const gitWithoutTheVariable = (): void => {
      const real = execFileSync("/bin/sh", ["-c", "command -v git"], { env: t.env, encoding: "utf8" }).trim();
      fakeGit(`unset GIT_NO_LAZY_FETCH\nexec "${real}" "$@"`);
    };

    it("R138: a missing object is null and is not fetched, also for a caller without GIT_NO_LAZY_FETCH", async () => {
      const x = partialClone();
      expect(x.has()).toBe(false);
      expect(t.env).not.toHaveProperty("GIT_NO_LAZY_FETCH");
      expect(await readGitBlob(x.clone, x.sha1, { env: t.env })).toBeNull();
      expect(x.has()).toBe(false);
      // The clone can fetch it: a plain call does.
      expect(git(x.clone, "cat-file", "blob", x.sha1)).toBe("first version");
      expect(x.has()).toBe(true);
    });

    it("R138: a git that does not know GIT_NO_LAZY_FETCH does not fetch it either", async () => {
      const x = partialClone();
      gitWithoutTheVariable();
      expect(await readGitBlob(x.clone, x.sha1, { env: t.env })).toBeNull();
      expect(x.has()).toBe(false);
      expect(git(x.clone, "cat-file", "blob", x.sha1)).toBe("first version");
    });

    it("R138: a clone whose own settings allow the transport does not fetch it either", async () => {
      const x = partialClone();
      git(x.clone, "config", "protocol.file.allow", "always"); // stronger than protocol.allow
      expect(await readGitBlob(x.clone, x.sha1, { env: t.env })).toBeNull();
      expect(x.has()).toBe(false);
    });

    it("R138: a git that does not know GIT_NO_LAZY_FETCH does not fetch it in a clone whose own settings allow the transport", async () => {
      const x = partialClone();
      git(x.clone, "config", "protocol.file.allow", "always");
      gitWithoutTheVariable();
      expect(await readGitBlob(x.clone, x.sha1, { env: t.env })).toBeNull();
      expect(x.has()).toBe(false);
      expect(git(x.clone, "cat-file", "blob", x.sha1)).toBe("first version");
      expect(x.has()).toBe(true);
    });

    it("R138: an object that the clone has is read", async () => {
      const x = partialClone();
      expect((await readGitBlob(x.clone, git(x.clone, "rev-parse", "HEAD:a.txt"), { env: t.env }))?.toString()).toBe("second version\n");
    });
  });
});
