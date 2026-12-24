import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { CodeReader } from "./codeReader";
import { resolveInCopy, stripDot } from "./sanitize";

// R327: whether a file a flow names still holds what it held when the flow was found.

export interface FileText {
  repoKey: string;
  path: string;
  /** Of the lines, so that other line ends are no change; "" when the file was written while the flows were being found. */
  sha1: string;
}

const keyOf = (repoKey: string, path: string): string => `${repoKey}\0${stripDot(path)}`;

/** null when the file is not there or its lines cannot be read. */
async function hashOf(reader: CodeReader, repoKey: string, path: string): Promise<string | null> {
  const read = await reader.peek(repoKey, path); // no file state: only what a verdict reads has one (R112)
  return read.ok ? createHash("sha1").update(read.lines.join("\n")).digest("hex") : null;
}

/** In place of a hash: the file was written while the analyzer worked, so nobody knows which text it read. Equal to no hash. */
const UNKNOWN_TEXT = "";

/**
 * Whether the file, or its entry in the folder, is from `since` (ms) or later. ctime also moves when an older file takes its
 * place. An mtime of the future was set by hand: it says nothing.
 */
async function writtenSince(root: string | undefined, path: string, since: number): Promise<boolean> {
  const abs = root === undefined ? null : await resolveInCopy(root, stripDot(path));
  if (abs === null) return false;
  try {
    const st = await stat(abs);
    return (st.mtimeMs >= since && st.mtimeMs <= Date.now()) || st.ctimeMs >= since;
  } catch {
    return true;
  }
}

/** What the files hold now, or UNKNOWN_TEXT for one written since `since`. A file that cannot be read is left out. */
export async function readFileTexts(files: { repoKey: string; path: string }[], copyRoots: Map<string, string>, since: number): Promise<FileText[]> {
  const reader = new CodeReader(copyRoots);
  const out: FileText[] = [];
  for (const { repoKey, path } of files) {
    const sha1 = await hashOf(reader, repoKey, path);
    if (sha1 !== null) out.push({ repoKey, path, sha1: (await writtenSince(copyRoots.get(repoKey), path, since)) ? UNKNOWN_TEXT : sha1 });
  }
  return out;
}

/** Tells the files that hold something else in `reader` than they did in `then`; one that was not read then and can be now counts as changed. */
export function changedFiles(then: FileText[], reader: CodeReader): (repoKey: string, path: string) => Promise<boolean> {
  const was = new Map(then.map((f) => [keyOf(f.repoKey, f.path), f.sha1]));
  const known = new Map<string, Promise<boolean>>();
  return (repoKey, path) => {
    const key = keyOf(repoKey, path);
    let changed = known.get(key);
    if (changed === undefined) {
      changed = hashOf(reader, repoKey, path).then((now) => now !== (was.get(key) ?? null));
      known.set(key, changed);
    }
    return changed;
  };
}
