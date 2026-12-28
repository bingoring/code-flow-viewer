import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrepareCodeError } from "../../../src/server/analysis/prepareCode";
import { copiesFor, sourcesNow, type ReadRun } from "../../../src/server/explain/copies";
import { loadExplainedRun } from "../../../src/server/store/explainStore";
import type { RepoCodeState } from "../../../src/shared/api";
import { exampleGit, makeGitRepo } from "../../helpers/exampleRepos";
import { commitOf, edit, LIBRARY_FILES, makeLibrary, RUN_ID, type Library } from "../../helpers/explainBench";
import { scratch } from "../../helpers/scratch";
import { makeTestHome, type TestHome } from "../../helpers/testHome";

const s = scratch();
let t: TestHome;
beforeEach(() => void (t = makeTestHome()));
afterEach(() => {
  s.cleanup();
  t.cleanup();
});

const readRun = (x: Library): ReadRun => ({ ...loadExplainedRun(x.db, RUN_ID)!, workspaceRoot: x.root });
async function copies(x: Library, signal = new AbortController().signal) {
  const temp: string[] = [];
  const made = await copiesFor(x.db, readRun(x), { dataDir: x.dataDir, env: t.env, signal, temp });
  return { ...made, temp };
}
/** Everything in a folder with its size, its time and its text. */
const contentsOf = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .sort()
    .map((n) => {
      const st = statSync(join(dir, n));
      return st.isDirectory() ? `${n}/` : `${n} ${st.mtimeMs} ${readFileSync(join(dir, n), "latin1")}`;
    });

/** The library, read from a temporary copy of the branch `side`, whose `due.ts` is not the one on main. */
function onBranch(more: Partial<RepoCodeState> = {}): Library {
  const x = makeLibrary(s, t, { state: { library: { usedTempWorktree: true, copyPath: "/gone/r-0", targetBranch: "side" } } });
  exampleGit(x.repo.library!, ["branch", "side"], t.env);
  edit(x.repo.library!, "src/due.ts");
  exampleGit(x.repo.library!, ["commit", "-qam", "later"], t.env);
  const state = readRun(x).repos.map((r) => (r.repoKey === "library" ? { ...r, ...more } : r));
  x.db.prepare("UPDATE analysis_runs SET code_state_json = ? WHERE id = ?").run(JSON.stringify({ basis: "as_is", repos: state, missingEditFiles: [], skippedEditFiles: [] }), RUN_ID);
  return x;
}

describe("copiesFor (R453, R455)", () => {
  it("reads every registered repo, also one registered after the analysis, and names those outside the workspace folder", async () => {
    const x = makeLibrary(s, t);
    const outside = join(s.realDir("cfv-outside-"), "fees");
    makeGitRepo(outside, { "src/fee.ts": "export const fee = 1;\n" }, { env: t.env });
    x.register({ ...x.repo, fees: outside });
    const { repos, sources, addDirs, temp } = await copies(x);
    expect(repos).toEqual([
      { repoKey: "desk", displayName: "desk", copyPath: x.repo.desk },
      { repoKey: "fees", displayName: "fees", copyPath: outside },
      { repoKey: "library", displayName: "library", copyPath: x.repo.library },
    ]);
    expect(sources.get("fees")).toEqual({ root: outside });
    expect(addDirs).toEqual([outside]);
    expect(temp).toEqual([]);
  });

  it("makes a temporary copy again from the stored commit, though the branch went on, and writes nothing into the repo", async () => {
    const x = onBranch();
    exampleGit(x.repo.library!, ["branch", "-D", "side"], t.env);
    const before = contentsOf(x.repo.library!);
    const { repos, sources, addDirs, temp } = await copies(x);
    const dir = join(x.dataDir.worktrees, readdirSync(x.dataDir.worktrees)[0]!);
    expect(temp).toEqual([dir]);
    expect(dir).toContain(`explain-${RUN_ID}-`);
    expect(repos.find((r) => r.repoKey === "library")!.copyPath).toBe(dir);
    expect(sources.get("library")).toEqual({ root: dir });
    expect(addDirs).toEqual([dir]);
    expect(readFileSync(join(dir, "src/due.ts"), "utf8")).toBe(LIBRARY_FILES.library!["src/due.ts"]);
    expect(contentsOf(x.repo.library!)).toEqual(before);
    // The estimate needs no folder.
    expect((await sourcesNow(x.db, readRun(x), t.env)).get("library")).toBe("same");
  });

  it("finds the commit in the copy the run made it from when the default copy does not have it", async () => {
    const x = onBranch();
    const clone = join(x.root, "clone");
    makeGitRepo(clone, { "src/due.ts": "other\n" }, { env: t.env });
    x.register({ desk: x.repo.desk!, library: clone });
    const { sources, temp } = await copies(x);
    expect(temp.map((d) => existsSync(d))).toEqual([false, true]);
    expect(sources.get("library")).toEqual({ root: temp[1] });
    expect((await sourcesNow(x.db, readRun(x), t.env)).get("library")).toBe("same");
  });

  it("still reads the repo for the other steps when the commit is gone, and leaves no folder behind", async () => {
    const x = onBranch({ commit: "0".repeat(40) });
    const { repos, sources, temp } = await copies(x);
    expect(sources.get("library")).toBe("commit_gone");
    expect(repos.find((r) => r.repoKey === "library")!.copyPath).toBe(x.repo.library);
    expect(temp.filter((d) => existsSync(d))).toEqual([]);
    expect(readdirSync(x.dataDir.worktrees)).toEqual([]);
    expect((await sourcesNow(x.db, readRun(x), t.env)).get("library")).toBe("commit_gone");
  });

  it("never gives git a stored commit that is no hash", async () => {
    const x = onBranch({ commit: "--output=x" });
    expect((await copies(x)).sources.get("library")).toBe("commit_gone");
    expect((await sourcesNow(x.db, readRun(x), t.env)).get("library")).toBe("commit_gone");
  });

  it("has no source for a repo whose folder is gone or that is no longer registered", async () => {
    const x = makeLibrary(s, t);
    renameSync(x.repo.desk!, `${x.repo.desk}-away`);
    expect((await copies(x)).sources.get("desk")).toBe("repo_missing");
    x.register({ library: x.repo.library! });
    const { repos, sources } = await copies(x);
    expect(repos.map((r) => r.repoKey)).toEqual(["library"]);
    expect(sources.has("desk")).toBe(false);
  });

  it("refuses a copy that holds the data folder, and makes nothing then", async () => {
    const x = onBranch();
    x.register({ ...x.repo, home: t.home });
    await expect(copies(x)).rejects.toThrow(PrepareCodeError);
    expect(readdirSync(x.dataDir.worktrees)).toEqual([]);
    x.register(x.repo);
    const inHome: ReadRun = { ...readRun(x), workspaceRoot: t.home };
    await expect(copiesFor(x.db, inHome, { dataDir: x.dataDir, env: t.env, signal: new AbortController().signal, temp: [] })).rejects.toThrow(/데이터 폴더/);
  });

  it("makes no folder after a stop", async () => {
    const x = onBranch();
    const { temp } = await copies(x, AbortSignal.abort());
    expect(temp).toEqual([]);
    expect(readdirSync(x.dataDir.worktrees)).toEqual([]);
  });

  it("is not stopped by the folder that a job of the same run left when it was killed, and leaves it alone", async () => {
    const x = onBranch();
    const left = (await copies(x)).temp[0]!;
    writeFileSync(join(left, "mine"), "");
    const { sources, temp } = await copies(x);
    expect(sources.get("library")).toEqual({ root: temp[0] });
    expect([temp.includes(left), existsSync(join(left, "mine"))]).toEqual([false, true]);
  });
});

it("the commit of the run is the one that is read, not the one the branch has now", async () => {
  const x = onBranch();
  const commit = readRun(x).repos.find((r) => r.repoKey === "library")!.commit;
  expect(commit).not.toBe(commitOf(x.repo.library!, t));
  const { temp } = await copies(x);
  expect(commitOf(temp[0]!, t)).toBe(commit);
});
