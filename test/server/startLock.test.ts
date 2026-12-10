import { describe, it, expect } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withStartLock, StartLockTimeoutError } from "../../src/server/lifecycle/startLock";

const lockDir = () => join(mkdtempSync(join(tmpdir(), "cfv-lock-")), "start.lock");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

  it("takes over a lock folder with junk but no owner file", async () => {
    const l = lockDir(); mkdirSync(l); writeFileSync(join(l, "junk"), "x");
    await expect(withStartLock(l, async () => "ok", { waitMs: 500 })).resolves.toBe("ok");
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
});
