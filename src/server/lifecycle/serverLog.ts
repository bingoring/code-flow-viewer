import { closeSync, fstatSync, ftruncateSync, openSync, readSync, statSync, writeSync } from "node:fs";

export const MAX_LOG_BYTES = 10 * 1024 * 1024;
export const KEPT_LOG_BYTES = 1024 * 1024;

/**
 * R412: keeps the last part of the server log once it is over its limit. Requests are logged before anyone is known to have
 * opened the screen, so without a limit whoever reaches the port could fill the disk. `fd` is the output of the server,
 * opened to append; one that is not `file` now, when the server starts (a terminal, or a file of the user's own), stays as
 * it is. A log that is removed or renamed later is written to all the same, and is emptied then: `fd` cannot be read. Both
 * calls may throw.
 */
export function logTrimmer(fd: number, file: string): () => void {
  const isNamed = (): boolean => {
    const out = fstatSync(fd);
    const named = statSync(file, { throwIfNoEntry: false });
    return out.isFile() && named?.ino === out.ino && named.dev === out.dev;
  };
  if (!isNamed()) return () => {};
  return () => {
    const { size } = fstatSync(fd);
    if (size <= MAX_LOG_BYTES) return;
    const tail = isNamed() ? lastLines(file, size) : null;
    ftruncateSync(fd, 0);
    if (tail !== null) writeSync(fd, tail);
  };
}

/** The last KEPT_LOG_BYTES of a file of `size` bytes, from the start of a line. */
function lastLines(file: string, size: number): Buffer {
  const tail = Buffer.alloc(KEPT_LOG_BYTES);
  const from = openSync(file, "r");
  try {
    const got = readSync(from, tail, 0, tail.length, size - tail.length);
    return tail.subarray(tail.indexOf("\n") + 1, got);
  } finally {
    closeSync(from);
  }
}
