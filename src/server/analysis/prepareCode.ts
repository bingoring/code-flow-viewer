import { existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { CodeBasis, CodeState, FileEdit, RepoCodeState, ScanResult, SessionRead, Workspace } from "../../shared/api";
import type { DataDir } from "../dataDir";
import { foldersOverlap, isInsideOrEqual, realPathOrSelf, realPathWithMissingTail } from "../paths";
import { identifyRepoAt, type IdentifyResult } from "../repos/repoKey";
import { toLf } from "../sessions/fileEdits";
import { blobSha1OfBytes, readBlob } from "../verify/codeReader";
import { hasLocalBranch, listWorktreePaths, makeTempCopy, readRepoGitState, removeTempCopy } from "./worktree";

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

export interface PreparedCode {
  codeState: CodeState;
  repoCopies: RepoCopy[];
  /** R90: final copy paths outside the workspace root (after temp worktrees and fallbacks are decided). */
  addDirs: string[];
  warnings: string[];
  /** The temporary copies that the end of the run removes. */
  tempWorktrees: string[];
}

export interface PrepareCodeInput {
  runId: string;
  workspace: Workspace;
  repos: ScanResult["repos"];
  /** Registered copies outside the workspace root (2-2 outside_copies) with the key of the repo that made them (R223; null before migration 6). */
  outsideCopies: { path: string; repoKey: string | null }[];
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
const DATA_FOLDER_MESSAGE = "분석기가 읽을 폴더에 이 프로그램의 데이터 폴더(~/.code-flow-viewer)가 들어 있습니다. 데이터 폴더를 품지 않는 더 좁은 폴더를 작업 폴더로 등록하세요.";

/** R370: the analyzer reads these folders, and the data folder holds the access key and every stored session. Throws PrepareCodeError. */
export async function assertApartFromData(paths: string[], dataRoot: string): Promise<void> {
  for (const path of paths) if (await foldersOverlap(path, dataRoot)) throw new PrepareCodeError(DATA_FOLDER_MESSAGE);
}

/** R88: target edits whose selected-copy file differs (or cannot be read). Paths are FileEdit.path values. */
async function findMismatches(mapped: Mapped[], copyOf: Map<string, string>, signal?: AbortSignal): Promise<string[]> {
  const out: string[] = [];
  for (const m of mapped) {
    if (signal?.aborted) break;
    const after = m.edit.after;
    if (after.state !== "known") continue;
    const file = join(copyOf.get(m.repoKey)!, m.relPath);
    let ok: boolean;
    try {
      // R369: not readFile, which waits forever on a FIFO, and with it the run, its cancel and the stop of the server.
      const blob = await readBlob(file);
      // R376: `after` has LF line ends, whichever the file has. The bytes are compared: those that are no UTF-8 all read as
      // U+FFFD, so a text with one says nothing about them. A file whose bytes are not kept is told by its hash.
      const sameHash = (text: string): boolean => blob.sha1 === blobSha1OfBytes(Buffer.from(text));
      const isSame = (text: string): boolean =>
        blob.content ? Buffer.from(toLf(blob.content.toString("latin1")), "latin1").equals(Buffer.from(text)) : sameHash(text) || sameHash(text.replaceAll("\n", "\r\n"));
      ok = after.text !== null && isSame(after.text);
    } catch (e) {
      ok = after.text === null && (e as NodeJS.ErrnoException).code === "ENOENT";
    }
    if (!ok) out.push(m.edit.path);
  }
  return out;
}

const CLAUDE_WORKTREES = join(".claude", "worktrees");

/** R85, R87: the folder `<top>/.claude/worktrees/<name>` when `real` lies in it and the folder no longer exists; else null. */
function goneClaudeWorktree(topLevel: string, real: string): string | null {
  const parts = relative(topLevel, real).split(sep);
  if (parts.length < 3 || join(parts[0]!, parts[1]!) !== CLAUDE_WORKTREES || parts[2] === "") return null;
  const dir = join(topLevel, CLAUDE_WORKTREES, parts[2]!);
  return existsSync(dir) ? null : dir;
}

/**
 * W3, R87~R90. Throws PrepareCodeError for a workspace without repos; other thrown errors have already cleaned up temp
 * copies. R355: an abort ends the call of git that runs and starts no further one. What it answers then is of no use, but
 * for the copies to remove.
 */
export async function prepareCode(input: PrepareCodeInput): Promise<PreparedCode> {
  const { runId, workspace, repos, session, dataDir, env, signal } = input;
  if (repos.length === 0) throw new PrepareCodeError(EMPTY_REPOS_MESSAGE);
  await assertApartFromData([workspace.root], dataDir.root);

  const registered = new Set(repos.map((r) => r.key));
  const identCache = new Map<string, IdentifyResult>();
  const identify = async (dir: string): Promise<IdentifyResult> => {
    let r = identCache.get(dir);
    if (!r) identCache.set(dir, (r = await identifyRepoAt(dir, env, { signal })));
    return r;
  };

  // Known copy paths -> repo key, for the longest-prefix match.
  const known: { path: string; repoKey: string }[] = [];
  const defaultOf = new Map<string, string>();
  for (const r of repos) {
    defaultOf.set(r.key, r.defaultCopyPath);
    for (const p of [r.defaultCopyPath, ...r.copies.map((c) => c.path)]) known.push({ path: p, repoKey: r.key });
  }
  // An outside copy is tied to a repo by its own top level. A deleted one by its stored repo key when that repo is
  // registered (R223); otherwise only by the worktree list of a repo that still names it.
  const goneOutside: string[] = [];
  for (const { path: p, repoKey } of input.outsideCopies) {
    if (signal?.aborted) break;
    if (!existsSync(p)) {
      if (repoKey !== null && registered.has(repoKey)) known.push({ path: p, repoKey });
      else goneOutside.push(p);
      continue;
    }
    const id = await identify(p);
    if (id.ok && id.topLevel === p && registered.has(id.key)) known.push({ path: p, repoKey: id.key });
  }
  if (goneOutside.length > 0) {
    for (const r of repos) {
      if (signal?.aborted) break;
      if (!existsSync(r.defaultCopyPath)) continue;
      const listed = new Set(await listWorktreePaths(r.defaultCopyPath, env, signal));
      for (const p of goneOutside) if (listed.has(p)) known.push({ path: p, repoKey: r.key });
    }
  }

  /**
   * R85, R87: repo key, the edit's own root (for relPath) and the copy to use as base; null when it belongs to no registered repo.
   * A registered copy deeper than the identified top level is a copy whose folder is gone: identify climbed past it.
   * A gone copy keeps its path as root, and the repo's default copy becomes the base.
   */
  const locate = async (real: string, isFile: boolean): Promise<{ repoKey: string; topLevel: string; base: string } | null> => {
    const id = await identify(isFile ? dirname(real) : real);
    let best: { path: string; repoKey: string } | null = null;
    for (const k of known) {
      if (isInsideOrEqual(real, k.path) && (best === null || k.path.length > best.path.length)) best = k;
    }
    if (best !== null && (!id.ok || (best.path !== id.topLevel && isInsideOrEqual(best.path, id.topLevel)))) {
      return { repoKey: best.repoKey, topLevel: best.path, base: existsSync(best.path) ? best.path : defaultOf.get(best.repoKey)! };
    }
    if (id.ok && registered.has(id.key)) {
      // Claude Code convention: a gone `<top>/.claude/worktrees/<name>` keeps its own folder as root, so relPath is repo-relative.
      const gone = goneClaudeWorktree(id.topLevel, real);
      if (gone !== null) return { repoKey: id.key, topLevel: gone, base: id.topLevel };
      return { repoKey: id.key, topLevel: id.topLevel, base: id.topLevel };
    }
    return null;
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
    if (signal?.aborted) break;
    const loc = await locate(await realPathWithMissingTail(cwd), false);
    if (loc) note(loc.repoKey, loc.base);
  }

  const mapped: Mapped[] = [];
  const unmapped: string[] = [];
  const skipped: string[] = [];
  // 2-3 ruling: a target edit outside the workspace root that maps to no repo (a plan or settings file) is skipped, not missing.
  let skippedOutside = 0;
  for (const edit of session.fileEdits) {
    if (signal?.aborted) break;
    const isTarget = edit.after.state === "known" && !edit.shellMentionAfterLastEdit;
    const real = await realPathWithMissingTail(edit.path);
    const loc = await locate(real, true);
    if (loc) note(loc.repoKey, loc.base);
    if (!isTarget) {
      skipped.push(edit.path);
    } else if (loc) {
      mapped.push({ edit, repoKey: loc.repoKey, relPath: relative(loc.topLevel, real) });
    } else if (!isInsideOrEqual(real, workspace.root) && !input.outsideCopies.some((c) => isInsideOrEqual(real, c.path))) {
      // Outside the root and under no registered copy. Under an outside copy that can no longer be tied to a repo, it stays missing.
      skipped.push(edit.path);
      skippedOutside++;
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

  const created: { repoKey: string; dir: string; branch: string; commit: string }[] = [];
  /** What could not be removed: the end of the run tries again. */
  const stuck: string[] = [];
  const remove = async (dir: string): Promise<void> => {
    if (!(await removeTempCopy(dir))) stuck.push(dir);
  };
  const cleanup = async (): Promise<void> => {
    for (const c of created.splice(0)) await remove(c.dir);
    for (const [k, v] of baseOf) copyOf.set(k, v);
  };

  // Only a count: these paths are often under the home folder.
  const warnings: string[] = skippedOutside > 0 ? [`등록된 레포 밖 파일 ${skippedOutside}개는 수정 일치 확인에서 뺐습니다.`] : [];
  let basis: CodeBasis;
  let missing: string[] = [];
  let targetBranch: string | null = null;
  let repoStates: RepoCodeState[];
  try {
    const mismatches = await findMismatches(mapped, copyOf, signal);
    if (mismatches.length === 0 && unmapped.length === 0) {
      basis = "session_copy";
    } else {
      const branch = [...session.summary.branches].reverse().find((b) => b !== "") ?? null;
      // A temp copy cannot fix an edit that maps to no repo, so none is made then.
      if (branch !== null && mismatches.length > 0 && unmapped.length === 0) {
        const mismatchSet = new Set(mismatches);
        const wanted = [...new Set(mapped.filter((m) => mismatchSet.has(m.edit.path)).map((m) => m.repoKey))];
        // Folder names never repeat within a run, even after a failed add.
        let next = 0;
        for (const repoKey of wanted) {
          if (signal?.aborted) break;
          const baseCopy = copyOf.get(repoKey)!;
          if (!(await hasLocalBranch(baseCopy, branch, env, signal))) continue;
          const dir = join(dataDir.worktrees, `${runId}-${next++}`);
          const commit = await makeTempCopy(baseCopy, dir, `refs/heads/${branch}`, env, signal);
          if (commit === null) {
            await remove(dir);
            continue;
          }
          created.push({ repoKey, dir, branch, commit });
          copyOf.set(repoKey, dir);
        }
      }
      const after = created.length > 0 && !signal?.aborted ? await findMismatches(mapped, copyOf, signal) : mismatches;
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
      if (signal?.aborted) break; // R103: nothing reads what a cancelled run prepared
      const copyPath = copyOf.get(r.key)!;
      const temp = created.find((c) => c.repoKey === r.key);
      const st = temp ? { commit: temp.commit, branch: null, dirty: false } : await readRepoGitState(copyPath, env, signal);
      if (!st) warnings.push(`코드 상태를 읽지 못했습니다: ${r.displayName}`);
      repoStates.push({
        repoKey: r.key,
        displayName: r.displayName,
        copyPath,
        baseCopyPath: baseOf.get(r.key)!,
        usedTempWorktree: temp !== undefined,
        commit: st?.commit ?? "",
        branch: st?.branch ?? null,
        targetBranch: temp ? targetBranch : null,
        dirty: st?.dirty ?? false,
      });
    }
    // A copy outside the workspace can hold the data folder too. Only a temporary copy lies in it on purpose.
    await assertApartFromData(repoStates.filter((r) => !r.usedTempWorktree).map((r) => r.copyPath), dataDir.root);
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
    tempWorktrees: [...created.map((c) => c.dir), ...stuck],
  };
}
