import { stat } from "node:fs/promises";
import type { CodeSnippetResponse } from "../../shared/api";
import { readGitBlob } from "../git/git";
import { MAX_LINE_LENGTH } from "../limits";
import { blobSha1OfBytes, readBlob, splitLines, type BlobRead } from "../verify/codeReader";
import { resolveInCopy } from "../verify/sanitize";
import type { FileStateRow } from "../verify/types";
import { isDirectory } from "./copies";

/** The file as it is now, read once. "missing" also when it is outside the copy or not a regular file. */
export async function readNow(copyRoot: string, relPath: string): Promise<BlobRead | "missing" | "unreadable"> {
  const abs = await resolveInCopy(copyRoot, relPath);
  if (abs === null) return "missing";
  try {
    // stat first: a FIFO or device is "not a regular file", and reading it could wait forever. Only resolveInCopy may have
    // opened it, without waiting, to find out whether a path it could not confirm opens at all.
    if (!(await stat(abs)).isFile()) return "missing";
    return await readBlob(abs);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR" ? "missing" : "unreadable";
  }
}

/**
 * R137: the lines from..to of a file of the flow. The content with the stored hash comes first: the file now, else git in
 * the chosen copy, else git in the run's base copy. Without it, the file as it is now.
 */
export async function readSnippet(args: {
  copyRoot: string;
  baseCopyPath: string | null;
  file: FileStateRow;
  from: number;
  to: number;
  env: NodeJS.ProcessEnv;
}): Promise<CodeSnippetResponse> {
  const { copyRoot, baseCopyPath, file, from, to, env } = args;
  const { repoKey, path, blobSha1 } = file;

  const snippet = (bytes: Buffer | null, content: "analyzed" | "current"): CodeSnippetResponse => {
    if (bytes === null || bytes.includes(0)) return { repoKey, path, content: "unavailable", reason: "too_large_or_binary" };
    const all = splitLines(new TextDecoder("utf-8").decode(bytes));
    const asked = all.slice(from - 1, to);
    return {
      repoKey,
      path,
      content,
      from,
      totalLines: all.length,
      lines: asked.map((l) => l.slice(0, MAX_LINE_LENGTH)),
      cutLines: asked.some((l) => l.length > MAX_LINE_LENGTH),
    };
  };

  const now = await readNow(copyRoot, path);
  if (blobSha1 !== null) {
    if (typeof now !== "string" && now.sha1 === blobSha1) return snippet(now.content, "analyzed");
    const roots = [copyRoot];
    if (baseCopyPath !== null && baseCopyPath !== copyRoot && (await isDirectory(baseCopyPath))) roots.push(baseCopyPath);
    for (const root of roots) {
      const old = await readGitBlob(root, blobSha1, { env });
      if (old !== null && blobSha1OfBytes(old) === blobSha1) return snippet(old, "analyzed");
    }
  }
  if (typeof now !== "string") return snippet(now.content, "current");
  return { repoKey, path, content: "unavailable", reason: now };
}
