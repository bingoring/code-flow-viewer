import { describe, it, expect, afterEach, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { materializeShop } from "../../helpers/exampleRepos";
import { makeGitRepo } from "../../helpers/exampleRepos";
import { dataDirPaths, ensureDataDir } from "../../../src/server/dataDir";
import { identifyRepoAt } from "../../../src/server/repos/repoKey";
import { prepareCode, PrepareCodeError } from "../../../src/server/analysis/prepareCode";
import type { FileEdit, ScanResult, SessionRead, Workspace } from "../../../src/shared/api";

const s = scratch();
let t: TestHome | null = null;
afterEach(() => {
  t?.cleanup();
  t = null;
  s.cleanup();
});

const git = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], {
    env: {
      ...env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Example",
      GIT_AUTHOR_EMAIL: "example@example.com",
      GIT_COMMITTER_NAME: "Example",
      GIT_COMMITTER_EMAIL: "example@example.com",
    },
    encoding: "utf8",
    stdio: "pipe",
  });

const API_FILE = "src/app.ts";

async function setup() {
  t = makeTestHome();
  const base = s.realDir("cfv-prep-");
  const shop = materializeShop(base, t.env);
  const dataDir = dataDirPaths(t.home);
  ensureDataDir(dataDir);
  const mk = async (displayName: string, path: string): Promise<ScanResult["repos"][number]> => {
    const id = await identifyRepoAt(path, t!.env);
    if (!id.ok) throw new Error("not a repo");
    return { key: id.key, displayName, defaultCopyPath: path, defaultCopyBy: "auto", copies: [{ path, kind: "checkout", branch: "main" }] };
  };
  const repos = [await mk("web", shop.web), await mk("api", shop.api), await mk("worker", shop.worker)];
  const workspace: Workspace = { id: 1, root: base, name: "shop", registeredAt: "2026-01-01T00:00:00Z", scannedAt: null };
  return { env: t.env, base, shop, dataDir, repos, workspace, home: t.home };
}

function edit(path: string, after: string | null | "unknown", extra: Partial<FileEdit> = {}): FileEdit {
  return {
    path,
    activitySeqs: [1],
    before: { state: "unknown", reason: "no_base" },
    after: after === "unknown" ? { state: "unknown", reason: "no_base" } : { state: "known", text: after },
    source: "none",
    hunks: null,
    afterRanges: null,
    shellMentionAfterLastEdit: false,
    diffTimedOut: false,
    ...extra,
  };
}

function session(cwds: string[], fileEdits: FileEdit[], branches: string[] = ["main"]): SessionRead {
  return {
    summary: {
      id: "sess-1",
      file: "/x.jsonl",
      title: "t",
      firstPrompt: "p",
      startedAt: null,
      endedAt: null,
      cwds,
      branches,
      cliVersions: [],
      instructionCount: 1,
      hasSubagents: false,
      sizeBytes: 1,
      unknownRecords: 0,
      badLines: 0,
    },
    instructions: [],
    activities: [],
    fileEdits,
    info: { cliVersions: [], unknownRecords: 0, unknownTypes: {}, badLines: 0, oversizedLines: 0, subagentFiles: 0, unusableBackups: 0, droppedOriginalFiles: 0 },
  };
}

describe("prepareCode", () => {
  it("R87: fails with start_check_failed error when workspace has 0 repos, and succeeds for read-only session when repos exist", async () => {
    const x = await setup();
    const common = { runId: "run1", workspace: x.workspace, outsideCopies: [], dataDir: x.dataDir, env: x.env };
    const err = await prepareCode({ ...common, repos: [], session: session([x.base], []) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PrepareCodeError);
    expect((err as PrepareCodeError).failureCode).toBe("start_check_failed");
    expect((err as PrepareCodeError).message).toBe("등록된 레포가 없습니다. 먼저 작업 폴더 레포를 찾으세요.");

    const p = await prepareCode({ ...common, repos: x.repos, session: session([x.base], []) });
    expect(p.codeState.basis).toBe("session_copy");
    expect(p.repoCopies.map((r) => r.copyPath)).toEqual([x.shop.web, x.shop.api, x.shop.worker]);
    expect(p.addDirs).toEqual([]);
    expect(p.tempWorktrees).toEqual([]);
    expect(p.warnings).toEqual([]);
    expect(p.codeState.repos[1]).toMatchObject({ repoKey: x.repos[1]!.key, copyPath: x.shop.api, baseCopyPath: x.shop.api, usedTempWorktree: false, branch: "main", targetBranch: null, dirty: false });
    expect(p.codeState.repos[1]!.commit).toMatch(/^[0-9a-f]{40,64}$/);
  });

  it("R87: selects session copy for edited/cwd repos and default copy for others, computing relative path per edit topLevel", async () => {
    const x = await setup();
    // A second checkout of api outside the workspace, where the session worked.
    const copy2 = join(s.realDir("cfv-prep-out-"), "api2");
    git(x.shop.api, x.env, "worktree", "add", "--detach", copy2, "HEAD");
    const text = "// edited in copy two\n";
    writeFileSync(join(copy2, API_FILE), text);
    // The default copy keeps the committed text, so only copy2 matches.
    const p = await prepareCode({
      runId: "run2",
      workspace: x.workspace,
      repos: x.repos,
      outsideCopies: [{ path: copy2, repoKey: null }],
      session: session([copy2], [edit(join(copy2, API_FILE), text)]),
      dataDir: x.dataDir,
      env: x.env,
    });
    expect(p.codeState.basis).toBe("session_copy");
    const api = p.repoCopies.find((r) => r.repoKey === x.repos[1]!.key)!;
    expect(api.copyPath).toBe(copy2);
    expect(api.baseCopyPath).toBe(copy2);
    expect(p.repoCopies.find((r) => r.repoKey === x.repos[0]!.key)!.copyPath).toBe(x.shop.web);
    expect(p.addDirs).toEqual([copy2]);
  });

  it("R88: matches modified files (including deletion after=null) on disk and skips unknown/shellMentionAfterLastEdit files -> session_copy", async () => {
    const x = await setup();
    const text = "export const changed = 1;\n";
    writeFileSync(join(x.shop.api, API_FILE), text);
    rmSync(join(x.shop.api, "src/queue/client.ts"));
    const p = await prepareCode({
      runId: "run3",
      workspace: x.workspace,
      repos: x.repos,
      outsideCopies: [],
      session: session(
        [x.shop.api],
        [
          edit(join(x.shop.api, API_FILE), text),
          edit(join(x.shop.api, "src/queue/client.ts"), null),
          edit(join(x.shop.api, "src/orders/service.ts"), "unknown"),
          edit(join(x.shop.api, "src/queue/messages.ts"), "never on disk\n", { shellMentionAfterLastEdit: true }),
        ],
      ),
      dataDir: x.dataDir,
      env: x.env,
    });
    expect(p.codeState.basis).toBe("session_copy");
    expect(p.codeState.missingEditFiles).toEqual([]);
    expect(p.codeState.skippedEditFiles).toEqual([join(x.shop.api, "src/orders/service.ts"), join(x.shop.api, "src/queue/messages.ts")]);
    expect(p.codeState.repos.find((r) => r.repoKey === x.repos[1]!.key)!.dirty).toBe(true);
  });

  it("R369: a FIFO where a session edited a file does not stop the run; the edit counts as missing", async () => {
    const x = await setup();
    const file = join(x.shop.api, API_FILE);
    const text = readFileSync(file, "utf8");
    rmSync(file);
    execFileSync("mkfifo", [file]);
    try {
      const r = await Promise.race([
        prepareCode({ runId: "r1", workspace: x.workspace, repos: x.repos, outsideCopies: [], session: session([x.shop.api], [edit(file, text)], ["none"]), dataDir: x.dataDir, env: x.env }),
        new Promise<"waits">((done) => setTimeout(() => done("waits"), 5000)),
      ]);
      expect(r).toMatchObject({ codeState: { basis: "current_fallback", missingEditFiles: [file] } });
    } finally {
      // Lets a read that waits for a writer go on, so that the test process can end.
      execFileSync("sh", ["-c", `(: <> "$1") 2>/dev/null`, "sh", file]);
    }
  });

  it("R369: a file of more than the reader keeps, and one with a zero byte, still count as the session left them", async () => {
    const x = await setup();
    const files = [["big.txt", "가나다\n".repeat(900_000)], ["nul.txt", "a\0b\n"]] as const;
    for (const [name, text] of files) writeFileSync(join(x.shop.api, name), text);
    const run = (change: string) =>
      prepareCode({ runId: "r1", workspace: x.workspace, repos: x.repos, outsideCopies: [], session: session([x.shop.api], files.map(([n, text]) => edit(join(x.shop.api, n), text + change)), ["none"]), dataDir: x.dataDir, env: x.env });
    expect((await run("")).codeState).toMatchObject({ basis: "session_copy", missingEditFiles: [] });
    expect((await run("x")).codeState).toMatchObject({ basis: "current_fallback", missingEditFiles: files.map(([n]) => join(x.shop.api, n)) });
  });

  it("R376: a file with CRLF line ends counts as the session left it, a large one too", async () => {
    const x = await setup();
    const files = [["small.txt", "a\nb\n"], ["large.txt", "가나다\n".repeat(900_000)]] as const;
    for (const [name, text] of files) writeFileSync(join(x.shop.api, name), text.replaceAll("\n", "\r\n"));
    const run = (change: string) =>
      prepareCode({ runId: "r1", workspace: x.workspace, repos: x.repos, outsideCopies: [], session: session([x.shop.api], files.map(([n, text]) => edit(join(x.shop.api, n), text + change)), ["none"]), dataDir: x.dataDir, env: x.env });
    expect((await run("")).codeState).toMatchObject({ basis: "session_copy", missingEditFiles: [] });
    expect((await run("c\n")).codeState).toMatchObject({ missingEditFiles: expect.arrayContaining(files.map(([n]) => join(x.shop.api, n))) });
  });

  it("R376: bytes that are no UTF-8 are not taken for the character they are read as", async () => {
    const x = await setup();
    const p = join(x.shop.api, "latin.txt");
    const run = async (bytes: Buffer, after = "a\uFFFD\n") => {
      writeFileSync(p, bytes);
      return (await prepareCode({ runId: "r1", workspace: x.workspace, repos: x.repos, outsideCopies: [], session: session([x.shop.api], [edit(p, after)], ["none"]), dataDir: x.dataDir, env: x.env })).codeState.missingEditFiles;
    };
    expect(await run(Buffer.from([0x61, 0xe9, 0x0a]))).toEqual([p]);
    expect(await run(Buffer.from("a\uFFFD\r\n"))).toEqual([]);
    expect(await run(Buffer.from("a\r\nb\n\uFFFD\r\n"), "a\nb\n\uFFFD\n")).toEqual([]); // both line ends in one file
    expect(await run(Buffer.from("a\r\nb\n\uFFFD\r\n"), "a\nb\n\n\uFFFD\n")).toEqual([p]);
  });

  it("R370: refuses to read a folder that holds the data folder: the workspace itself, or a copy outside of it", async () => {
    const x = await setup();
    const common = { runId: "r1", repos: x.repos, outsideCopies: [], dataDir: x.dataDir, env: x.env };
    await expect(prepareCode({ ...common, workspace: { ...x.workspace, root: x.home }, session: session([], []) })).rejects.toThrow(/데이터 폴더/);
    makeGitRepo(x.home, { ".gitignore": "*\n" }, { env: x.env });
    const id = await identifyRepoAt(x.home, x.env);
    if (!id.ok) throw new Error("not a repo");
    const home: ScanResult["repos"][number] = { key: id.key, displayName: "home", defaultCopyPath: x.home, defaultCopyBy: "auto", copies: [{ path: x.home, kind: "checkout", branch: "main" }] };
    const err = await prepareCode({ ...common, repos: [...x.repos, home], workspace: x.workspace, session: session([], []) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PrepareCodeError);
    expect((err as Error).message).toMatch(/데이터 폴더/);
    // Registered as a plain folder, and a link to the home folder by now.
    const link = join(x.base, "linked");
    symlinkSync(x.home, link);
    await expect(prepareCode({ ...common, workspace: { ...x.workspace, root: link }, session: session([], []) })).rejects.toThrow(/데이터 폴더/);
    const linked = { ...home, defaultCopyPath: link, copies: [{ ...home.copies[0]!, path: link }] };
    await expect(prepareCode({ ...common, repos: [...x.repos, linked], workspace: x.workspace, session: session([], []) })).rejects.toThrow(/데이터 폴더/);
  });

  it("R103: once cancelled, no further git call is started, and the one that runs is ended", async () => {
    const x = await setup();
    const real = execFileSync("/bin/sh", ["-c", "command -v git"], { env: x.env, encoding: "utf8" }).trim();
    const calls = join(x.home, "calls");
    writeFileSync(join(t!.fakeBin, "git"), `#!/bin/sh\ncase "$*" in *" status "*) echo status >> "${calls}"; sleep 20;; esac\nexec "${real}" "$@"\n`);
    chmodSync(join(t!.fakeBin, "git"), 0o755);
    const stop = new AbortController();
    const done = prepareCode({ runId: "r1", workspace: x.workspace, repos: x.repos, outsideCopies: [], session: session([], []), dataDir: x.dataDir, env: x.env, signal: stop.signal });
    await vi.waitFor(() => expect(existsSync(calls)).toBe(true), { timeout: 10_000, interval: 10 });
    const at = Date.now();
    stop.abort();
    await done;
    expect(Date.now() - at).toBeLessThan(3000);
    expect(readFileSync(calls, "utf8")).toBe("status\n");
  });

  it("R355: an abort while the folders of a session are looked up starts no git call for the rest of them", async () => {
    const x = await setup();
    const real = execFileSync("/bin/sh", ["-c", "command -v git"], { env: x.env, encoding: "utf8" }).trim();
    const calls = join(x.home, "calls");
    writeFileSync(join(t!.fakeBin, "git"), `#!/bin/sh\necho x >> "${calls}"\nsleep 0.2\nexec "${real}" "$@"\n`, { mode: 0o755 });
    const dirs = Array.from({ length: 40 }, (_, i) => join(x.shop.api, `d${i}`));
    for (const dir of dirs) mkdirSync(dir);
    const count = (): number => (existsSync(calls) ? readFileSync(calls, "utf8").length / 2 : 0);
    for (const at of [1, 6]) {
      rmSync(calls, { force: true });
      const stop = new AbortController();
      const done = prepareCode({ runId: "r1", workspace: x.workspace, repos: x.repos, outsideCopies: [], session: session(dirs.slice(0, 2), dirs.map((dir) => edit(join(dir, "a.ts"), "x\n")), ["main"]), dataDir: x.dataDir, env: x.env, signal: stop.signal });
      await vi.waitFor(() => expect(count()).toBeGreaterThanOrEqual(at), { timeout: 10_000, interval: 5 });
      stop.abort();
      const before = count();
      await done;
      expect(count() - before).toBeLessThanOrEqual(1);
    }
  });

  it("R91: a temporary worktree that could not be removed is left to the end of the run", async () => {
    const x = await setup();
    git(x.shop.api, x.env, "checkout", "-q", "-b", "feature");
    git(x.shop.api, x.env, "checkout", "-q", "main");
    const real = execFileSync("/bin/sh", ["-c", "command -v git"], { env: x.env, encoding: "utf8" }).trim();
    // The add fails after it made a folder that cannot be removed.
    const wt = join(x.dataDir.worktrees, "r1-0");
    writeFileSync(join(t!.fakeBin, "git"), `#!/bin/sh\ncase "$*" in *" checkout "*) mkdir -p "${wt}/a/b" && chmod 500 "${wt}/a"; exit 1;; esac\nexec "${real}" "$@"\n`);
    chmodSync(join(t!.fakeBin, "git"), 0o755);
    const r = await prepareCode({ runId: "r1", workspace: x.workspace, repos: x.repos, outsideCopies: [], session: session([x.shop.api], [edit(join(x.shop.api, API_FILE), "other\n")], ["feature"]), dataDir: x.dataDir, env: x.env });
    chmodSync(join(wt, "a"), 0o700);
    expect(r.codeState.basis).toBe("current_fallback");
    expect(r.tempWorktrees).toEqual([wt]);
  });

  it("R89/R90: creates temp worktree on last session branch when copy lacks edits -> temp_worktree with wtDir in addDirs", async () => {
    const x = await setup();
    const text = "export const onFeature = true;\n";
    git(x.shop.api, x.env, "checkout", "-q", "-b", "feature");
    writeFileSync(join(x.shop.api, API_FILE), text);
    git(x.shop.api, x.env, "commit", "-q", "-am", "feature work");
    git(x.shop.api, x.env, "checkout", "-q", "main");
    const p = await prepareCode({
      runId: "run4",
      workspace: x.workspace,
      repos: x.repos,
      outsideCopies: [],
      session: session([x.shop.api], [edit(join(x.shop.api, API_FILE), text)], ["", "feature"]),
      dataDir: x.dataDir,
      env: x.env,
    });
    const wtDir = join(x.dataDir.worktrees, "run4-0");
    expect(p.codeState.basis).toBe("temp_worktree");
    expect(p.warnings).toEqual(["세션 브랜치의 임시 worktree에서 분석합니다."]);
    expect(p.tempWorktrees).toEqual([wtDir]);
    expect(p.addDirs).toEqual([wtDir]);
    expect(readFileSync(join(wtDir, API_FILE), "utf8")).toBe(text);
    const api = p.codeState.repos.find((r) => r.repoKey === x.repos[1]!.key)!;
    expect(api).toMatchObject({ copyPath: wtDir, baseCopyPath: x.shop.api, usedTempWorktree: true, targetBranch: "feature", branch: null, dirty: false });
    expect(p.repoCopies.find((r) => r.repoKey === x.repos[1]!.key)).toMatchObject({ copyPath: wtDir, baseCopyPath: x.shop.api, usedTempWorktree: true });
    expect(p.codeState.missingEditFiles).toEqual([]);
  });

  it("R85/R87/R89: a session worktree inside the root that was later removed maps to its own root, not the ancestor repo -> temp_worktree on the default copy", async () => {
    const x = await setup();
    const wt = join(x.shop.api, ".claude/worktrees/x");
    git(x.shop.api, x.env, "worktree", "add", "-q", "-b", "wt-x", wt);
    const text = "export const inWorktree = true;\n";
    writeFileSync(join(wt, API_FILE), text);
    git(wt, x.env, "commit", "-q", "-am", "worktree work");
    // The scan registered the worktree as a copy of api; the folder is removed afterwards, the branch stays.
    const repos = x.repos.map((r) => (r.defaultCopyPath === x.shop.api ? { ...r, copies: [...r.copies, { path: wt, kind: "worktree" as const, branch: "wt-x" }] } : r));
    git(x.shop.api, x.env, "worktree", "remove", wt);
    const p = await prepareCode({
      runId: "runW",
      workspace: x.workspace,
      repos,
      outsideCopies: [],
      session: session([wt], [edit(join(wt, API_FILE), text)], ["wt-x"]),
      dataDir: x.dataDir,
      env: x.env,
    });
    const wtDir = join(x.dataDir.worktrees, "runW-0");
    expect(p.codeState.basis).toBe("temp_worktree");
    expect(p.warnings).toEqual(["세션 브랜치의 임시 worktree에서 분석합니다."]);
    expect(p.codeState.missingEditFiles).toEqual([]);
    expect(p.tempWorktrees).toEqual([wtDir]);
    const api = p.codeState.repos.find((r) => r.repoKey === x.repos[1]!.key)!;
    expect(api).toMatchObject({ copyPath: wtDir, baseCopyPath: x.shop.api, usedTempWorktree: true, targetBranch: "wt-x" });
    expect(existsSync(api.copyPath)).toBe(true);
  });

  describe("R85/R87 gone .claude/worktrees folder not in repo_copies", () => {
    it("R85/R87: edit under a gone <repo>/.claude/worktrees/w maps to the repo-relative path -> temp_worktree on the session branch, nothing missing", async () => {
      const x = await setup();
      const text = "export const onBranchB = true;\n";
      git(x.shop.api, x.env, "checkout", "-q", "-b", "branch-b");
      writeFileSync(join(x.shop.api, API_FILE), text);
      git(x.shop.api, x.env, "commit", "-q", "-am", "branch b work");
      git(x.shop.api, x.env, "checkout", "-q", "main");
      const gone = join(x.shop.api, ".claude/worktrees/w");
      const p = await prepareCode({
        runId: "runG1",
        workspace: x.workspace,
        repos: x.repos,
        outsideCopies: [],
        session: session([gone], [edit(join(gone, API_FILE), text)], ["branch-b"]),
        dataDir: x.dataDir,
        env: x.env,
      });
      const wtDir = join(x.dataDir.worktrees, "runG1-0");
      expect(p.codeState.basis).toBe("temp_worktree");
      expect(p.codeState.missingEditFiles).toEqual([]);
      expect(p.tempWorktrees).toEqual([wtDir]);
      expect(readFileSync(join(wtDir, API_FILE), "utf8")).toBe(text);
    });

    it("R85/R87: branch absent but the default copy already holds the session's after-content -> session_copy, no false missing", async () => {
      const x = await setup();
      const text = "export const onMain = true;\n";
      writeFileSync(join(x.shop.api, API_FILE), text);
      const gone = join(x.shop.api, ".claude/worktrees/w");
      const p = await prepareCode({
        runId: "runG2",
        workspace: x.workspace,
        repos: x.repos,
        outsideCopies: [],
        session: session([gone], [edit(join(gone, API_FILE), text)], ["no-such-branch"]),
        dataDir: x.dataDir,
        env: x.env,
      });
      expect(p.codeState.basis).toBe("session_copy");
      expect(p.codeState.missingEditFiles).toEqual([]);
      expect(p.tempWorktrees).toEqual([]);
    });

    it("R85/R87: a registered worktree that still exists keeps its own path", async () => {
      const x = await setup();
      const wt = join(x.shop.api, ".claude/worktrees/live");
      git(x.shop.api, x.env, "worktree", "add", "-q", "-b", "wt-live", wt);
      const text = "export const live = true;\n";
      writeFileSync(join(wt, API_FILE), text);
      git(wt, x.env, "commit", "-q", "-am", "live work");
      const repos = x.repos.map((r) => (r.defaultCopyPath === x.shop.api ? { ...r, copies: [...r.copies, { path: wt, kind: "worktree" as const, branch: "wt-live" }] } : r));
      const p = await prepareCode({
        runId: "runG3",
        workspace: x.workspace,
        repos,
        outsideCopies: [],
        session: session([wt], [edit(join(wt, API_FILE), text)], ["wt-live"]),
        dataDir: x.dataDir,
        env: x.env,
      });
      expect(p.codeState.basis).toBe("session_copy");
      expect(p.codeState.missingEditFiles).toEqual([]);
      const api = p.codeState.repos.find((r) => r.repoKey === x.repos[1]!.key)!;
      expect(api.copyPath).toBe(wt);
    });
  });

  it("R85/R87/R89: a session copy outside the root that was later deleted falls back to the default copy as base", async () => {
    const x = await setup();
    const copy2 = join(s.realDir("cfv-prep-out-"), "api2");
    git(x.shop.api, x.env, "worktree", "add", "-q", "-b", "feature2", copy2);
    const text = "export const inCopyTwo = true;\n";
    writeFileSync(join(copy2, API_FILE), text);
    git(copy2, x.env, "commit", "-q", "-am", "copy two work");
    rmSync(copy2, { recursive: true, force: true });
    const p = await prepareCode({
      runId: "runO",
      workspace: x.workspace,
      repos: x.repos,
      outsideCopies: [{ path: copy2, repoKey: null }],
      session: session([copy2], [edit(join(copy2, API_FILE), text)], ["feature2"]),
      dataDir: x.dataDir,
      env: x.env,
    });
    const wtDir = join(x.dataDir.worktrees, "runO-0");
    expect(p.codeState.basis).toBe("temp_worktree");
    expect(p.warnings).toEqual(["세션 브랜치의 임시 worktree에서 분석합니다."]);
    expect(p.tempWorktrees).toEqual([wtDir]);
    const api = p.codeState.repos.find((r) => r.repoKey === x.repos[1]!.key)!;
    expect(api).toMatchObject({ copyPath: wtDir, baseCopyPath: x.shop.api, usedTempWorktree: true });
    expect(existsSync(api.copyPath)).toBe(true);
    expect(p.addDirs).toEqual([wtDir]);
  });

  it("R87/R88: an edit outside the workspace root that belongs to no repo is skipped (counted in warnings, no path) and does not force current_fallback", async () => {
    const x = await setup();
    const text = "export const changed = 1;\n";
    writeFileSync(join(x.shop.api, API_FILE), text);
    const plan = join(x.home, ".claude/plans/x.md");
    mkdirSync(join(x.home, ".claude/plans"), { recursive: true });
    writeFileSync(plan, "# plan\n");
    const p = await prepareCode({
      runId: "runP",
      workspace: x.workspace,
      repos: x.repos,
      outsideCopies: [],
      session: session([x.shop.api], [edit(join(x.shop.api, API_FILE), text), edit(plan, "# plan\n")]),
      dataDir: x.dataDir,
      env: x.env,
    });
    expect(p.codeState.basis).toBe("session_copy");
    expect(p.codeState.missingEditFiles).toEqual([]);
    expect(p.codeState.skippedEditFiles).toEqual([plan]);
    expect(p.warnings).toEqual(["등록된 레포 밖 파일 1개는 수정 일치 확인에서 뺐습니다."]);
    expect(p.warnings.join("\n")).not.toContain(x.home);
  });

  it("R87: an edit under a registered outside copy that can no longer be tied to a repo stays missing (current_fallback), not skipped", async () => {
    const x = await setup();
    const copy2 = join(s.realDir("cfv-prep-out-"), "api2");
    git(x.shop.api, x.env, "worktree", "add", "-q", "--detach", copy2, "HEAD");
    rmSync(copy2, { recursive: true, force: true });
    git(x.shop.api, x.env, "worktree", "prune");
    const file = join(copy2, API_FILE);
    const p = await prepareCode({
      runId: "runQ",
      workspace: x.workspace,
      repos: x.repos,
      outsideCopies: [{ path: copy2, repoKey: null }],
      session: session([copy2], [edit(file, "export const gone = true;\n")]),
      dataDir: x.dataDir,
      env: x.env,
    });
    expect(p.codeState.basis).toBe("current_fallback");
    expect(p.codeState.missingEditFiles).toEqual([file]);
    expect(p.codeState.skippedEditFiles).toEqual([]);
  });

  describe("R223 deleted outside copy with a stored repo key", () => {
    /** An outside worktree of api on its own branch holding `text`, then deleted and pruned: git no longer names it. */
    function goneCopy(x: Awaited<ReturnType<typeof setup>>, text: string | null): string {
      const copy2 = join(s.realDir("cfv-prep-out-"), "api2");
      if (text === null) {
        git(x.shop.api, x.env, "worktree", "add", "-q", "--detach", copy2, "HEAD");
      } else {
        git(x.shop.api, x.env, "worktree", "add", "-q", "-b", "feature2", copy2);
        writeFileSync(join(copy2, API_FILE), text);
        git(copy2, x.env, "commit", "-q", "-am", "copy two work");
      }
      rmSync(copy2, { recursive: true, force: true });
      git(x.shop.api, x.env, "worktree", "prune");
      expect(git(x.shop.api, x.env, "worktree", "list", "--porcelain")).not.toContain(copy2);
      return copy2;
    }

    it("R223: a key of a registered repo ties it to that repo without the worktree list -> temp_worktree on the session branch", async () => {
      const x = await setup();
      const text = "export const inCopyTwo = true;\n";
      const copy2 = goneCopy(x, text);
      const p = await prepareCode({
        runId: "runK1",
        workspace: x.workspace,
        repos: x.repos,
        outsideCopies: [{ path: copy2, repoKey: x.repos[1]!.key }],
        session: session([copy2], [edit(join(copy2, API_FILE), text)], ["feature2"]),
        dataDir: x.dataDir,
        env: x.env,
      });
      const wtDir = join(x.dataDir.worktrees, "runK1-0");
      expect(p.codeState.basis).toBe("temp_worktree");
      expect(p.codeState.missingEditFiles).toEqual([]);
      expect(p.tempWorktrees).toEqual([wtDir]);
      expect(p.codeState.repos.find((r) => r.repoKey === x.repos[1]!.key)).toMatchObject({ copyPath: wtDir, baseCopyPath: x.shop.api, usedTempWorktree: true, targetBranch: "feature2" });
    });

    it("R223: a key of a registered repo whose default copy already holds the edit -> session_copy on the default copy", async () => {
      const x = await setup();
      const copy2 = goneCopy(x, null);
      const committed = readFileSync(join(x.shop.api, API_FILE), "utf8");
      const p = await prepareCode({
        runId: "runK2",
        workspace: x.workspace,
        repos: x.repos,
        outsideCopies: [{ path: copy2, repoKey: x.repos[1]!.key }],
        session: session([copy2], [edit(join(copy2, API_FILE), committed)]),
        dataDir: x.dataDir,
        env: x.env,
      });
      expect(p.codeState.basis).toBe("session_copy");
      expect(p.codeState.missingEditFiles).toEqual([]);
      expect(p.tempWorktrees).toEqual([]);
      expect(p.codeState.repos.find((r) => r.repoKey === x.repos[1]!.key)).toMatchObject({ copyPath: x.shop.api, baseCopyPath: x.shop.api, usedTempWorktree: false });
    });

    it("R223: a key of a repo that is not registered does not tie it -> current_fallback, as with no key", async () => {
      const x = await setup();
      const text = "export const inCopyTwo = true;\n";
      const copy2 = goneCopy(x, text);
      const file = join(copy2, API_FILE);
      const p = await prepareCode({
        runId: "runK3",
        workspace: x.workspace,
        repos: x.repos,
        outsideCopies: [{ path: copy2, repoKey: "no-such-repo-key" }],
        session: session([copy2], [edit(file, text)], ["feature2"]),
        dataDir: x.dataDir,
        env: x.env,
      });
      expect(p.codeState.basis).toBe("current_fallback");
      expect(p.codeState.missingEditFiles).toEqual([file]);
      expect(p.tempWorktrees).toEqual([]);
    });
  });

  describe("R89 fallbacks", () => {
    it("R89: cleans temp worktree and falls back with warning when branch lacks edits, unmapped file exists, or signal aborts", async () => {
      const x = await setup();
      const text = "export const onFeature = true;\n";
      git(x.shop.api, x.env, "checkout", "-q", "-b", "feature");
      writeFileSync(join(x.shop.api, API_FILE), text);
      git(x.shop.api, x.env, "commit", "-q", "-am", "feature work");
      git(x.shop.api, x.env, "checkout", "-q", "main");
      const common = { workspace: x.workspace, repos: x.repos, outsideCopies: [], dataDir: x.dataDir, env: x.env };
      const apiFile = join(x.shop.api, API_FILE);
      const wtDir = (id: string) => join(x.dataDir.worktrees, `${id}-0`);

      // (1) the branch does not hold the edit either.
      const a = await prepareCode({ ...common, runId: "runA", session: session([x.shop.api], [edit(apiFile, "nowhere\n")], ["feature"]) });
      expect(a.codeState.basis).toBe("current_fallback");
      expect(a.codeState.missingEditFiles).toEqual([apiFile]);
      expect(a.warnings).toEqual([`세션의 수정이 이 코드에 없음: ${apiFile}`]);
      expect(a.tempWorktrees).toEqual([]);
      expect(existsSync(wtDir("runA"))).toBe(false);
      expect(a.addDirs).toEqual([]);
      expect(a.repoCopies.find((r) => r.repoKey === x.repos[1]!.key)).toMatchObject({ copyPath: x.shop.api, usedTempWorktree: false });

      // (2) the branch would match, but another edit inside the workspace root maps to no registered repo.
      const stray = join(x.base, "stray.txt");
      writeFileSync(stray, "x");
      const b = await prepareCode({ ...common, runId: "runB", session: session([x.shop.api], [edit(apiFile, text), edit(stray, "x")], ["feature"]) });
      expect(b.codeState.basis).toBe("current_fallback");
      expect(b.codeState.missingEditFiles.sort()).toEqual([apiFile, stray].sort());
      expect(existsSync(wtDir("runB"))).toBe(false);
      expect(b.tempWorktrees).toEqual([]);

      // (3) aborted: the run ends as cancelled whatever this answers (R355), so only what is left behind counts.
      const ac = new AbortController();
      ac.abort();
      const c = await prepareCode({ ...common, runId: "runC", session: session([x.shop.api], [edit(apiFile, text)], ["feature"]), signal: ac.signal });
      expect(existsSync(wtDir("runC"))).toBe(false);
      expect(c.tempWorktrees).toEqual([]);
      expect(git(x.shop.api, x.env, "worktree", "list", "--porcelain")).not.toContain("worktrees");
    });

    it("R89: cleans up after a copy that could not be made and gives the next repo a fresh folder name", async () => {
      const x = await setup();
      // Both api and worker hold the session's edit only on branch "feature".
      const text = "export const onFeature = true;\n";
      const workerFile = join(x.shop.worker, "src/worker.ts");
      for (const [repo, file] of [[x.shop.api, join(x.shop.api, API_FILE)], [x.shop.worker, workerFile]] as const) {
        git(repo, x.env, "checkout", "-q", "-b", "feature");
        writeFileSync(file, text);
        git(repo, x.env, "commit", "-q", "-am", "feature work");
        git(repo, x.env, "checkout", "-q", "main");
      }
      // A leftover folder at the first name makes the copy of api fail.
      const first = join(x.dataDir.worktrees, "runE-0");
      mkdirSync(first, { recursive: true });
      writeFileSync(join(first, "debris"), "x");
      const real = execFileSync("/bin/sh", ["-c", "command -v git"], { env: x.env, encoding: "utf8" }).trim();
      const calls = join(x.home, "calls");
      writeFileSync(join(t!.fakeBin, "git"), `#!/bin/sh\necho "$*" >> "${calls}"\nexec "${real}" "$@"\n`, { mode: 0o755 });

      const p = await prepareCode({
        runId: "runE",
        workspace: x.workspace,
        repos: x.repos,
        outsideCopies: [],
        session: session([x.shop.api], [edit(join(x.shop.api, API_FILE), text), edit(workerFile, text)], ["feature"]),
        dataDir: x.dataDir,
        env: x.env,
      });
      expect(p.codeState.basis).toBe("current_fallback");
      const made = readFileSync(calls, "utf8").split("\n").filter((l) => l.includes(" checkout ")).map((l) => /(runE-\d+)/.exec(l)?.[1]);
      expect(made).toEqual(["runE-1"]);
      expect(readdirSync(x.dataDir.worktrees)).toEqual([]);
      for (const repo of [x.shop.api, x.shop.worker]) expect(git(repo, x.env, "worktree", "list", "--porcelain")).not.toContain("runE-");
    });

    it("R89: does not try a temp worktree when an edit maps to no registered repo", async () => {
      const x = await setup();
      const text = "export const onFeature = true;\n";
      git(x.shop.api, x.env, "checkout", "-q", "-b", "feature");
      writeFileSync(join(x.shop.api, API_FILE), text);
      git(x.shop.api, x.env, "commit", "-q", "-am", "feature work");
      git(x.shop.api, x.env, "checkout", "-q", "main");
      const stray = join(x.base, "stray.txt");
      writeFileSync(stray, "x");
      const trace = join(x.home, "git-trace.log");
      writeFileSync(join(x.home, ".gitconfig"), `[trace2]\n\tnormalTarget = ${trace}\n`);
      const p = await prepareCode({
        runId: "runU",
        workspace: x.workspace,
        repos: x.repos,
        outsideCopies: [],
        session: session([x.shop.api], [edit(join(x.shop.api, API_FILE), text), edit(stray, "x")], ["feature"]),
        dataDir: x.dataDir,
        env: x.env,
      });
      expect(p.codeState.basis).toBe("current_fallback");
      expect(readFileSync(trace, "utf8")).not.toMatch(/ start .*worktree add /);
    });

    it("R89: falls back without creating a worktree when the session branch does not exist locally", async () => {
      const x = await setup();
      const apiFile = join(x.shop.api, API_FILE);
      const p = await prepareCode({
        runId: "runD",
        workspace: x.workspace,
        repos: x.repos,
        outsideCopies: [],
        session: session([x.shop.api], [edit(apiFile, "nowhere\n")], ["no-such-branch"]),
        dataDir: x.dataDir,
        env: x.env,
      });
      expect(p.codeState.basis).toBe("current_fallback");
      expect(p.tempWorktrees).toEqual([]);
      expect(existsSync(join(x.dataDir.worktrees, "runD-0"))).toBe(false);
    });
  });
});
