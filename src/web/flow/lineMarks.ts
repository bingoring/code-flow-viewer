// What is to be said of the lines of a block of code or of a diff (2-8 R249~R251, 2-9 R278, R279). Pure.
import type { Verdict } from "../../shared/verdicts";
import type { FlowCard } from "./model";

/** One thing about a line, by its number. */
export type CodeMark = { line: number } & (
  | { kind: "cause"; name: string; confirmed: boolean }
  /** `claimed`: the analyzer only named the line, and what stands above the block says so (R158). */
  | { kind: "evidence"; claimed: boolean }
  /** The flow goes on from here to `card`; the verdict is that of the link. `why`: in the analyzer's words, null when the link is not confirmed. */
  | { kind: "next"; card: FlowCard; verdict: Verdict; why: string | null }
  /** What the analyzer says the line does. */
  | { kind: "text"; text: string }
);

export type NextMark = Extract<CodeMark, { kind: "next" }>;

/** What is said of the lines of a diff. A cause names a line by its number before the edit, a next step by the one after it. */
export interface DiffMarks {
  before: CodeMark[];
  after: CodeMark[];
}

const TONES = ["cause", "evidence", "next"] as const;
const ORDER: CodeMark["kind"][] = [...TONES, "text"];

/** R249: what is said of one line, in the order it is said in. */
export const marksOn = (marks: CodeMark[], line: number): CodeMark[] =>
  marks.filter((m) => m.line === line).sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));

export const isNext = (mark: CodeMark): mark is NextMark => mark.kind === "next";

/** R250: what the ground of a line tells: the first of its marks that has one. A step that is not confirmed has none, nor has a text (R279). */
export function toneOf(marks: CodeMark[]): (typeof TONES)[number] | null {
  const told = marks.filter((m) => !isNext(m) || m.verdict.confirmed).map((m) => m.kind);
  return TONES.find((kind) => told.includes(kind)) ?? null;
}

/** R251: the step a press anywhere on the line leads to: the only one, when it is confirmed. */
export function pressLeadsTo(marks: CodeMark[]): number | null {
  const [only, ...others] = marks.filter(isNext);
  return only && others.length === 0 && only.verdict.confirmed ? only.card.id : null;
}

/** Characters that change the order in which the rest of a line is drawn, and are not drawn themselves. */
const TURNS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** R394: the code of a line with those characters written out, so that it is read in the order of the file. */
export const inFileOrder = (text: string): string => text.replace(TURNS, (char) => `⟨U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`);

const MAX_INDENT = 12;
const TAB = 8;

/** R249: how many places in front of the code of a line are empty. */
export function indentOf(text: string): number {
  let places = 0;
  for (const char of text) {
    if (char === "\t") places += TAB - (places % TAB);
    else if (char === " ") places++;
    else break;
  }
  return Math.min(places, MAX_INDENT);
}
