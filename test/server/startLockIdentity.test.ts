import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withStartLock, StartLockTimeoutError } from "../../src/server/lifecycle/startLock";

// The first lstat of `target` swaps in a different ownerless folder right after the stat is taken,
// so the lock judged stale is not the one that gets moved aside.
const swap = vi.hoisted(() => ({ target: "", aside: "", done: false }));
// The first liveness check of `pid` stands for an owner that released and exited after its owner file
// was read: a live process takes the lock, then the check reports the old owner dead.
const dead = vi.hoisted(() => ({ pid: 0, lock: "", aside: "", done: false }));
const renamedTo = vi.hoisted(() => [] as string[]);

vi.mock("../../src/server/lifecycle/processAlive", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/server/lifecycle/processAlive")>();
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  return {
    isAlive: (pid: number) => {
      if (pid !== dead.pid) return real.isAlive(pid);
      if (!dead.done) {
        dead.done = true;
        fs.renameSync(dead.lock, dead.aside);
        fs.mkdirSync(dead.lock);
        fs.writeFileSync(`${dead.lock}/owner`, `${process.pid} ${Date.now()} fresh`);
      }
      return false;
    },
  };
});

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
  const renameSync = ((from: string, to: string) => {
    renamedTo.push(to);
    fs.renameSync(from, to);
  }) as typeof fs.renameSync;
  return { ...fs, lstatSync, renameSync };
});

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  swap.done = false;
  dead.pid = 0; dead.done = false;
  renamedTo.length = 0;
});

describe("startLock stale judgment races (R5)", () => {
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

  it("does not move aside a lock that replaced the dead owner's lock after it was read", async () => {
    const base = mkdtempSync(join(tmpdir(), "cfv-lockid-"));
    made.push(base);
    const l = join(base, "start.lock");
    mkdirSync(l); writeFileSync(join(l, "owner"), `999999 ${Date.now()} gone`);
    Object.assign(dead, { pid: 999999, lock: l, aside: join(base, "aside"), done: false });

    await expect(withStartLock(l, async () => "ok", { waitMs: 300 })).rejects.toBeInstanceOf(StartLockTimeoutError);
    expect(dead.done).toBe(true);
    expect(renamedTo.filter((to) => to.includes(".stale."))).toEqual([]); // the live lock is never moved
    expect(readFileSync(join(l, "owner"), "utf8")).toMatch(/ fresh$/);
  });
});
