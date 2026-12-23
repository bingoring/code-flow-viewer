import { posix } from "node:path";
import { isMark, scanText, type Scan } from "./codeScan";
import { stripDot } from "./sanitize";

// R294, R295 (2-10): a `.vue` file whose script is another file. Only what the template evaluates is code here: the
// values of `@`, `:` and `v-` attributes and what stands in `{{ }}`.

export interface SplitTemplate {
  /** The `src` of the only script tag. */
  script: string;
  /** The first and last line of the template block. */
  start: number;
  end: number;
  /** For a line the names its expressions use as values of their own: no member, no object key, no filter. */
  uses: Map<number, Set<string>>;
  /** The names the template makes itself: variables of `v-for`, of slots and of functions written in it. */
  own: Set<string>;
}

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

/** The text with its HTML comments blanked; null when one does not close. */
function withoutComments(text: string): string | null {
  let out = "";
  let i = 0;
  for (let at = text.indexOf("<!--"); at !== -1; at = text.indexOf("<!--", i)) {
    const end = text.indexOf("-->", at + 4);
    if (end === -1) return null;
    out += text.slice(i, at) + blank(text.slice(at, end + 3));
    i = end + 3;
  }
  return out + text.slice(i);
}

const NAMES = /[A-Za-z_$][\w$]*/g;
const SLOT = /^(?:#|v-slot\b|slot-scope$|scope$)/;
const FOR_WORD = /\s(?:in|of)\s/;
const ENTITY = /&#?\w+;/;

/** The names between two brackets, or the one name at `i`. */
function namesAt({ tokens, pair }: Scan, i: number): string[] {
  const end = tokens[i]?.kind === "open" ? pair[i]! : i + 1;
  return tokens.slice(i, end).filter((t) => t.kind === "word").map((t) => t.text);
}

/** Adds what an expression uses to `uses` and the names it makes itself (parameters, variables) to `own`. */
function readExpression(code: string, line: number, uses: Map<number, Set<string>>, own: Set<string>): void {
  // Written with entities it is another text than it seems, and what cannot be read for sure uses nothing.
  const scan = ENTITY.test(code) ? null : scanText(code, "js", line);
  if (scan === null || !scan.sure || !scan.balanced) return;
  const { tokens, pair } = scan;
  for (const [i, t] of tokens.entries()) {
    const before = tokens[i - 1];
    if (isMark(t, "=>")) for (const n of namesAt(scan, before?.kind === "close" ? pair[i - 1]! : i - 1)) own.add(n);
    if (t.kind !== "word") continue;
    if (t.text === "function") for (const n of namesAt(scan, isMark(tokens[i + 1], "(") ? i + 1 : i + 2)) own.add(n);
    else if (t.text === "const" || t.text === "let" || t.text === "var") for (const n of namesAt(scan, i + 1)) own.add(n);
    // `{ save() {…} }` makes a function of that name.
    if (isMark(tokens[i + 1], "(") && isMark(tokens[pair[i + 1]! + 1], "{")) continue;
    // A member, a filter (`x | name`), an object key, an object of its own, a name that is set.
    if ([".", "?.", "|"].some((m) => isMark(before, m)) || [":", ".", "?.", "="].some((m) => isMark(tokens[i + 1], m))) continue;
    const names = uses.get(t.line);
    if (names === undefined) uses.set(t.line, new Set([t.text]));
    else names.add(t.text);
  }
}

/** Reads the markup of `text` between two offsets, the first of them on line 1 or below; null when it is not certain. */
function readMarkup(text: string, from: number, to: number): Pick<SplitTemplate, "uses" | "own"> | null {
  const own = new Set<string>();
  const uses = new Map<number, Set<string>>();
  let line = 1;
  let counted = 0;
  const read = (start: number, end: number): void => {
    for (let k = text.indexOf("\n", counted); k !== -1 && k < start; k = text.indexOf("\n", k + 1)) line++;
    counted = start;
    readExpression(text.slice(start, end), line, uses, own);
  };
  const isSpace = (i: number): boolean => /\s/.test(text[i]!);
  let i = from;
  while (i < to) {
    if (text.startsWith("{{", i)) {
      const end = text.indexOf("}}", i + 2);
      if (end === -1 || end > to) return null;
      read(i + 2, end);
      i = end + 2;
      continue;
    }
    if (text[i] !== "<" || !/[A-Za-z]/.test(text[i + 1] ?? "")) {
      i++;
      continue;
    }
    // A tag: its name, then attributes up to `>`.
    while (i < to && !isSpace(i) && text[i] !== ">" && text[i] !== "/") i++;
    while (i < to && text[i] !== ">") {
      if (isSpace(i) || text[i] === "/") {
        i++;
        continue;
      }
      const nameStart = i;
      while (i < to && !isSpace(i) && text[i] !== "=" && text[i] !== ">" && !text.startsWith("/>", i)) i++;
      if (i === nameStart) return null; // a `=` without a name
      const name = text.slice(nameStart, i);
      if (name === "v-pre") return null; // what is inside is shown as it is written
      let j = i;
      while (j < to && isSpace(j)) j++;
      if (text[j] !== "=") continue;
      j++;
      while (j < to && isSpace(j)) j++;
      const quote = text[j];
      let start = j;
      let end: number;
      if (quote === '"' || quote === "'") {
        start = j + 1;
        end = text.indexOf(quote, start);
        if (end === -1 || end > to) return null;
        i = end + 1;
      } else {
        end = j;
        while (end < to && !isSpace(end) && text[end] !== ">") end++;
        i = end;
      }
      const value = text.slice(start, end);
      if (SLOT.test(name)) for (const [n] of value.matchAll(NAMES)) own.add(n);
      else if (name === "v-for") {
        const word = FOR_WORD.exec(value);
        if (word === null) return null;
        for (const [n] of value.slice(0, word.index).matchAll(NAMES)) own.add(n);
        read(start + word.index + word[0].length, end);
      } else if (/^(?:@|:|v-)/.test(name)) read(start, end);
    }
  }
  return { uses, own };
}

/** R294: the template of a `.vue` file with one script tag that names another file; null for any other file. */
export function splitTemplate(lines: string[]): SplitTemplate | null {
  const text = withoutComments(lines.join("\n"));
  if (text === null) return null;
  const scripts = [...text.matchAll(/<script(?=[\s>/])([^>]{0,500})/gi)];
  const script = scripts.length === 1 ? /(?:^|\s)src\s*=\s*(["'])([^"'\n]+)\1/.exec(scripts[0]![1]!)?.[2] : undefined;
  if (script === undefined) return null;
  const opens = [...text.matchAll(/^<template(?=[\s>])([^>]{0,500})>/gm)];
  const closes = [...text.matchAll(/^<\/template\s*>/gm)];
  if (opens.length !== 1 || closes.length !== 1 || /(?:^|\s)lang\s*=/.test(opens[0]![1]!)) return null;
  const from = opens[0]!.index + opens[0]![0].length;
  const to = closes[0]!.index;
  if (to < from) return null;
  const read = readMarkup(text, from, to);
  if (read === null) return null;
  const lineOf = (offset: number): number => text.slice(0, offset).split("\n").length;
  return { script, start: lineOf(from), end: lineOf(to), ...read };
}

/** R294: whether the `src` written in one file is the other file, letter for letter. */
export function pointsTo(vuePath: string, script: string, file: string): boolean {
  if (!/^\.\.?\//.test(script)) return false;
  return posix.normalize(posix.join(posix.dirname(stripDot(vuePath)), script)) === stripDot(file);
}

/** R295: whether a line of the template uses the name as a value of its own. */
export function usesName(template: SplitTemplate, line: number, name: string): boolean {
  return !template.own.has(name) && template.uses.get(line)?.has(name) === true;
}
