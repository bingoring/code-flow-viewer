// Record classification (R59) and user instructions (R65). Only the fields named in the
// domain model are read; ignored record kinds are never looked into (R60).

export const CONSUMED_TYPES = [
  "user",
  "assistant",
  "attachment",
  "system",
  "file-history-snapshot",
  "file-history-delta",
  "custom-title",
  "summary",
] as const;
export type ConsumedType = (typeof CONSUMED_TYPES)[number];

const consumed: ReadonlySet<string> = new Set(CONSUMED_TYPES);
const ignored: ReadonlySet<string> = new Set([
  "api-request",
  "api-request-blob",
  "api-request-shape",
  "atis-latch",
  "cost-state",
  "isolation-latch",
  "denial-counts",
  "session-owner",
  "mode",
  "tools-used",
  "pr-link",
  "queue-operation",
  "last-prompt",
  "relocated",
  "agent-name",
]);

export const OTHER_TYPE = "(other)";
const MAX_UNKNOWN_NAMES = 50;
const NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_/-]{0,39}$/;

export type Classified = { kind: "consumed"; type: ConsumedType } | { kind: "ignored" } | { kind: "unknown"; name: string };

export function classifyRecord(r: Record<string, unknown>): Classified {
  const type = r.type;
  if (typeof type !== "string") return { kind: "unknown", name: OTHER_TYPE };
  if (consumed.has(type)) return { kind: "consumed", type: type as ConsumedType };
  if (ignored.has(type)) return { kind: "ignored" };
  return { kind: "unknown", name: NAME_PATTERN.test(type) ? type : OTHER_TYPE };
}

// Counts unknown record kinds by name; names past the 50th distinct one are counted as (other).
export class UnknownCounter {
  private readonly counts = new Map<string, number>();
  private named = 0;

  static from(byType: Record<string, number>): UnknownCounter {
    const c = new UnknownCounter();
    for (const [name, n] of Object.entries(byType)) {
      c.counts.set(name, n);
      if (name !== OTHER_TYPE) c.named++;
    }
    return c;
  }

  add(name: string): void {
    let key = name;
    if (key !== OTHER_TYPE && !this.counts.has(key)) {
      if (this.named >= MAX_UNKNOWN_NAMES) key = OTHER_TYPE;
      else this.named++;
    }
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
  }

  get total(): number {
    let sum = 0;
    for (const n of this.counts.values()) sum += n;
    return sum;
  }

  get byType(): Record<string, number> {
    return Object.fromEntries(this.counts);
  }
}

export interface Instruction {
  at: string | null;
  source: "user" | "queued";
  text: string;
  preview: string;
}

const NOT_INSTRUCTION_PREFIXES = [
  "<task-notification>",
  "<bash-input>",
  "<bash-stdout>",
  "<bash-stderr>",
  "<local-command-stdout>",
  "<local-command-stderr>",
  "<local-command-caveat>",
  "<system-reminder>",
];
const PREVIEW_CODE_POINTS = 80;

/** The first `max` code points of `s` (`s` itself when it is not longer); reads only that prefix. */
export function cutCodePoints(s: string, max: number): string {
  if (s.length <= max) return s; // a code point is at least one UTF-16 unit
  let n = 0;
  let end = 0;
  for (const ch of s) {
    if (n === max) return s.slice(0, end);
    n++;
    end += ch.length;
  }
  return s;
}

// The record's own timestamp when it is a readable time string.
export function readTimestamp(r: Record<string, unknown>): string | null {
  const t = r.timestamp;
  return typeof t === "string" && !Number.isNaN(Date.parse(t)) ? t : null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

// R65: the replies Claude Code inserts as user records (interruptions, cancelled or skipped tool
// calls). Copied verbatim and in order from the marker list of Agent SDK 0.3.337 sdk.mjs, which
// uses it for the same decision.
export const MARKER_TEXTS: readonly string[] = [
  "[Request interrupted by user]",
  "[Request interrupted: the session ended before this agent finished. Nobody asked it to stop.]",
  "[This turn ended before it finished.]",
  "[Agent call interrupted: the process running this conversation stopped before this agent finished, so it returned no result. Nobody asked it to stop.]",
  "[Request interrupted by user for tool use]",
  "[Tool call did not complete: the turn was ended to deliver the message that follows. Nothing refused it; re-run it if still needed.]",
  "[Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown. Check whether it took effect before relying on it or running it again.]",
  "[Tool call result not in this copy: this session was copied from another session before that session recorded this call's result. The call may have finished there, may still be running there, or may never have run. Check whether it took effect before relying on it or running it again.]",
  "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed.",
  "[Tool call skipped: the turn was stopped before this call ran, by the check whose denial is on another call in this batch. Nothing refused this call and it had no effects; re-run it if still needed.]",
  "[Tool call skipped: the turn ended to deliver the message that follows before this call ran. Nothing refused it; re-run it if still needed.]",
];

const startsWithMarker = (s: unknown): boolean => typeof s === "string" && MARKER_TEXTS.some((m) => s.startsWith(m));

// R65: a marker reply is a string content starting with a marker, or a non-empty block list whose
// every block is a text block starting with a marker or an is_error tool_result whose string
// content starts with one (the SDK's check, without trimming).
function isMarkerReply(content: unknown): boolean {
  if (typeof content === "string") return startsWithMarker(content);
  if (!Array.isArray(content) || content.length === 0) return false;
  return content.every((b: unknown) => {
    if (!isObject(b)) return false;
    if (b.type === "text") return startsWithMarker(b.text);
    return b.type === "tool_result" && b.is_error === true && startsWithMarker(b.content);
  });
}

export function instructionOf(r: Record<string, unknown>, lastSeenAt: string | null): Instruction | null {
  if (r.type === "user") return userInstruction(r, lastSeenAt);
  if (r.type === "attachment") return queuedInstruction(r, lastSeenAt);
  return null;
}

function userInstruction(r: Record<string, unknown>, lastSeenAt: string | null): Instruction | null {
  if (r.isSidechain === true || r.isMeta === true || r.isCompactSummary === true) return null;
  const message = r.message;
  if (!isObject(message)) return null;
  const content = message.content;
  if (isMarkerReply(content)) return null;
  let text = "";
  let hasImage = false;
  if (typeof content === "string") {
    text = content;
  } else if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const block of content) {
      if (!isObject(block)) continue;
      if (block.type === "tool_result") return null;
      if (block.type === "image") hasImage = true;
      else if (block.type === "text" && typeof block.text === "string") texts.push(block.text);
    }
    text = texts.join("\n");
  } else {
    return null;
  }
  const stripped = stripLeadingReminders(text);
  if (stripped !== text) {
    text = stripped;
    if (startsWithMarker(text)) return null;
  }
  if (text.trim() === "") {
    if (!hasImage) return null;
    return { at: readTimestamp(r) ?? lastSeenAt, source: "user", text: "", preview: "(이미지)" };
  }
  if (startsWithSystemTag(text)) return null;
  return { at: readTimestamp(r) ?? lastSeenAt, source: "user", text, preview: previewOf(text) };
}

function queuedInstruction(r: Record<string, unknown>, lastSeenAt: string | null): Instruction | null {
  const a = r.attachment;
  if (!isObject(a) || a.type !== "queued_command" || a.commandMode !== "prompt") return null;
  if (r.isMeta === true || a.isMeta === true) return null;
  if (typeof a.prompt !== "string") return null;
  const prompt = stripLeadingReminders(a.prompt);
  if (prompt.trim() === "" || startsWithSystemTag(prompt)) return null;
  return { at: readTimestamp(r) ?? lastSeenAt, source: "queued", text: prompt, preview: previewOf(prompt) };
}

const REMINDER_OPEN = "<system-reminder>";
const REMINDER_CLOSE = "</system-reminder>";

// R65: desktop-app and `--worktree` sessions open with complete <system-reminder> blocks before the
// real task text. Drops those leading blocks (and the whitespace around them); an unclosed block is
// left in place so the prefix check still rejects it.
function stripLeadingReminders(text: string): string {
  let t = text.trimStart();
  if (!t.startsWith(REMINDER_OPEN)) return text;
  while (t.startsWith(REMINDER_OPEN)) {
    const end = t.indexOf(REMINDER_CLOSE, REMINDER_OPEN.length);
    if (end === -1) return t;
    t = t.slice(end + REMINDER_CLOSE.length).trimStart();
  }
  return t;
}

function startsWithSystemTag(text: string): boolean {
  const t = text.trimStart();
  return NOT_INSTRUCTION_PREFIXES.some((p) => t.startsWith(p));
}

function previewOf(text: string): string {
  return collapsedPrefix(slashCommand(text) ?? text, PREVIEW_CODE_POINTS);
}

const WHITESPACE = /\s/;

/**
 * The first `max` code points of `s` with each whitespace run made one space and the ends trimmed
 * (the same as cutting `s.replace(/\s+/g, " ").trim()`), reading `s` only until `max` is reached.
 */
function collapsedPrefix(s: string, max: number): string {
  let out = "";
  let n = 0;
  let gap = false; // whitespace seen since the last kept character
  for (const ch of s) {
    if (n === max) break;
    if (WHITESPACE.test(ch)) {
      if (n > 0) gap = true;
      continue;
    }
    if (gap) {
      out += " ";
      n++;
      gap = false;
      if (n === max) break;
    }
    out += ch;
    n++;
  }
  return out;
}

/** What the first `<tag>` holds, trimmed. R374: no regular expression, which reads to the end again from every `<tag>` that is not closed. */
function inTag(text: string, tag: string): string | undefined {
  const start = text.indexOf(`<${tag}>`);
  if (start < 0) return undefined;
  const from = start + tag.length + 2;
  const end = text.indexOf(`</${tag}>`, from);
  return end < 0 ? undefined : text.slice(from, end).trim();
}

// "/name args" for a complete <command-name> pair; null when the text is not a slash command.
function slashCommand(text: string): string | null {
  const t = text.trimStart();
  if (!t.startsWith("<command-name>") && !t.startsWith("<command-message>")) return null;
  const name = inTag(t, "command-name");
  if (!name) return null;
  const args = inTag(t, "command-args");
  return args ? `${name} ${args}` : name;
}
