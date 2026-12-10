import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withStartLock, StartLockTimeoutError } from "../../src/server/lifecycle/startLock";

// The first lstat of `target` swaps in a different ownerless folder right after the stat is taken,
// so the lock judged stale is not the one that gets moved aside.
const swap = vi.hoisted(() => ({ target: "", aside: "", done: false }));

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const lstatSync = ((p: string, o?: { bigint?: boolean }) => {
    const st = fs.lstatSync(p, o);
    if (!swap.done && p === swap.target) {
      swap.done = true;
      fs.renameSync(p, swap.aside);
      fs.mkdirSync(p);
      fs.writeFileSync(`${p}/marker`, "new");
    }
    return st;
  }) as typeof fs.lstatSync;
  return { ...fs, lstatSync };
});

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  swap.done = false;
});

describe("startLock stale identity (R5)", () => {
  it("puts back an ownerless lock folder that is not the one it judged stale", async () => {
    const base = mkdtempSync(join(tmpdir(), "cfv-lockid-"));
    made.push(base);
    const l = join(base, "start.lock");
    mkdirSync(l); writeFileSync(join(l, "junk"), "x");
    const old = (Date.now() - 5000) / 1000;
    utimesSync(l, old, old);
    swap.target = l; swap.aside = join(base, "aside");

    await expect(withStartLock(l, async () => "ok", { waitMs: 300, staleMs: 1000 })).rejects.toBeInstanceOf(StartLockTimeoutError);
    expect(swap.done).toBe(true);
    expect(readdirSync(l)).toEqual(["marker"]);     // the newer folder is put back, not removed
    expect(readdirSync(base).sort()).toEqual(["aside", "start.lock"]);
  });
});
