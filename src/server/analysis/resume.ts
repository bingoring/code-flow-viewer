import type { DatabaseSync } from "node:sqlite";
import type { ChangedFile, ResumePreview, ScanResult } from "../../shared/api";
import { collectActivities } from "../sessions/activities";
import { scanSession } from "../sessions/readSession";
import { getAnalysisRun, type AnalysisRunRow } from "../store/analysisStore";
import { estimateCallsMs } from "../store/callStore";
import { loadPartialHead, type PartialHead, type StoredFile } from "../store/partialStore";
import type { WorkspaceRegistry } from "../workspaces/registry";
import { validateFlowOutput } from "./merge";
import { changedSince, codeVersionOf, hashFiles, sourceNow, type FileSource } from "./resumeFiles";

// R307-R309: what going on from an ended run would do.

export interface ResumeBasis {
  run: AnalysisRunRow;
  head: PartialHead;
  /** The files of the flows as they are now: what the preview was made from. */
  now: StoredFile[];
  preview: ResumePreview;
}

export type ReadResumeResult = { ok: true; basis: ResumeBasis } | { ok: false; error: "analysis_not_found" | "resume_unavailable" };

export interface ResumeDeps {
  home: string;
  db: DatabaseSync;
  registry: WorkspaceRegistry;
  env: NodeJS.ProcessEnv;
  concurrency: number;
}

/** R309: every repo that the kept answers name is still registered. */
function reposKnown(head: PartialHead, repos: ScanResult["repos"]): boolean {
  const keys = new Set(repos.map((r) => r.key));
  const allowed = repos.map((r) => ({ repoKey: r.key, copyPath: r.defaultCopyPath }));
  if (!validateFlowOutput(head.flow.flows, allowed).ok) return false;
  return [...head.batches.values()].every((b) => b.value.activities.every((a) => a.targets.every((t) => keys.has(t.repo))));
}

/** R308: 0 when the session file is gone; the resume does not read it. */
async function activitiesSince(home: string, run: AnalysisRunRow, readThen: number): Promise<number> {
  try {
    const scan = await scanSession(home, run.sessionFile);
    return Math.max(0, collectActivities(scan.uses, scan.results, scan.instructions, scan.summary.startedAt).length - readThen);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw e;
  }
}

/** Reads only. */
export async function readResume(deps: ResumeDeps, runId: string): Promise<ReadResumeResult> {
  const { db, env } = deps;
  const run = getAnalysisRun(db, runId);
  if (run === null) return { ok: false, error: "analysis_not_found" };
  const unavailable = { ok: false, error: "resume_unavailable" } as const;
  if (run.resume === null) return unavailable;
  const head = loadPartialHead(db, runId);
  const repos = deps.registry.repos(run.workspaceId);
  if (head === null || repos === null || !reposKnown(head, repos)) return unavailable;

  const readIn = new Map(head.copies.map((c) => [c.repoKey, c]));
  const sources = new Map<string, FileSource>();
  for (const key of new Set(head.files.map((f) => f.repoKey))) {
    const repo = repos.find((r) => r.key === key);
    sources.set(key, repo === undefined ? null : await sourceNow(readIn.get(key), repo.defaultCopyPath, env));
  }
  const now = await hashFiles(head.files, sources, env);
  const changed = changedSince(head.files, now);
  const nameOf = new Map([...head.copies.map((c) => [c.repoKey, c.displayName] as const), ...repos.map((r) => [r.key, r.displayName] as const)]);
  const changedFiles = changed.map((f): ChangedFile => ({
    repoKey: f.repoKey,
    displayName: nameOf.get(f.repoKey) ?? f.repoKey,
    path: f.path,
    state: f.sha1 === null ? "missing" : "changed",
  }));
  const { doneCalls, remainingCalls } = run.resume;
  return {
    ok: true,
    basis: {
      run,
      head,
      now,
      preview: {
        runId,
        doneCalls,
        remainingCalls,
        model: run.model,
        estimatedMs: estimateCallsMs(db, { model: run.model, flow: false, batches: remainingCalls, concurrency: deps.concurrency }),
        newActivities: await activitiesSince(deps.home, run, head.activityCount),
        changedFiles,
        codeVersion: codeVersionOf(changed),
      },
    },
  };
}
