import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../helpers/testHome";
import { killAll } from "../helpers/proc";

const worker = join(__dirname, "../fixtures/startLockWorker.mjs");
// More workers than cores, so lock handoffs interleave with preemption (5 workers did not expose R5 bugs).
const WORKERS = Math.min(24, Math.max(8, 2 * availableParallelism()));
const pids: number[] = [];
let t: TestHome | undefined;

afterEach(async () => {
  await killAll({ pids });
  pids.length = 0;
  t?.cleanup();
});

describe("startLock across processes (R5)", () => {
  it("never lets two processes hold the lock and never errors", async () => {
    t = makeTestHome();
    const lock = join(t.home, "start.lock");
    const holder = join(t.home, "holder");
    const runs = Array.from({ length: WORKERS }, () =>
      new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
        const c = spawn(process.execPath, [worker, lock, holder, "2000"], { env: t!.env, stdio: ["ignore", "pipe", "pipe"] });
        if (c.pid) pids.push(c.pid);
        let out = ""; let err = "";
        c.stdout.on("data", (d) => (out += d));
        c.stderr.on("data", (d) => (err += d));
        c.on("error", reject);
        c.on("close", (code) => resolve({ code, out, err }));
      }),
    );
    const results = await Promise.all(runs);
    for (const r of results) {
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      expect(Number(r.out.trim())).toBeGreaterThan(0);
    }
    expect(readdirSync(t.home).filter((n) => n.startsWith("start.lock") || n === "holder")).toEqual([]);
  }, 15000);
});
