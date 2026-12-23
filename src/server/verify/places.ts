import { createHash } from "node:crypto";
import type { MergedAnalysisOutput } from "../analysis/merge";
import { CodeReader } from "./codeReader";
import { stripDot } from "./sanitize";

// R327: whether the lines a flow names still hold what they held when the flow was found.

/** Lines from..to of a file (1-based, inclusive). */
export interface Place {
  repoKey: string;
  path: string;
  from: number;
  to: number;
}

/** What a place held when the flows were found: a hash of its lines. */
export interface PlaceText extends Place {
  sha1: string;
}

/** The place of a single line reaches from the top of the file: the same text at the same number can be another line. */
export const linePlace = (at: { repo: string; path: string; line: number }): Place => ({ repoKey: at.repo, path: at.path, from: 1, to: at.line });

export const stepPlace = (n: { repo: string; path: string; lineStart: number; lineEnd: number }): Place => ({ repoKey: n.repo, path: n.path, from: n.lineStart, to: n.lineEnd });

const keyOf = (p: Place): string => `${p.repoKey}\0${stripDot(p.path)}\0${p.from}\0${p.to}`;

/** null when the lines are not there or cannot be read. */
async function hashOf(reader: CodeReader, p: Place): Promise<string | null> {
  const read = await reader.peek(p.repoKey, p.path); // no file state: only what a verdict reads has one (R112)
  if (!read.ok || p.from < 1 || p.to < p.from || p.to > read.lines.length) return null;
  return createHash("sha1").update(read.lines.slice(p.from - 1, p.to).join("\n")).digest("hex");
}

/** What the steps, the trigger lines and the cause lines hold now. A place that cannot be read is left out. */
export async function readPlaces(flows: MergedAnalysisOutput["flows"], copyRoots: Map<string, string>): Promise<PlaceText[]> {
  const places = new Map<string, Place>();
  const add = (p: Place): unknown => places.set(keyOf(p), p);
  for (const flow of flows) {
    for (const s of flow.steps) if (s.node !== undefined) add(stepPlace(s.node));
    for (const e of flow.entries) if (e.trigger?.line !== undefined) add(linePlace(e.trigger.line));
    for (const c of flow.debug?.causes ?? []) if ("line" in c.line) add(linePlace(c.line));
  }
  const reader = new CodeReader(copyRoots);
  const out: PlaceText[] = [];
  for (const p of places.values()) {
    const sha1 = await hashOf(reader, p);
    if (sha1 !== null) out.push({ ...p, path: stripDot(p.path), sha1 });
  }
  return out;
}

/** Tells the places that hold something else in `reader` than they did in `then`; a place that was not read then counts as changed. */
export function changedPlaces(then: PlaceText[], reader: CodeReader): (p: Place) => Promise<boolean> {
  const was = new Map(then.map((p) => [keyOf(p), p.sha1]));
  return async (p) => (was.get(keyOf(p)) ?? null) !== (await hashOf(reader, p));
}
