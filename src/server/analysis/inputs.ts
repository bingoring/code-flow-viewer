import { promises as fs } from "node:fs";
import { join, relative } from "node:path";
import type { Actor, FileEdit, SessionRead } from "../../shared/api";
import type { FlowCallOutput } from "../../shared/analyzerSchema";
import { isInsideOrEqual, stripClaudeWorktree } from "../paths";

// R92, R93: the analyzer input files under runs/<runId>/ (domain-entities §2.5).

const RESULT_HEAD_CODE_POINTS = 200;

export interface RunInputRepo {
  repoKey: string;
  displayName: string;
  copyPath: string;
  /** The copy the session ran in, when copyPath is a temp worktree made from it (R89); session edit paths live here. */
  baseCopyPath?: string;
}

export interface ActivitySummaryRow {
  seq: number;
  at: string;
  actor: Actor;
  cwd: string | null;
  toolName: string;
  inputPreview: string;
  result: "ok" | "error" | "missing";
  resultHead: string;
  instructionIndex: number;
}

export interface EvidenceHint {
  seq: number;
  flowIndex: number;
  stepRef: string;
  reason: string;
}

export interface RunInputsArgs {
  repos: RunInputRepo[];
  session: SessionRead;
  /** tool_use_id -> tool_result text (scanSession, R93). */
  resultTexts: Map<string, string>;
  /** tool_use_id -> the working folder of that call (RawToolUse.cwd); missing means null. */
  cwdByToolUseId?: Map<string, string | null>;
}

function head(text: string | undefined): string {
  return Array.from(text ?? "").slice(0, RESULT_HEAD_CODE_POINTS).join("");
}

export function buildSummaryRows(
  session: SessionRead,
  resultTexts: Map<string, string>,
  cwdByToolUseId?: Map<string, string | null>,
): ActivitySummaryRow[] {
  return session.activities.map((a) => ({
    seq: a.seq,
    at: a.at,
    actor: a.actor,
    cwd: cwdByToolUseId?.get(a.toolUseId) ?? null,
    toolName: a.toolName,
    inputPreview: a.inputPreview,
    result: a.result,
    resultHead: head(resultTexts.get(a.toolUseId)),
    instructionIndex: a.instructionIndex,
  }));
}

function jsonl(rows: unknown[]): string {
  return rows.map((r) => JSON.stringify(r) + "\n").join("");
}

async function writePrivate(file: string, text: string): Promise<void> {
  await fs.writeFile(file, text, { mode: 0o600 });
}

/** R121: the repo and repo-relative path of an absolute edit path; the longest matching root wins and a repo matches through its copyPath or its baseCopyPath. An edit in a Claude Code worktree below that root has the path inside the worktree. */
export function mapFileEditToRepo(
  editPath: string,
  repos: Pick<RunInputRepo, "repoKey" | "copyPath" | "baseCopyPath">[],
): { repoKey: string; repoPath: string } | null {
  let best: { repoKey: string; root: string } | null = null;
  for (const r of repos) {
    for (const root of [r.copyPath, r.baseCopyPath]) {
      if (root !== undefined && isInsideOrEqual(editPath, root) && (best === null || root.length > best.root.length)) best = { repoKey: r.repoKey, root };
    }
  }
  return best === null ? null : { repoKey: best.repoKey, repoPath: stripClaudeWorktree(relative(best.root, editPath)) };
}

function describeEdit(edit: FileEdit, repos: RunInputRepo[]) {
  const mapped = mapFileEditToRepo(edit.path, repos);
  return {
    path: edit.path,
    repoKey: mapped?.repoKey ?? null,
    repoPath: mapped?.repoPath ?? null,
    activitySeqs: edit.activitySeqs,
    source: edit.source,
    hunks: edit.hunks,
    afterRanges: edit.afterRanges,
    shellMentionAfterLastEdit: edit.shellMentionAfterLastEdit,
  };
}

/** R92, R93: creates runDir (0700) and writes the five flow-call input files. Returns the summary rows for the batch files. */
export async function writeRunInputs(runDir: string, args: RunInputsArgs): Promise<{ summaryRows: ActivitySummaryRow[] }> {
  const { repos, session, resultTexts, cwdByToolUseId } = args;
  await fs.mkdir(runDir, { recursive: true, mode: 0o700 });
  await fs.chmod(runDir, 0o700);

  const summaryRows = buildSummaryRows(session, resultTexts, cwdByToolUseId);
  const fullRows = session.activities.map((a) => ({
    seq: a.seq,
    toolName: a.toolName,
    cwd: cwdByToolUseId?.get(a.toolUseId) ?? null,
    input: a.input,
    result: a.result,
    resultText: resultTexts.get(a.toolUseId) ?? null,
  }));

  await writePrivate(join(runDir, "repos.json"), JSON.stringify(repos.map(({ repoKey, displayName, copyPath }) => ({ repoKey, displayName, copyPath }))));
  await writePrivate(
    join(runDir, "instructions.json"),
    JSON.stringify(session.instructions.map((i) => ({ index: i.index, at: i.at, source: i.source, text: i.text }))),
  );
  await writePrivate(join(runDir, "activities-summary.jsonl"), jsonl(summaryRows));
  await writePrivate(join(runDir, "activities-full.jsonl"), jsonl(fullRows));
  await writePrivate(join(runDir, "file-edits.json"), JSON.stringify(session.fileEdits.map((e) => describeEdit(e, repos))));
  return { summaryRows };
}

/** R93: written once, before the batch pool starts; only steps with a node are included. */
export async function writeFlowsSummary(runDir: string, flows: FlowCallOutput["flows"]): Promise<void> {
  const out = flows.map((flow, flowIndex) => ({
    flowIndex,
    title: flow.title,
    steps: flow.steps.flatMap((s) =>
      s.node
        ? [{ ref: s.ref, kind: s.node.kind, name: s.node.name, repo: s.node.repo, path: s.node.path, lineStart: s.node.lineStart, lineEnd: s.node.lineEnd }]
        : [],
    ),
  }));
  await writePrivate(join(runDir, "flows-summary.json"), JSON.stringify(out));
}

/** R93: batch-<k>.json with the batch's activity rows and the flow call's evidence hints for them. */
export async function writeBatchInput(
  runDir: string,
  args: { batchIndex: number; activities: ActivitySummaryRow[]; evidenceHints: EvidenceHint[] },
): Promise<string> {
  const file = join(runDir, `batch-${args.batchIndex}.json`);
  await writePrivate(file, JSON.stringify({ batchIndex: args.batchIndex, activities: args.activities, evidenceHints: args.evidenceHints }));
  return file;
}

/** Evidence hints from the flow call: entry basis activities, the symptom activity and cause activities. */
export function deriveEvidenceHints(flows: FlowCallOutput["flows"]): EvidenceHint[] {
  const hints: EvidenceHint[] = [];
  flows.forEach((flow, flowIndex) => {
    for (const e of flow.entries) {
      if (e.basisActivitySeq !== undefined) hints.push({ seq: e.basisActivitySeq, flowIndex, stepRef: e.step, reason: `entry:${e.basis}` });
    }
    if (flow.debug?.symptom.activitySeq !== undefined) {
      hints.push({ seq: flow.debug.symptom.activitySeq, flowIndex, stepRef: flow.debug.errorStep, reason: "symptom" });
    }
    for (const c of flow.debug?.causes ?? []) {
      for (const seq of c.activitySeqs) hints.push({ seq, flowIndex, stepRef: c.step, reason: "cause" });
    }
  });
  return hints;
}
