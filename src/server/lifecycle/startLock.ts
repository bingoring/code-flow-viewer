import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export class StartLockTimeoutError extends Error {
  constructor() {
    super("timed out waiting for the start lock");
    this.name = "StartLockTimeoutError";
  }
}

interface Owner {
  pid: number;
  ms: number;
  token: string | undefined;
  raw: string;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const rand = () => randomBytes(8).toString("hex");

function readOwner(dir: string): Owner | null {
  try {
    const raw = readFileSync(join(dir, "owner"), "utf8");
    const [pid, ms, token] = raw.trim().split(/\s+/);
    const p = Number(pid);
    const m = Number(ms);
    if (!Number.isInteger(p) || p <= 0 || !Number.isFinite(m)) return null;
    return { pid: p, ms: m, token, raw };
  } catch {
    return null;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Cross-process start lock (R5). The lock is a directory built under a temp name with its owner
 * file already inside, then renamed to `lockDir`; rename onto a non-empty directory fails, and
 * onto an empty one succeeds, so a half-created lock never blocks anyone.
 */
export async function withStartLock<T>(
  lockDir: string,
  fn: () => Promise<T>,
  opts: { waitMs?: number; staleMs?: number; pollMs?: number } = {},
): Promise<T> {
  const { waitMs = 15000, staleMs = 30000, pollMs = 100 } = opts;
  const deadline = Date.now() + waitMs;
  const me = rand();
  mkdirSync(dirname(lockDir), { recursive: true });

  for (;;) {
    const tmp = `${lockDir}.${process.pid}.${rand()}`;
    mkdirSync(tmp);
    writeFileSync(join(tmp, "owner"), `${process.pid} ${Date.now()} ${me}`);
    let held = false;
    try {
      renameSync(tmp, lockDir);
      held = true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      rmSync(tmp, { recursive: true, force: true });
      if (code !== "EEXIST" && code !== "ENOTEMPTY") throw e;
    }
    if (held) break;

    const seen = readOwner(lockDir);
    const stale = seen === null || !isAlive(seen.pid) || Date.now() - seen.ms > staleMs;
    if (stale) {
      const moved = `${lockDir}.stale.${process.pid}.${rand()}`;
      try {
        renameSync(lockDir, moved);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; // someone else cleared it first
        throw e;
      }
      if (readOwner(moved)?.raw === seen?.raw) {
        rmSync(moved, { recursive: true, force: true });
      } else {
        // A fresh lock was taken in between; put it back.
        try {
          renameSync(moved, lockDir);
        } catch {
          rmSync(moved, { recursive: true, force: true });
        }
      }
      continue;
    }
    if (Date.now() > deadline) throw new StartLockTimeoutError();
    await sleep(pollMs);
  }

  try {
    return await fn();
  } finally {
    if (readOwner(lockDir)?.token === me) rmSync(lockDir, { recursive: true, force: true });
  }
}
