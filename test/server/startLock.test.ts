import { afterEach, describe, it, expect } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withStartLock, StartLockIoError, StartLockTimeoutError } from "../../src/server/lifecycle/startLock";

const made: string[] = [];
const lockDir = () => {
  const d = mkdtempSync(join(tmpdir(), "cfv-lock-"));
  made.push(d);
  return join(d, "start.lock");
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("startLock (R5)", () => {
  it("serializes concurrent holders and releases after fn, even on throw", async () => {
    const l = lockDir(); const spans: Array<[number, number]> = [];
    const body = async () => { const s = Date.now(); await sleep(150); spans.push([s, Date.now()]); };
    await Promise.all([withStartLock(l, body), withStartLock(l, body)]);
    const [a, b] = spans.sort((x, y) => x[0] - y[0]);
    expect(b![0]).toBeGreaterThanOrEqual(a![1]);
    await expect(withStartLock(l, async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(existsSync(l)).toBe(false);
    expect(readdirSync(dirname(l))).toEqual([]);   // 임시 폴더와 stale 폴더가 남지 않는다
  });

  it("takes over an empty lock folder and one whose owner is unreadable", async () => {
    const empty = lockDir(); mkdirSync(empty);
    await expect(withStartLock(empty, async () => "ok", { waitMs: 500 })).resolves.toBe("ok");
    const junk = lockDir(); mkdirSync(junk); writeFileSync(join(junk, "owner"), "garbage");
    await expect(withStartLock(junk, async () => "ok", { waitMs: 500 })).resolves.toBe("ok");
  });

  it("takes over a lock whose owner process is dead", async () => {
    const l = lockDir(); mkdirSync(l); writeFileSync(join(l, "owner"), `999999 ${Date.now()} deadbeef`);
    await expect(withStartLock(l, async () => "ok", { waitMs: 500 })).resolves.toBe("ok");
  });

  it("treats a two-field owner as malformed and takes over", async () => {
    const l = lockDir(); mkdirSync(l); writeFileSync(join(l, "owner"), `${process.pid} ${Date.now()}`);
    await expect(withStartLock(l, async () => "ok", { waitMs: 500 })).resolves.toBe("ok");
  });

  it("does not take over a fresh lock folder that has no owner file", async () => {
    const l = lockDir(); mkdirSync(l); writeFileSync(join(l, "junk"), "x");
    await expect(withStartLock(l, async () => "ok", { waitMs: 300 })).rejects.toBeInstanceOf(StartLockTimeoutError);
    expect(readdirSync(l)).toEqual(["junk"]);       // a lock that may be live is left alone
    expect(readdirSync(dirname(l))).toEqual(["start.lock"]);
  });

  it("takes over a lock folder with no owner file once its mtime is older than staleMs", async () => {
    const l = lockDir(); mkdirSync(l); writeFileSync(join(l, "junk"), "x");
    const old = (Date.now() - 5000) / 1000;
    utimesSync(l, old, old);                          // after writing junk, which bumps the mtime
    await expect(withStartLock(l, async () => "ok", { waitMs: 300, staleMs: 1000 })).resolves.toBe("ok");
    expect(readdirSync(dirname(l))).toEqual([]);
  });

  it("releases only its own lock", async () => {
    const l = lockDir();
    await withStartLock(l, async () => {
      writeFileSync(join(l, "owner"), `${process.pid} ${Date.now()} someone-else`);
    });
    expect(existsSync(l)).toBe(true);
  });

  it("takes over a lock older than staleMs", async () => {
    const l = lockDir(); mkdirSync(l); writeFileSync(join(l, "owner"), `${process.pid} ${Date.now() - 60_000} deadbeef`);
    await expect(withStartLock(l, async () => "ok", { waitMs: 500 })).resolves.toBe("ok");
  });

  it("times out while a live holder keeps the lock", async () => {
    const l = lockDir(); let release!: () => void;
    const held = withStartLock(l, () => new Promise<void>((r) => (release = r)));
    await sleep(50);
    await expect(withStartLock(l, async () => "late", { waitMs: 300 })).rejects.toBeInstanceOf(StartLockTimeoutError);
    release(); await held;
  });

  it("R41: a lock path under a regular file throws StartLockIoError(ENOTDIR)", async () => {
    const base = dirname(lockDir());
    writeFileSync(join(base, "file"), "x");
    const err = await withStartLock(join(base, "file", "sub", "start.lock"), async () => 1).catch((e) => e);
    expect(err).toBeInstanceOf(StartLockIoError);
    expect(((err as StartLockIoError).cause as NodeJS.ErrnoException).code).toBe("ENOTDIR");
  });

  it("R41: an error thrown by fn passes through unwrapped", async () => {
    const boom = new Error("from fn");
    await expect(withStartLock(lockDir(), async () => { throw boom; })).rejects.toBe(boom);
  });
});
