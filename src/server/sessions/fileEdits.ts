import { constants as fsConstants, promises as fs } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { Activity, Content, FileEdit, Hunk, LineRange } from "../../shared/api";
import { afterRangesOf, mergeRanges } from "../../shared/hunks";
import { realPathOrSelf } from "../paths";
import type { AppliedInput, RawBackup, RawToolResult, RawToolUse } from "./activities";
import { DIFF_MAX_INPUT_LENGTH, diffContents, diffInputLength, lineCountOf } from "./diff";

const BACKUP_NAME = /^[A-Za-z0-9_-]{1,128}@v[0-9]{1,9}$/;
const PER_FILE_DIFF_MS = 2000;
const DEFAULT_DIFF_BUDGET_MS = 5000;
const DEFAULT_BACKUP_FILE_MAX_BYTES = 16 * 1024 * 1024; // R69
const DEFAULT_BACKUP_TOTAL_MAX_BYTES = 64 * 1024 * 1024; // R69, apart from the originalFile budget of R68
const CREATED_PREFIX = "File created successfully";

/** R68: the tools whose calls edit a file. */
const EDIT_TOOLS = ["Write", "Edit", "MultiEdit"] as const;
export const isEditTool = (toolName: string): toolName is (typeof EDIT_TOOLS)[number] => (EDIT_TOOLS as readonly string[]).includes(toolName);

interface EditStep {
  oldString: string;
  newString: string;
  replaceAll: boolean;
}
type OpBody = { kind: "Write"; content: string } | { kind: "Edit" | "MultiEdit"; edits: EditStep[] };
type EditOp = OpBody & {
  seq: number;
  at: number; // call time, ms
  doneAt: number; // R71: result time, else call time
  timedResult: boolean; // R71: an ok result with a readable time (doneAt is that time)
  result: "ok" | "missing";
  originalFile: string | null;
  created: boolean;
};
interface Backup {
  version: number;
  time: number; // ms
  name: string | null; // null: the file did not exist then
}

/**
 * R376: contents are replayed and compared with LF line ends. Claude Code changes a file with CRLF line ends in the same
 * way and writes the file's own ends back, while its records hold LF.
 */
export const toLf = (text: string): string => text.replaceAll("\r\n", "\n");

const known = (text: string | null): Content => ({ state: "known", text: text === null ? null : toLf(text) });
const unknown = (reason: "no_base" | "old_string_missing" | "no_result"): Content => ({ state: "unknown", reason });

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** R375: what the result of an edit says was applied, where it is not what the input says; null when it is. */
export function appliedInput(input: unknown, result: Record<string, unknown>): AppliedInput | null {
  if (!isObject(input)) return null;
  const out: AppliedInput = {};
  if (typeof result.content === "string" && typeof input.content === "string" && result.content !== input.content) out.content = result.content;
  if (typeof result.oldString === "string" && typeof input.old_string === "string" && result.oldString !== input.old_string) out.old_string = result.oldString;
  if (typeof result.newString === "string" && typeof input.new_string === "string" && result.newString !== input.new_string) out.new_string = result.newString;
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * W5: the files a session changed with Write, Edit and MultiEdit (R68~R76): the content before the
 * first edit, the content after the last one (edit inputs replayed over the nearest full-content
 * anchor), a time-budgeted diff and the changed line ranges.
 */
export async function buildFileEdits(input: {
  home: string;
  sessionId: string;
  uses: RawToolUse[];
  results: Map<string, RawToolResult>;
  backups: RawBackup[];
  activities: Activity[];
  diffBudgetMs?: number;
  /** R74: before and after longer than this in all (UTF-16 units) are not diffed (default 8,000,000). */
  diffMaxInputLength?: number;
  /** R69: a backup file larger than this is not read (default 16 MiB). */
  backupFileMaxBytes?: number;
  /** R69: backup bytes read for one session in all (default 64 MiB). */
  backupTotalMaxBytes?: number;
}): Promise<{ fileEdits: FileEdit[]; unusableBackups: number }> {
  const keyOf = fileKeyMaker();
  const cwdOf = new Map<string, string | null>();
  for (const u of input.uses) if (!cwdOf.has(u.id)) cwdOf.set(u.id, u.cwd);

  // R68: edit ops (result ok or missing) grouped by file key.
  const opsByKey = new Map<string, EditOp[]>();
  for (const a of input.activities) {
    if (a.result === "error") continue;
    const res = a.result === "ok" ? input.results.get(a.toolUseId) : undefined;
    const applied = a.actor.kind === "main" ? res?.toolUseResult?.applied : undefined;
    const parsed = opOf(a.toolName, applied && isObject(a.input) ? { ...a.input, ...applied } : a.input);
    if (!parsed) continue;
    const key = await keyOf(resolve("/", cwdOf.get(a.toolUseId) ?? "/", parsed.filePath));
    const main = a.actor.kind === "main";
    const at = Date.parse(a.at);
    const resultAt = a.result === "ok" && a.resultAt !== null ? Date.parse(a.resultAt) : NaN;
    const op: EditOp = {
      ...parsed.body,
      seq: a.seq,
      at,
      doneAt: Number.isNaN(resultAt) ? at : resultAt,
      timedResult: !Number.isNaN(resultAt),
      result: a.result,
      originalFile: main && typeof res?.toolUseResult?.originalFile === "string" ? res.toolUseResult.originalFile : null,
      created:
        parsed.body.kind === "Write" &&
        res !== undefined &&
        (main ? res.toolUseResult?.type === "create" : res.textHead.startsWith(CREATED_PREFIX)),
    };
    const list = opsByKey.get(key);
    if (list) list.push(op);
    else opsByKey.set(key, [op]);
  }

  // R69: backups per file key, the last record of a (file, version) winning; bad names are counted.
  const lastByKey = new Map<string, Map<number, RawBackup>>();
  for (const b of input.backups) {
    const key = await keyOf(b.path);
    const versions = lastByKey.get(key) ?? new Map<number, RawBackup>();
    versions.set(b.version, b);
    lastByKey.set(key, versions);
  }
  let unusable = 0;
  const backupsByKey = new Map<string, Backup[]>();
  for (const [key, versions] of lastByKey) {
    const list: Backup[] = [];
    for (const b of versions.values()) {
      if (b.backupFileName !== null && !BACKUP_NAME.test(b.backupFileName)) {
        unusable++;
        continue;
      }
      const time = Date.parse(b.backupTime);
      if (Number.isNaN(time)) continue; // cannot be placed in time: neither v1 nor an anchor
      list.push({ version: b.version, time, name: b.backupFileName });
    }
    list.sort((x, y) => x.time - y.time || x.version - y.version);
    backupsByKey.set(key, list);
  }

  const historyRoot = join(input.home, ".claude", "file-history");
  const historyDir = join(historyRoot, input.sessionId);
  const fileMax = input.backupFileMaxBytes ?? DEFAULT_BACKUP_FILE_MAX_BYTES;
  let totalLeft = input.backupTotalMaxBytes ?? DEFAULT_BACKUP_TOTAL_MAX_BYTES;
  // R69: only a regular file within the per-file cap and the session's remaining total is read;
  // anything else is treated as absent (undefined). At most the fstat size is read.
  const readBackup = async (name: string): Promise<string | undefined> => {
    const p = join(historyDir, name);
    if (dirname(historyDir) !== historyRoot || dirname(p) !== historyDir) return undefined;
    let fh: fs.FileHandle;
    try {
      // O_NONBLOCK: opening a FIFO for reading must not wait for a writer.
      fh = await fs.open(p, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
    } catch {
      return undefined;
    }
    try {
      const st = await fh.stat();
      if (!st.isFile() || st.size > fileMax || st.size > totalLeft) return undefined;
      totalLeft -= st.size;
      const buf = Buffer.alloc(st.size);
      let got = 0;
      while (got < st.size) {
        const { bytesRead } = await fh.read(buf, got, st.size - got, got);
        if (bytesRead === 0) break;
        got += bytesRead;
      }
      return buf.toString("utf8", 0, got);
    } catch {
      return undefined;
    } finally {
      await fh.close().catch(() => undefined);
    }
  };

  const bashes = input.activities
    .filter((a) => a.toolName === "Bash")
    .map((a) => ({ at: Date.parse(a.at), command: isObject(a.input) && typeof a.input.command === "string" ? a.input.command : "" }));

  const budgetMs = input.diffBudgetMs ?? DEFAULT_DIFF_BUDGET_MS;
  const maxDiffInput = input.diffMaxInputLength ?? DIFF_MAX_INPUT_LENGTH;
  let spentMs = 0;
  const fileEdits: FileEdit[] = [];
  const keys = [...opsByKey.keys()].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  for (const [i, key] of keys.entries()) {
    if (i > 0) await new Promise<void>((r) => setImmediate(r)); // R74: yield between files
    const ops = opsByKey.get(key)!.sort((x, y) => x.doneAt - y.doneAt || x.seq - y.seq);
    const backups = backupsByKey.get(key) ?? [];

    // Backup contents are read when needed, once per backup; an unreadable one counts as unusable.
    const texts = new Map<Backup, Promise<string | null | undefined>>();
    const textOf = (b: Backup): Promise<string | null | undefined> => {
      let t = texts.get(b);
      if (!t) {
        t =
          b.name === null
            ? Promise.resolve(null)
            : readBackup(b.name).then((text) => {
                if (text === undefined) unusable++;
                return text;
              });
        texts.set(b, t);
      }
      return t;
    };
    // R71: the latest readable backup with start <= time < end.
    const anchorIn = async (start: number, end: number): Promise<Content | null> => {
      for (let j = backups.length - 1; j >= 0; j--) {
        const b = backups[j]!;
        if (b.time >= end) continue;
        if (b.time < start) break;
        const text = await textOf(b);
        if (text !== undefined) return known(text);
      }
      return null;
    };

    // R70: before.
    const first = ops[0]!;
    const v1 = backups.find((b) => b.version === 1);
    const v1Text = v1 && !ops.some((op) => op.result === "ok" && op.doneAt <= v1.time) ? await textOf(v1) : undefined;
    let before: Content;
    if (v1Text !== undefined) before = known(v1Text);
    else if (first.originalFile !== null) before = known(first.originalFile);
    else if (first.created) before = known(null);
    else before = unknown("no_base");

    // R71: after, by replaying every op over the nearest anchor.
    let content = before;
    let prev: EditOp | null = null;
    for (const op of ops) {
      // After a missing or untimed result the previous edit's real end is unknown, so the window starts at this call
      // (R84: but never before the previous edit's doneAt, even when this op was called earlier).
      const start =
        prev === null ? -Infinity : prev.result === "missing" || !prev.timedResult ? Math.max(prev.doneAt, op.at) : prev.doneAt;
      const anchor = await anchorIn(start, op.doneAt);
      if (anchor) content = anchor;
      if (op.originalFile !== null) content = known(op.originalFile);
      content = op.result === "missing" ? unknown("no_result") : applyOp(op, content);
      prev = op;
    }
    const after = content;

    // R72
    const lastDoneAt = ops[ops.length - 1]!.doneAt;
    const name = basename(key);
    const shellMentionAfterLastEdit = name !== "" && bashes.some((b) => b.at > lastDoneAt && b.command.includes(name));

    // R74: diff within the input cap, the per-file limit and the session budget. Inputs over the
    // cap are not diffed and charge no time.
    let hunks: Hunk[] | null = null;
    let diffTimedOut = false;
    if (before.state === "known" && after.state === "known") {
      const remaining = budgetMs - spentMs;
      if (remaining <= 0 || diffInputLength(before.text, after.text) > maxDiffInput) {
        diffTimedOut = true;
      } else {
        const t0 = performance.now();
        const d = diffContents(before.text, after.text, { timeoutMs: Math.min(PER_FILE_DIFF_MS, remaining), maxInputLength: maxDiffInput });
        spentMs += performance.now() - t0;
        hunks = d.hunks;
        diffTimedOut = d.timedOut;
      }
    }

    // R75
    let afterRanges: LineRange[] | null = null;
    if (after.state === "known") afterRanges = hunks !== null ? afterRangesOf(hunks) : rangesFromInputs(ops, after.text ?? "");

    fileEdits.push({
      path: key,
      activitySeqs: ops.map((op) => op.seq).sort((x, y) => x - y),
      before,
      after,
      source: after.state === "unknown" ? "none" : v1Text !== undefined ? "checkpoint" : "edit_input", // R73
      hunks,
      afterRanges,
      shellMentionAfterLastEdit,
      diffTimedOut,
    });
  }
  return { fileEdits, unusableBackups: unusable };
}

/** R68: the file key is the real path of the parent folder (when it exists) plus the file name. */
function fileKeyMaker(): (absPath: string) => Promise<string> {
  const dirs = new Map<string, Promise<string>>();
  return async (absPath) => {
    const dir = dirname(absPath);
    let real = dirs.get(dir);
    if (!real) {
      real = realPathOrSelf(dir);
      dirs.set(dir, real);
    }
    return join(await real, basename(absPath));
  };
}

/** The edit tool's input when it has the R68 shape; anything else is not an edit op. */
function opOf(toolName: string, input: unknown): { filePath: string; body: OpBody } | null {
  if (!isEditTool(toolName) || !isObject(input) || typeof input.file_path !== "string" || input.file_path === "") return null;
  const filePath = input.file_path;
  if (toolName === "Write") {
    return typeof input.content === "string" ? { filePath, body: { kind: "Write", content: input.content } } : null;
  }
  if (toolName === "Edit") {
    const step = stepOf(input);
    return step ? { filePath, body: { kind: "Edit", edits: [step] } } : null;
  }
  if (!Array.isArray(input.edits)) return null;
  const edits: EditStep[] = [];
  for (const e of input.edits) {
    const step = stepOf(e);
    if (!step) return null;
    edits.push(step);
  }
  // The only tool left: one more name in EDIT_TOOLS does not compile until it is handled here.
  return { filePath, body: { kind: toolName, edits } };
}

function stepOf(e: unknown): EditStep | null {
  if (!isObject(e) || typeof e.old_string !== "string" || typeof e.new_string !== "string") return null;
  return { oldString: toLf(e.old_string), newString: toLf(e.new_string), replaceAll: e.replace_all === true };
}

/** R71: one op over the content. Replacements are literal (a function replacer ignores `$` patterns). */
function applyOp(op: EditOp, content: Content): Content {
  if (op.kind === "Write") return known(op.content);
  let c = content;
  for (const e of op.edits) {
    if (c.state === "unknown") return c;
    if (e.oldString === "") {
      // An edit with an empty old_string creates the file; Claude Code refuses it on a non-empty file.
      if (c.text === null || c.text === "") {
        c = known(e.newString);
        continue;
      }
      return unknown("old_string_missing");
    }
    if (c.text === null) return unknown("no_base");
    if (!c.text.includes(e.oldString)) return unknown("old_string_missing");
    // R375: as Claude Code does, text that is taken out goes with its line end when it has one somewhere in the file.
    const old = e.newString === "" && !e.oldString.endsWith("\n") && c.text.includes(`${e.oldString}\n`) ? `${e.oldString}\n` : e.oldString;
    c = known(e.replaceAll ? c.text.replaceAll(old, () => e.newString) : c.text.replace(old, () => e.newString));
  }
  return c;
}

/**
 * R75 without hunks: the whole file when the last op is a Write; otherwise the lines of each
 * new_string, written after the last Write, that occurs exactly once in the after content.
 */
function rangesFromInputs(ops: EditOp[], text: string): LineRange[] {
  const lines = lineCountOf(text);
  if (lines === 0) return [];
  const lastWrite = ops.findLastIndex((op) => op.kind === "Write");
  if (lastWrite === ops.length - 1) return [{ start: 1, end: lines }];
  const out: LineRange[] = [];
  for (const op of ops.slice(lastWrite + 1)) {
    if (op.kind === "Write") continue;
    for (const e of op.edits) {
      const at = onlyIndexOf(text, e.newString);
      if (at === -1) continue;
      out.push({ start: lineAt(text, at), end: lineAt(text, at + e.newString.length - 1) });
    }
  }
  return mergeRanges(out);
}

/** Index of needle when it occurs exactly once (overlaps counted), else -1. */
function onlyIndexOf(text: string, needle: string): number {
  if (needle === "") return -1;
  const first = text.indexOf(needle);
  if (first === -1 || text.indexOf(needle, first + 1) !== -1) return -1;
  return first;
}

/** 1-based line number of the character at index. */
function lineAt(text: string, index: number): number {
  let line = 1;
  for (let i = text.indexOf("\n"); i !== -1 && i < index; i = text.indexOf("\n", i + 1)) line++;
  return line;
}
