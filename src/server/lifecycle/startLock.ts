import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isAlive } from "./processAlive";

export class StartLockTimeoutError extends Error {
  constructor() {
    super("timed out waiting for the start lock");
    this.name = "StartLockTimeoutError";
  }
}

/** The lock module's own file work failed for a reason R5 does not handle (R41); the original error is the cause. */
export class StartLockIoError extends Error {
  constructor(cause: unknown) {
    super("start lock file operation failed");
    this.name = "StartLockIoError";
    this.cause = cause;
  }
}

/** Runs one of the lock module's own file operations; any failure becomes a StartLockIoError. */
function io<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    throw new StartLockIoError(e);
  }
}

type Seen = { kind: "missing" } | { kind: "bad"; raw: string } | { kind: "ok"; pid: number; ms: number; token: string; raw: string };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const rand = () => randomBytes(8).toString("hex");

/** Owner file is exactly "<pid> <epoch ms> <token>". Missing (ENOENT) is told apart from bad. */
function readOwner(dir: string): Seen {
  let raw: string;
  try {
    raw = readFileSync(join(dir, "owner"), "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? { kind: "missing" } : { kind: "bad", raw: "" };
  }
  const parts = raw.trim().split(/\s+/);
  if (parts.length !== 3) return { kind: "bad", raw };
  const [pid, ms, token] = parts as [string, string, string];
  const p = Number(pid);
  const m = Number(ms);
  if (!Number.isInteger(p) || p <= 0 || !Number.isFinite(m)) return { kind: "bad", raw };
  return { kind: "ok", pid: p, ms: m, token, raw };
}

const sameSeen = (a: Seen, b: Seen): boolean =>
  a.kind === b.kind && (a.kind === "missing" || (b.kind !== "missing" && a.raw === b.raw));

/** lstat with bigint inodes; undefined when the path is gone. */
const statLock = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });

/**
 * Is `moved` the lock that was judged stale? Its owner must read the same; an ownerless lock must
 * also be the same folder (inode recorded at judgment), since any two ownerless reads look alike.
 */
function isJudgedLock(moved: string, seen: Seen, ino: bigint | undefined): boolean {
  if (!sameSeen(readOwner(moved), seen)) return false;
  return seen.kind !== "missing" || (ino !== undefined && statLock(moved)?.ino === ino);
}

/**
 * Cross-process start lock (R5). The lock is a directory built under a temp name with its owner
 * file already inside, then renamed to `lockDir`; rename onto a non-empty directory fails, and
 * onto an empty one succeeds, so a half-created lock never blocks anyone.
 *
 * Invariant: while every owner is live and fresh, the stale branch is never entered. A missing
 * owner alone never makes a lock stale, because live holders show one for an instant while they
 * hand the lock over; only an ownerless folder unchanged for `staleMs` is a broken lock.
 */
export async function withStartLock<T>(
  lockDir: string,
  fn: () => Promise<T>,
  opts: { waitMs?: number; staleMs?: number; pollMs?: number } = {},
): Promise<T> {
  const { waitMs = 15000, staleMs = 30000, pollMs = 100 } = opts;
  const deadline = Date.now() + waitMs;
  const me = rand();
  io(() => mkdirSync(dirname(lockDir), { recursive: true, mode: 0o700 }));
  let missingBefore = false;

  for (;;) {
    const tmp = `${lockDir}.${process.pid}.${rand()}`;
    try {
      mkdirSync(tmp);
      writeFileSync(join(tmp, "owner"), `${process.pid} ${Date.now()} ${me}`);
    } catch (e) {
      try {
        rmSync(tmp, { recursive: true, force: true });
      } catch {
        // the original error is the one to report
      }
      throw new StartLockIoError(e);
    }
    let held = false;
    try {
      renameSync(tmp, lockDir);
      held = true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      io(() => rmSync(tmp, { recursive: true, force: true }));
      if (code !== "EEXIST" && code !== "ENOTEMPTY") throw new StartLockIoError(e);
    }
    if (held) break;

    const seen = readOwner(lockDir);
    if (seen.kind === "missing" && !missingBefore) {
      missingBefore = true; // the holder may be releasing right now: retry the acquire without sleeping
      continue;
    }
    let stale: boolean;
    let judgedIno: bigint | undefined;
    if (seen.kind === "missing") {
      // Never stale by count of misses: only an ownerless folder older than staleMs is broken.
      const st = statLock(lockDir); // undefined: it was just released
      judgedIno = st?.ino;
      stale = st !== undefined && Date.now() - Number(st.mtimeMs) > staleMs;
    } else {
      missingBefore = false;
      // Re-read after judging: the owner read above may have released and exited since, and a live
      // process may hold the lock now. Only a lock still showing the judged owner is stale.
      stale =
        (seen.kind === "bad" || !isAlive(seen.pid) || Date.now() - seen.ms > staleMs) &&
        sameSeen(readOwner(lockDir), seen);
    }
    if (stale) {
      const moved = `${lockDir}.stale.${process.pid}.${rand()}`;
      try {
        renameSync(lockDir, moved);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") continue; // someone else cleared it first
        throw new StartLockIoError(e);
      }
      if (isJudgedLock(moved, seen, judgedIno)) {
        io(() => rmSync(moved, { recursive: true, force: true }));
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
    // Never throws and never leaves an empty lock folder behind: rename away first, then remove.
    try {
      const owner = readOwner(lockDir);
      if (owner.kind === "ok" && owner.token === me) {
        const rel = `${lockDir}.release.${process.pid}.${rand()}`;
        renameSync(lockDir, rel);
        rmSync(rel, { recursive: true, force: true });
      }
    } catch {
      // release errors must not mask fn's result or error
    }
  }
}
