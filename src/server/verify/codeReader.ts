import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { MAX_CONTENT_BYTES } from "../limits";
import type { FileStateRow } from "./types";
import { resolveInCopy, stripDot } from "./sanitize";
import { searchedLines } from "./searchedLines";

// R111, R112, R113: reads files of the code copy once, hashes them as git blobs and splits them into lines.

/** The lines of a readable file. */
class FileLines {
  readonly ok = true;
  #masked: string[] | undefined;
  readonly #path: string;
  constructor(
    path: string,
    readonly lines: string[],
  ) {
    this.#path = path;
  }
  /** R113: the lines to search, with module imports blanked. Built once per file, on first use. */
  get masked(): string[] {
    return (this.#masked ??= searchedLines(this.#path, this.lines));
  }
}

export type ReadFile =
  | FileLines
  | { ok: false; reason: "file_missing" | "file_unreadable" | "path_outside_copy" | "repo_missing" };

export interface CodeReaderOptions {
  /** Called once per real disk read (test injection point for the "read once" rule). */
  onDiskRead?: (absPath: string) => void;
}

interface Loaded {
  result: ReadFile;
  state: FileStateRow["state"];
  blobSha1: string | null;
}

export interface BlobRead {
  sha1: string;
  /** The whole content, or null when it is over the line limit or has a NUL byte. */
  content: Buffer | null;
  size: number;
}

/** R113: lines split on LF with one trailing CR removed per line; a final LF adds no empty line. */
export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  return lines.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
}

/** Streams the file once: git blob sha1 of its bytes (R112), and the bytes when they are fit for line content (R111). */
export async function readBlob(absPath: string): Promise<BlobRead> {
  // O_NONBLOCK: opening a FIFO must not wait for a writer; the isFile check below then rejects it.
  const fh = await open(absPath, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw Object.assign(new Error("not a regular file"), { code: "EISDIR" });
    const hash = createHash("sha1").update(`blob ${st.size}\0`);
    const keep = st.size <= MAX_CONTENT_BYTES;
    const chunks: Buffer[] = [];
    let total = 0;
    let hasNul = false;
    for await (const chunk of fh.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024 }) as AsyncIterable<Buffer>) {
      hash.update(chunk);
      total += chunk.length;
      if (!hasNul && chunk.includes(0)) hasNul = true;
      if (keep) chunks.push(chunk);
    }
    // The file changed while it was read: the header size no longer matches the bytes.
    if (total !== st.size) throw Object.assign(new Error("file changed during read"), { code: "EAGAIN" });
    return { sha1: hash.digest("hex"), content: keep && !hasNul ? Buffer.concat(chunks) : null, size: total };
  } finally {
    await fh.close();
  }
}

/** R112: sha1("blob <size>\0" + bytes) as lowercase hex, for bytes in memory. readBlob gives the same hash for a file. */
export function blobSha1OfBytes(bytes: Buffer): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

export class CodeReader {
  private readonly cache = new Map<string, Promise<Loaded>>();
  /** Insertion-ordered rows of the (repoKey, path) pairs that passed the path check. */
  private readonly rows = new Map<string, FileStateRow>();

  constructor(
    private readonly copyRoots: Map<string, string>,
    private readonly options: CodeReaderOptions = {},
  ) {}

  hasRepo(repoKey: string): boolean {
    return this.copyRoots.has(repoKey);
  }

  /** The same as `read` without a file state row: for a file that is only opened to find another one (R112, 2-7). */
  async peek(repoKey: string, rawPath: string): Promise<ReadFile> {
    return (await this.load(repoKey, stripDot(rawPath)))?.result ?? { ok: false, reason: "repo_missing" };
  }

  async read(repoKey: string, rawPath: string): Promise<ReadFile> {
    const relPath = stripDot(rawPath);
    const value = await this.load(repoKey, relPath);
    if (value === null) return { ok: false, reason: "repo_missing" };
    const key = `${repoKey}\0${relPath}`;
    // path_outside_copy produces no file state row (R112).
    if (value.result.ok || value.result.reason !== "path_outside_copy") {
      if (!this.rows.has(key)) this.rows.set(key, { repoKey, path: relPath, state: value.state, blobSha1: value.blobSha1 });
    }
    return value.result;
  }

  /** One row per distinct (repoKey, path) that passed the path check. */
  fileStates(): FileStateRow[] {
    return [...this.rows.values()];
  }

  /** Reads a file once; null for a repo without a copy. */
  private async load(repoKey: string, relPath: string): Promise<Loaded | null> {
    const root = this.copyRoots.get(repoKey);
    if (root === undefined) return null;
    const key = `${repoKey}\0${relPath}`;
    let loaded = this.cache.get(key);
    if (loaded === undefined) {
      loaded = this.loadUncached(root, relPath);
      this.cache.set(key, loaded);
    }
    return loaded;
  }

  private async loadUncached(root: string, relPath: string): Promise<Loaded> {
    const abs = await resolveInCopy(root, relPath);
    if (abs === null) return { result: { ok: false, reason: "path_outside_copy" }, state: "unreadable", blobSha1: null };
    this.options.onDiskRead?.(abs);
    try {
      const blob = await readBlob(abs);
      if (blob.content === null) return { result: { ok: false, reason: "file_unreadable" }, state: "ok", blobSha1: blob.sha1 };
      const text = new TextDecoder("utf-8").decode(blob.content);
      return { result: new FileLines(relPath, splitLines(text)), state: "ok", blobSha1: blob.sha1 };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return { result: { ok: false, reason: "file_missing" }, state: "missing", blobSha1: null };
      return { result: { ok: false, reason: "file_unreadable" }, state: "unreadable", blobSha1: null };
    }
  }
}
