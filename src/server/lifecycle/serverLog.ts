import { closeSync, fstatSync, ftruncateSync, openSync, readSync, statSync, writeSync } from "node:fs";

export const MAX_LOG_BYTES = 10 * 1024 * 1024;
export const KEPT_LOG_BYTES = 1024 * 1024;

/**
 * R412: keeps the last part of the server log once it is over its limit. Requests are logged before anyone is known to have
 * opened the screen, so without a limit whoever reaches the port could fill the disk. `fd` is the output of the server,
 * opened to append; one that is not `file` (a terminal, or a file of the user's own) stays as it is. May throw.
 */
export function trimLog(fd: number, file: string): void {
  const out = fstatSync(fd);
  if (!out.isFile() || out.size <= MAX_LOG_BYTES) return;
  const named = statSync(file);
  if (named.ino !== out.ino || named.dev !== out.dev) return;
  const tail = Buffer.alloc(KEPT_LOG_BYTES);
  const from = openSync(file, "r"); // the output cannot be read
  let size: number;
  try {
    size = readSync(from, tail, 0, tail.length, out.size - tail.length);
  } finally {
    closeSync(from);
  }
  ftruncateSync(fd, 0);
  writeSync(fd, tail.subarray(tail.indexOf("\n") + 1, size)); // from the start of a line
}
