import { constants, promises as fs } from "node:fs";

/**
 * R381: the bytes of a regular file of at most `max` bytes; null for anything else, also for a symbolic link. Never more
 * than the size at opening. `onSize` is told that size before the bytes are read.
 */
export async function readRegularFile(path: string, max: number, onSize: (size: number) => void = () => {}): Promise<Buffer | null> {
  let fh: fs.FileHandle;
  try {
    // O_NONBLOCK: opening a FIFO for reading must not wait for a writer.
    fh = await fs.open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > max) return null;
    onSize(st.size);
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) {
      const { bytesRead } = await fh.read(buf, got, st.size - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    return buf.subarray(0, got);
  } catch {
    return null;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/** R381: whether the path is a folder itself and not a symbolic link to one. */
export async function isOwnFolder(path: string): Promise<boolean> {
  try {
    return (await fs.lstat(path)).isDirectory();
  } catch {
    return false;
  }
}
