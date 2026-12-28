import { constants, promises as fs } from "node:fs";

/**
 * R381: a regular file opened for reading, with its size then; a symbolic link and anything that is no file throw. The
 * caller closes it and reads no further than the size.
 */
export async function openRegularFile(path: string): Promise<{ fh: fs.FileHandle; size: number }> {
  // O_NONBLOCK: opening a FIFO for reading must not wait for a writer.
  const fh = await fs.open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new Error("not a regular file");
    return { fh, size: st.size };
  } catch (err) {
    await fh.close().catch(() => undefined);
    throw err;
  }
}

/**
 * R381: the bytes of a regular file of at most `max` bytes; null for anything else, also for a symbolic link. Never more
 * than the size at opening. `onSize` is told that size before the bytes are read.
 */
export async function readRegularFile(path: string, max: number, onSize: (size: number) => void = () => {}): Promise<Buffer | null> {
  let opened: Awaited<ReturnType<typeof openRegularFile>>;
  try {
    opened = await openRegularFile(path);
  } catch {
    return null;
  }
  const { fh, size } = opened;
  try {
    if (size > max) return null;
    onSize(size);
    const buf = Buffer.alloc(size);
    let got = 0;
    while (got < size) {
      const { bytesRead } = await fh.read(buf, got, size - got, got);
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
