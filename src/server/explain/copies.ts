import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { RepoCodeState } from "../../shared/api";
import { assertApartFromData } from "../analysis/prepareCode";
import { hasCommit, makeTempCopy, removeTempCopy } from "../analysis/worktree";
import type { DataDir } from "../dataDir";
import { chooseCopies } from "../flow/copies";
import { isInsideOrEqual } from "../paths";
import { listRepos } from "../store/workspaceStore";
import type { StepSource } from "./pick";

// R453, R455: the folders that the explaining calls read.

export interface ReadRun {
  runId: string;
  workspaceId: number;
  workspaceRoot: string;
  /** The copies the run read. */
  repos: RepoCodeState[];
}

export interface ReadableRepo {
  repoKey: string;
  displayName: string;
  copyPath: string;
}

export interface ReadCopies {
  /** Every registered repo that has a folder. */
  repos: ReadableRepo[];
  /** What the steps of each repo are compared with. */
  sources: Map<string, StepSource>;
  /** The folders outside the workspace folder. */
  addDirs: string[];
}

/** The registered repos, the copy of each that is there now, and the commit of the run when it was read from a temporary copy. */
async function reposOf(db: DatabaseSync, run: ReadRun) {
  const registered = listRepos(db, run.workspaceId);
  const chosen = await chooseCopies(db, run, registered.map((r) => r.key));
  const ofRun = new Map(run.repos.map((r) => [r.repoKey, r]));
  return registered.map(({ key, displayName }) => {
    const own = ofRun.get(key);
    return { repoKey: key, displayName, root: chosen.get(key)?.root ?? null, temp: own?.usedTempWorktree ? { commit: own.commit, base: own.baseCopyPath } : null };
  });
}

/** R453: where the commit of a temporary copy can be: in the copy that is there now, or in the one the run made it from. */
const homesOf = (root: string | null, base: string): string[] => [...new Set([...(root === null ? [] : [root]), base])];

/**
 * R453, R455: chooses the folders, and makes those of the run that were temporary again. `temp` gets every folder that is
 * made, for the caller to remove, also when this throws. Throws PrepareCodeError when a folder holds the data folder.
 */
export async function copiesFor(
  db: DatabaseSync,
  run: ReadRun,
  o: { dataDir: DataDir; env: NodeJS.ProcessEnv; signal: AbortSignal; temp: string[] },
): Promise<ReadCopies> {
  const { dataDir, env, signal, temp: made } = o;
  const all = await reposOf(db, run);
  await assertApartFromData([run.workspaceRoot, ...all.flatMap((r) => r.root ?? [])], dataDir.root);
  const repos: ReadableRepo[] = [];
  const sources = new Map<string, StepSource>();
  // A folder name never comes twice: not after one that failed, and not where a job that was killed left its own.
  const mark = randomBytes(4).toString("hex");
  let next = 0;
  for (const { repoKey, displayName, root, temp } of all) {
    let again: string | null = null;
    for (const home of temp === null ? [] : homesOf(root, temp.base)) {
      if (again !== null || signal.aborted) break;
      const dir = join(dataDir.worktrees, `explain-${run.runId}-${mark}-${next++}`);
      made.push(dir);
      if ((await makeTempCopy(home, dir, temp!.commit, env, signal)) !== null) again = dir;
      else await removeTempCopy(dir);
    }
    const copyPath = again ?? root;
    sources.set(repoKey, temp !== null && again === null ? "commit_gone" : copyPath === null ? "repo_missing" : { root: copyPath });
    if (copyPath !== null) repos.push({ repoKey, displayName, copyPath });
  }
  return { repos, sources, addDirs: [...new Set(repos.map((r) => r.copyPath).filter((p) => !isInsideOrEqual(p, run.workspaceRoot)))] };
}

/** R475: the same without making a folder: a commit that is there holds what the run read. */
export async function sourcesNow(db: DatabaseSync, run: ReadRun, env: NodeJS.ProcessEnv): Promise<Map<string, StepSource>> {
  const sources = new Map<string, StepSource>();
  for (const { repoKey, root, temp } of await reposOf(db, run)) {
    let source: StepSource = root === null ? "repo_missing" : { root };
    if (temp !== null) {
      source = "commit_gone";
      for (const home of homesOf(root, temp.base)) if (source !== "same" && (await hasCommit(home, temp.commit, env))) source = "same";
    }
    sources.set(repoKey, source);
  }
  return sources;
}
