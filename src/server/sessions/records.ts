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

export function cutCodePoints(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join("");
}

// The record's own timestamp when it is a readable time string.
export function readTimestamp(r: Record<string, unknown>): string | null {
  const t = r.timestamp;
  return typeof t === "string" && !Number.isNaN(Date.parse(t)) ? t : null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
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
  const prompt = a.prompt;
  if (typeof prompt !== "string" || prompt.trim() === "" || startsWithSystemTag(prompt)) return null;
  return { at: readTimestamp(r) ?? lastSeenAt, source: "queued", text: prompt, preview: previewOf(prompt) };
}

function startsWithSystemTag(text: string): boolean {
  const t = text.trimStart();
  return NOT_INSTRUCTION_PREFIXES.some((p) => t.startsWith(p));
}

function previewOf(text: string): string {
  return cutCodePoints(collapse(slashCommand(text) ?? text), PREVIEW_CODE_POINTS);
}

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

// "/name args" for a complete <command-name> pair; null when the text is not a slash command.
function slashCommand(text: string): string | null {
  const t = text.trimStart();
  if (!t.startsWith("<command-name>") && !t.startsWith("<command-message>")) return null;
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(t)?.[1]?.trim();
  if (!name) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t)?.[1]?.trim();
  return args ? `${name} ${args}` : name;
}
