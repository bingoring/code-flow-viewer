import { describe, it, expect } from "vitest";
import { runBatches, type BatchAttempt } from "../../../src/server/analysis/batchPool";
import type { FailureCode } from "../../../src/shared/api";

const ok: BatchAttempt = { ok: true };
const no = (code: FailureCode): BatchAttempt => ({ ok: false, code, detail: `${code}!` });
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));

/** Runs the batches with the answers of `script` (by batch, then by attempt; "ok" when there is none left). */
async function pool(todo: number[], concurrency: number, script: Record<number, BatchAttempt[]>, signal = new AbortController().signal) {
  const calls: number[] = [];
  let running = 0;
  let peak = 0;
  const failure = await runBatches({
    todo,
    concurrency,
    signal,
    attempt: async (k) => {
      calls.push(k);
      peak = Math.max(peak, ++running);
      await tick();
      running--;
      return script[k]?.shift() ?? ok;
    },
  });
  return { calls, failure, peak };
}

describe("runBatches (R299, R300)", () => {
  it("runs every batch of the list in order, no more at a time than allowed", async () => {
    expect(await pool([1, 3, 4, 6], 2, {})).toEqual({ calls: [1, 3, 4, 6], failure: null, peak: 2 });
    expect(await pool([], 2, {})).toEqual({ calls: [], failure: null, peak: 0 });
  });

  it("calls a batch that ran out of time or answered in a wrong shape once more", async () => {
    expect(await pool([0, 1], 1, { 0: [no("timeout")], 1: [no("schema_mismatch")] })).toMatchObject({ calls: [0, 0, 1, 1], failure: null });
  });

  it("goes on after a batch that failed twice, and tells of the first with how many there are", async () => {
    const one = await pool([0, 1, 2], 1, { 0: [no("schema_mismatch"), no("schema_mismatch")] });
    expect(one.calls).toEqual([0, 0, 1, 2]);
    expect(one.failure).toEqual({ code: "incomplete_output", detail: "묶음 0 응답이 다시 시도한 뒤에도 맞지 않습니다: schema_mismatch!" });
    const two = await pool([0, 1, 2], 1, { 0: [no("schema_mismatch"), no("timeout")], 2: [no("timeout"), no("schema_mismatch")] });
    expect(two.calls).toEqual([0, 0, 1, 2, 2]);
    expect(two.failure).toEqual({ code: "timeout", detail: "마치지 못한 묶음 2개. 묶음 0 호출: timeout!" });
  });

  it("stops at a failure that would meet the others too, also in a second attempt, and names it before the others", async () => {
    for (const code of ["usage_limit", "auth_failed", "process_exit", "start_check_failed"] as const) {
      expect(await pool([0, 1, 2], 1, { 1: [no(code)] })).toMatchObject({ calls: [0, 1], failure: { code, detail: `묶음 1 호출: ${code}!` } });
    }
    const after = await pool([0, 1, 2], 1, { 0: [no("timeout"), no("timeout")], 1: [no("timeout"), no("usage_limit")] });
    expect(after).toMatchObject({ calls: [0, 0, 1, 1], failure: { code: "usage_limit" } });
  });

  it("aborts the attempts in progress when it stops, waits for them, and does not count them as failures", async () => {
    let ended = false;
    const failure = await runBatches({
      todo: [0, 1, 2],
      concurrency: 2,
      signal: new AbortController().signal,
      attempt: (k, signal) =>
        k === 0
          ? tick().then(() => no("usage_limit"))
          : new Promise((resolve) => {
              signal.addEventListener("abort", () => {
                setTimeout(() => {
                  ended = true;
                  resolve(no("cancelled"));
                }, 20);
              });
            }),
    });
    expect(failure).toMatchObject({ code: "usage_limit" });
    expect(ended).toBe(true);
  });

  it("starts nothing more once the caller aborts, and reports no failure", async () => {
    const ac = new AbortController();
    const calls: number[] = [];
    const failure = await runBatches({
      todo: [0, 1],
      concurrency: 1,
      signal: ac.signal,
      attempt: async (k) => {
        calls.push(k);
        ac.abort();
        return no("cancelled");
      },
    });
    expect([calls, failure]).toEqual([[0], null]);
    expect(await pool([0, 1], 1, {}, ac.signal)).toMatchObject({ calls: [], failure: null });
  });
});
