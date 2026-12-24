import { promises as fs } from "node:fs";
import { basename, resolve } from "node:path";
import type { Actor, Instruction, ReadInfo, SessionRead, SessionSummary } from "../../shared/api";
import { collectActivities, type RawBackup, type RawToolResult, type RawToolUse } from "./activities";
import { appliedInput, buildFileEdits, isEditTool } from "./fileEdits";
import { readRegularFile } from "./regularFile";
import { readJsonLines } from "./lineReader";
import { subagentFilesOf } from "./projects";
import { classifyRecord, cutCodePoints, instructionOf, readTimestamp, UnknownCounter } from "./records";
import { continueSummary, emptySummaryState, toSummary } from "./summary";

const DEFAULT_ORIGINAL_FILE_BUDGET = 64 * 1024 * 1024;
const DEFAULT_RESULT_TEXT_BUDGET = 32 * 1024 * 1024;
const TEXT_HEAD_CODE_POINTS = 40;
const AGENT_TYPE_CODE_POINTS = 40;
const DESCRIPTION_CODE_POINTS = 80;

export interface ScanResult {
  summary: SessionSummary;
  instructions: Instruction[];
  uses: RawToolUse[];
  /** By tool use id: the result from the same file as that tool use (R66). */
  results: Map<string, RawToolResult>;
  backups: RawBackup[];
  info: ReadInfo;
  /** Only with `resultTextLimitBytes > 0` (R93): tool_result text by tool use id, each cut to the limit and all within the budget. */
  resultTexts?: Map<string, string>;
  /** Only with `collectUuids`: `uuid`s of the user and assistant records in file order (crosscheck only). */
  uuids?: { main: string[]; subagents: Map<string, string[]> };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// W4 steps 1 and 2: reads the main session file and its subagent files once and collects the raw
// instructions, tool uses, tool results and backup records (R58~R61, R65~R69).
export async function scanSession(
  home: string,
  file: string,
  opts: {
    originalFileBudgetBytes?: number;
    collectUuids?: boolean;
    /** R93: per-result byte limit of the collected tool_result text; 0 (default) collects none. */
    resultTextLimitBytes?: number;
    /** R93: total bytes of collected tool_result text (default 32 MiB). */
    resultTextBudgetBytes?: number;
  } = {},
): Promise<ScanResult> {
  void home; // backups are read by buildFileEdits
  let budget = opts.originalFileBudgetBytes ?? DEFAULT_ORIGINAL_FILE_BUDGET;
  const textLimit = opts.resultTextLimitBytes ?? 0;
  let textBudget = opts.resultTextBudgetBytes ?? DEFAULT_RESULT_TEXT_BUDGET;
  const textsByFile = new Map<number, Map<string, string>>(); // file rank -> tool_use_id -> bounded result text
  const sizeBytes = (await fs.stat(file)).size;
  const { state, nextOffset } = await continueSummary(file, 0, emptySummaryState());
  const subs = await subagentFilesOf(file);
  const summary = toSummary(basename(file, ".jsonl"), file, state, { hasSubagents: subs.length > 0, sizeBytes });

  const instructions: Instruction[] = [];
  const uses: RawToolUse[] = [];
  const resultsByFile = new Map<number, Map<string, RawToolResult>>(); // file rank -> tool_use_id -> first result in that file
  const backups: RawBackup[] = [];
  // W6: the subagent id set is the set of subagent files, so a file without user or assistant records counts too.
  const uuids = { main: [] as string[], subagents: new Map<string, string[]>(subs.map((s) => [s.agentId, []])) };
  const seenUses = new Set<string>();
  /** R375: the inputs of the main session's edits, to compare with what their results say. */
  const inputs = new Map<string, unknown>();
  const unknown = UnknownCounter.from(state.unknownTypes);
  let badLines = state.badLines;
  let oversizedLines = state.oversizedLines;
  let dropped = 0;

  const scanFile = async (path: string, fileRank: number, actor: Actor, limit: number): Promise<void> => {
    const main = fileRank === 0;
    let lastSeenAt: string | null = null;
    let lastCwd: string | null = null;
    for await (const item of readJsonLines(path, 0)) {
      if (item.endOffset > limit) break; // keep to what the summary saw
      if (item.kind !== "record") {
        if (!main) {
          if (item.kind === "bad") badLines++;
          else oversizedLines++;
        }
        continue;
      }
      const r = item.value;
      const at = readTimestamp(r);
      const cls = classifyRecord(r);
      if (!main && cls.kind === "unknown") unknown.add(cls.name);
      if (cls.kind === "consumed") {
        const cwd = typeof r.cwd === "string" ? r.cwd : null;
        if (cwd) lastCwd = cwd;
        if (opts.collectUuids && (cls.type === "user" || cls.type === "assistant") && typeof r.uuid === "string") {
          if (actor.kind === "main") uuids.main.push(r.uuid);
          else {
            const list = uuids.subagents.get(actor.agentId) ?? [];
            list.push(r.uuid);
            uuids.subagents.set(actor.agentId, list);
          }
        }
        if (cls.type === "assistant") {
          collectUses(r, at, cwd, actor, fileRank, item.line);
        } else if (cls.type === "user") {
          collectResults(r, at, fileRank);
        } else if (main && cls.type === "file-history-snapshot") {
          collectSnapshot(r, at, lastCwd);
        } else if (main && cls.type === "file-history-delta") {
          collectDelta(r, at, lastCwd);
        }
        if (main) {
          const ins = instructionOf(r, lastSeenAt);
          if (ins) instructions.push({ index: instructions.length + 1, ...ins });
        }
      }
      if (at) lastSeenAt = at;
    }
  };

  function collectUses(
    r: Record<string, unknown>,
    at: string | null,
    cwd: string | null,
    actor: Actor,
    fileRank: number,
    line: number,
  ): void {
    const content = isObject(r.message) ? r.message.content : null;
    if (!Array.isArray(content)) return;
    content.forEach((b: unknown, block) => {
      if (!isObject(b) || b.type !== "tool_use" || typeof b.id !== "string" || typeof b.name !== "string") return;
      if (seenUses.has(b.id)) return;
      seenUses.add(b.id);
      if (fileRank === 0 && isEditTool(b.name)) inputs.set(b.id, b.input);
      uses.push({ id: b.id, name: b.name, input: b.input, at, actor, fileRank, line, block, cwd });
    });
  }

  function collectResults(r: Record<string, unknown>, at: string | null, fileRank: number): void {
    const content = isObject(r.message) ? r.message.content : null;
    if (!Array.isArray(content)) return;
    const main = fileRank === 0;
    let results = resultsByFile.get(fileRank);
    if (!results) resultsByFile.set(fileRank, (results = new Map()));
    // The record-level toolUseResult belongs to one tool use only when the record holds a single
    // tool_result block; with several it is not used (nor counted against the budget) for any.
    const resultBlocks = content.filter((b: unknown) => isObject(b) && b.type === "tool_result").length;
    for (const b of content) {
      if (!isObject(b) || b.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
      if (results.has(b.tool_use_id)) continue;
      let toolUseResult: RawToolResult["toolUseResult"] = null;
      if (main && resultBlocks === 1 && isObject(r.toolUseResult)) {
        const t = r.toolUseResult;
        toolUseResult = {};
        if (typeof t.type === "string") toolUseResult.type = t.type;
        const applied = appliedInput(inputs.get(b.tool_use_id), t);
        if (applied !== null) toolUseResult.applied = applied;
        if (typeof t.originalFile === "string") {
          const bytes = Buffer.byteLength(t.originalFile);
          if (bytes <= budget) {
            budget -= bytes;
            toolUseResult.originalFile = t.originalFile;
          } else {
            dropped++;
          }
        }
      }
      if (textLimit > 0 && textBudget > 0) {
        const cut = cutBytes(textOf(b.content), Math.min(textLimit, textBudget));
        textBudget -= Buffer.byteLength(cut);
        let texts = textsByFile.get(fileRank);
        if (!texts) textsByFile.set(fileRank, (texts = new Map()));
        texts.set(b.tool_use_id, cut);
      }
      results.set(b.tool_use_id, {
        toolUseId: b.tool_use_id,
        isError: b.is_error === true,
        at,
        textHead: cutCodePoints(textOf(b.content), TEXT_HEAD_CODE_POINTS),
        toolUseResult,
      });
    }
  }

  function backupPath(key: string, realParentDir: unknown, lastCwd: string | null): string {
    if (typeof realParentDir === "string" && realParentDir !== "") return resolve(realParentDir, basename(key));
    return resolve(lastCwd ?? "/", key);
  }

  function pushBackup(path: string, e: Record<string, unknown>, at: string | null): void {
    const version = e.version;
    if (typeof version !== "number" || !Number.isInteger(version)) return;
    const name = e.backupFileName;
    if (name !== null && typeof name !== "string") return;
    const time = typeof e.backupTime === "string" ? e.backupTime : (at ?? "");
    backups.push({ path, version, backupFileName: name, backupTime: time });
  }

  function collectSnapshot(r: Record<string, unknown>, at: string | null, lastCwd: string | null): void {
    const snap = r.snapshot;
    const tracked = isObject(snap) ? snap.trackedFileBackups : null;
    if (!isObject(tracked)) return;
    for (const [key, e] of Object.entries(tracked)) {
      if (isObject(e)) pushBackup(backupPath(key, e.realParentDir, lastCwd), e, at);
    }
  }

  function collectDelta(r: Record<string, unknown>, at: string | null, lastCwd: string | null): void {
    const b = r.backup;
    if (!isObject(b) || typeof b.path !== "string") return;
    pushBackup(backupPath(b.path, b.realParentDir ?? r.realParentDir, lastCwd), b, at);
  }

  await scanFile(file, 0, { kind: "main" }, nextOffset);
  let rank = 0;
  for (const sub of subs) {
    rank++;
    const meta = await readSubagentMeta(sub.metaFile);
    await scanFile(sub.file, rank, { kind: "subagent", agentId: sub.agentId, ...meta }, Infinity);
  }

  // R66: a tool use's result is the tool_result with its id in the same file.
  const results = new Map<string, RawToolResult>();
  const resultTexts = new Map<string, string>();
  for (const u of uses) {
    const res = resultsByFile.get(u.fileRank)?.get(u.id);
    if (res) results.set(u.id, res);
    const text = textsByFile.get(u.fileRank)?.get(u.id);
    if (text !== undefined) resultTexts.set(u.id, text);
  }

  const info: ReadInfo = {
    cliVersions: [...summary.cliVersions],
    unknownRecords: unknown.total,
    unknownTypes: unknown.byType,
    badLines,
    oversizedLines,
    subagentFiles: subs.length,
    unusableBackups: 0,
    droppedOriginalFiles: dropped,
  };
  return {
    summary, instructions, uses, results, backups, info,
    ...(textLimit > 0 ? { resultTexts } : {}),
    ...(opts.collectUuids ? { uuids } : {}),
  };
}

// At most `max` bytes of UTF-8 text, never ending inside a character.
function cutBytes(text: string, max: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= max) return text;
  let n = max;
  while (n > 0 && (buf[n]! & 0xc0) === 0x80) n--;
  return buf.toString("utf8", 0, n);
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const b of content) if (isObject(b) && b.type === "text" && typeof b.text === "string") parts.push(b.text);
  return parts.join("\n");
}

const META_MAX_BYTES = 1024 * 1024;

// R67: agentType and description of a subagent; null when the meta file is missing or unreadable.
async function readSubagentMeta(metaFile: string): Promise<{ agentType: string | null; description: string | null }> {
  try {
    const m: unknown = JSON.parse((await readRegularFile(metaFile, META_MAX_BYTES))?.toString("utf8") ?? "null");
    if (!isObject(m)) return { agentType: null, description: null };
    return {
      agentType: typeof m.agentType === "string" ? cutCodePoints(m.agentType, AGENT_TYPE_CODE_POINTS) : null,
      description: typeof m.description === "string" ? cutCodePoints(m.description, DESCRIPTION_CODE_POINTS) : null,
    };
  } catch {
    return { agentType: null, description: null };
  }
}

// W4: one session read.
export async function readSession(opts: { home: string; file: string }): Promise<SessionRead> {
  const scan = await scanSession(opts.home, opts.file);
  const activities = collectActivities(scan.uses, scan.results, scan.instructions, scan.summary.startedAt);
  const { fileEdits, unusableBackups } = await buildFileEdits({
    home: opts.home,
    sessionId: scan.summary.id,
    uses: scan.uses,
    results: scan.results,
    backups: scan.backups,
    activities,
  });
  return {
    summary: scan.summary,
    instructions: scan.instructions,
    activities,
    fileEdits,
    info: { ...scan.info, unusableBackups },
  };
}
