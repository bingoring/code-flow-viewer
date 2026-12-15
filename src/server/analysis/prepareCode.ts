import { promises as fs } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { CodeBasis, CodeState, FileEdit, RepoCodeState, ScanResult, SessionRead, Workspace } from "../../shared/api";
import type { DataDir } from "../dataDir";
import { isInsideOrEqual, realPathWithMissingTail } from "../paths";
import { identifyRepoAt, type IdentifyResult } from "../repos/repoKey";
import { addDetachedWorktree, hasLocalBranch, readRepoGitState, removeTempWorktree } from "./worktree";

export class PrepareCodeError extends Error {
  readonly failureCode = "start_check_failed" as const;
}

export interface RepoCopy {
  repoKey: string;
  displayName: string;
  copyPath: string;
  baseCopyPath: string;
  usedTempWorktree: boolean;
}

export interface TempWorktree {
  baseCopy: string;
  wtDir: string;
}

export interface PreparedCode {
  codeState: CodeState;
  repoCopies: RepoCopy[];
  /** R90: final copy paths outside the workspace root (after temp worktrees and fallbacks are decided). */
  addDirs: string[];
  warnings: string[];
  tempWorktrees: TempWorktree[];
}

export interface PrepareCodeInput {
  runId: string;
  workspace: Workspace;
  repos: ScanResult["repos"];
  /** Registered copy paths outside the workspace root (2-2 outside_copies). */
  outsideCopies: string[];
  session: SessionRead;
  dataDir: DataDir;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

interface Mapped {
  edit: FileEdit;
  repoKey: string;
  relPath: string;
}

const EMPTY_REPOS_MESSAGE = "등록된 레포가 없습니다. 먼저 작업 폴더 레포를 찾으세요.";

/** R88: target edits whose selected-copy file differs (or cannot be read). Paths are FileEdit.path values. */
async function findMismatches(mapped: Mapped[], copyOf: Map<string, string>): Promise<string[]> {
  const out: string[] = [];
  for (const m of mapped) {
    const after = m.edit.after;
    if (after.state !== "known") continue;
    const file = join(copyOf.get(m.repoKey)!, m.relPath);
    let ok: boolean;
    try {
      const text = await fs.readFile(file, "utf8");
      ok = after.text !== null && text === after.text;
    } catch (e) {
      ok = after.text === null && (e as NodeJS.ErrnoException).code === "ENOENT";
    }
    if (!ok) out.push(m.edit.path);
  }
  return out;
}

/** W3, R87~R90. Throws PrepareCodeError for a workspace without repos; other thrown errors have already cleaned up temp worktrees. */
export async function prepareCode(input: PrepareCodeInput): Promise<PreparedCode> {
  const { runId, workspace, repos, session, dataDir, env, signal } = input;
  if (repos.length === 0) throw new PrepareCodeError(EMPTY_REPOS_MESSAGE);

  const registered = new Set(repos.map((r) => r.key));
  const identCache = new Map<string, IdentifyResult>();
  const identify = async (dir: string): Promise<IdentifyResult> => {
    let r = identCache.get(dir);
    if (!r) identCache.set(dir, (r = await identifyRepoAt(dir, env)));
    return r;
  };

  // Known copy paths -> repo key, for the longest-prefix fallback.
  const known: { path: string; repoKey: string }[] = [];
  for (const r of repos) {
    for (const p of [r.defaultCopyPath, ...r.copies.map((c) => c.path)]) known.push({ path: p, repoKey: r.key });
  }
  for (const p of input.outsideCopies) {
    const id = await identify(p);
    if (id.ok && registered.has(id.key)) known.push({ path: p, repoKey: id.key });
  }

  /** R87: (repoKey, topLevel) of a path; null when it belongs to no registered repo. */
  const locate = async (path: string, isFile: boolean): Promise<{ repoKey: string; topLevel: string; real: string } | null> => {
    const real = await realPathWithMissingTail(path);
    const id = await identify(isFile ? dirname(real) : real);
    if (id.ok) return registered.has(id.key) ? { repoKey: id.key, topLevel: id.topLevel, real } : null;
    let best: { path: string; repoKey: string } | null = null;
    for (const k of known) {
      if (isInsideOrEqual(real, k.path) && (best === null || k.path.length > best.path.length)) best = k;
    }
    return best ? { repoKey: best.repoKey, topLevel: best.path, real } : null;
  };

  // Count references per (repo, topLevel); ties go to the latest reference.
  const refs = new Map<string, Map<string, { count: number; last: number }>>();
  let tick = 0;
  const note = (repoKey: string, topLevel: string): void => {
    const per = refs.get(repoKey) ?? new Map();
    refs.set(repoKey, per);
    const cur = per.get(topLevel) ?? { count: 0, last: 0 };
    per.set(topLevel, { count: cur.count + 1, last: ++tick });
  };
  for (const cwd of session.summary.cwds) {
    const loc = await locate(cwd, false);
    if (loc) note(loc.repoKey, loc.topLevel);
  }

  const mapped: Mapped[] = [];
  const unmapped: string[] = [];
  const skipped: string[] = [];
  for (const edit of session.fileEdits) {
    const isTarget = edit.after.state === "known" && !edit.shellMentionAfterLastEdit;
    const loc = await locate(edit.path, true);
    if (loc) note(loc.repoKey, loc.topLevel);
    if (!isTarget) {
      skipped.push(edit.path);
    } else if (loc) {
      mapped.push({ edit, repoKey: loc.repoKey, relPath: relative(loc.topLevel, loc.real) });
    } else {
      unmapped.push(edit.path);
    }
  }

  const baseOf = new Map<string, string>();
  for (const r of repos) {
    let best: { top: string; count: number; last: number } | null = null;
    for (const [top, v] of refs.get(r.key) ?? []) {
      if (best === null || v.count > best.count || (v.count === best.count && v.last > best.last)) best = { top, ...v };
    }
    baseOf.set(r.key, best?.top ?? r.defaultCopyPath);
  }
  const copyOf = new Map(baseOf);

  const created: { repoKey: string; baseCopy: string; wtDir: string; branch: string }[] = [];
  const cleanup = async (): Promise<void> => {
    for (const w of created.splice(0)) await removeTempWorktree(w.baseCopy, w.wtDir, env);
    for (const [k, v] of baseOf) copyOf.set(k, v);
  };

  const warnings: string[] = [];
  let basis: CodeBasis;
  let missing: string[] = [];
  let targetBranch: string | null = null;
  let repoStates: RepoCodeState[];
  try {
    const mismatches = await findMismatches(mapped, copyOf);
    if (mismatches.length === 0 && unmapped.length === 0) {
      basis = "session_copy";
    } else {
      const branch = [...session.summary.branches].reverse().find((b) => b !== "") ?? null;
      if (branch !== null && mismatches.length > 0) {
        const mismatchSet = new Set(mismatches);
        const wanted = [...new Set(mapped.filter((m) => mismatchSet.has(m.edit.path)).map((m) => m.repoKey))];
        // Folder names never repeat within a run, even after a failed add.
        let nextWt = 0;
        for (const repoKey of wanted) {
          const baseCopy = copyOf.get(repoKey)!;
          if (!(await hasLocalBranch(baseCopy, branch, env))) continue;
          const wtDir = join(dataDir.worktrees, `${runId}-${nextWt++}`);
          if (!(await addDetachedWorktree(baseCopy, wtDir, branch, env))) {
            // A failed or timed-out add can leave a partial folder and a locked registration behind.
            await removeTempWorktree(baseCopy, wtDir, env);
            continue;
          }
          created.push({ repoKey, baseCopy, wtDir, branch });
          copyOf.set(repoKey, wtDir);
          if (signal?.aborted) break;
        }
      }
      const after = created.length > 0 && !signal?.aborted ? await findMismatches(mapped, copyOf) : mismatches;
      if (created.length > 0 && after.length === 0 && unmapped.length === 0 && !signal?.aborted) {
        basis = "temp_worktree";
        targetBranch = created[0]!.branch;
        warnings.push("세션 브랜치의 임시 worktree에서 분석합니다.");
      } else {
        await cleanup();
        basis = "current_fallback";
        missing = [...new Set([...mismatches, ...unmapped])];
        warnings.push(`세션의 수정이 이 코드에 없음: ${missing.join(", ")}`);
      }
    }

    // R90: commit, branch, dirty of the final copies.
    repoStates = [];
    for (const r of repos) {
      const copyPath = copyOf.get(r.key)!;
      const used = created.some((w) => w.repoKey === r.key);
      const st = await readRepoGitState(copyPath, env);
      if (!st) warnings.push(`코드 상태를 읽지 못했습니다: ${r.displayName}`);
      repoStates.push({
        repoKey: r.key,
        displayName: r.displayName,
        copyPath,
        baseCopyPath: baseOf.get(r.key)!,
        usedTempWorktree: used,
        commit: st?.commit ?? "",
        branch: st?.branch ?? null,
        targetBranch: used ? targetBranch : null,
        dirty: st?.dirty ?? false,
      });
    }
  } catch (err) {
    await cleanup();
    throw err;
  }

  // W3 step 9: computed after temp worktrees and fallbacks are final.
  const addDirs = [...new Set(repoStates.map((r) => r.copyPath).filter((p) => !isInsideOrEqual(p, workspace.root)))];
  return {
    codeState: { basis, repos: repoStates, missingEditFiles: missing, skippedEditFiles: skipped },
    repoCopies: repoStates.map(({ repoKey, displayName, copyPath, baseCopyPath, usedTempWorktree }) => ({ repoKey, displayName, copyPath, baseCopyPath, usedTempWorktree })),
    addDirs,
    warnings,
    tempWorktrees: created.map((w) => ({ baseCopy: w.baseCopy, wtDir: w.wtDir })),
  };
}
