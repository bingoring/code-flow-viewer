import { describe, it, expect } from "vitest";
import { JobSlot, type ActiveJob } from "../../../src/server/analysis/jobSlot";
import type { JobKind } from "../../../src/shared/api";

/** A job that ends one turn after it is aborted, as one that cleans up does. */
function job(slot: JobSlot, kind: JobKind, runId = "run", after?: () => void): ActiveJob {
  const controller = new AbortController();
  const promise = new Promise<void>((resolve) =>
    controller.signal.addEventListener("abort", () =>
      setImmediate(() => {
        slot.release(own);
        after?.();
        resolve();
      }),
    ),
  );
  const own: ActiveJob = { kind, runId, workspaceId: 1, sessionId: "s", controller, promise };
  return own;
}

describe("one job at a time (R99, R466)", () => {
  it("R466: a job of either kind refuses every start, and says which it is", async () => {
    const slot = new JobSlot();
    const explaining = job(slot, "explain");
    expect(slot.take(explaining)).toBe(true);
    expect(await slot.locked(1, async () => "started")).toEqual({ ok: false, error: "analysis_running", activeRunId: "run", activeKind: "explain" });
    expect(slot.take(job(slot, "analysis", "other"))).toBe(false);
    expect(slot.activeRun()).toEqual({ runId: "run", workspaceId: 1, sessionId: "s", kind: "explain" });
    expect([slot.busy, slot.busyWith(1), slot.busyWith(2)]).toEqual([true, true, false]);
  });

  it("R99: a start holds the slot before its first await, and gives it back when it fails", async () => {
    const slot = new JobSlot();
    let go!: () => void;
    const first = slot.locked(1, () => new Promise<string>((_, no) => (go = () => no(new Error("no")))));
    expect(await slot.locked(2, async () => "second")).toEqual({ ok: false, error: "analysis_running", activeRunId: null, activeKind: null });
    expect([slot.busyWith(1), slot.busyWith(2)]).toEqual([true, false]);
    go();
    await expect(first).rejects.toThrow("no");
    expect(slot.busy).toBe(false);
  });

  it("R465: from an analysis to its explaining no other start comes between", async () => {
    const slot = new JobSlot();
    const analysis = job(slot, "analysis");
    slot.take(analysis);
    const asked = [slot.locked(1, async () => "early")];
    slot.release(analysis);
    expect(slot.take(job(slot, "explain"))).toBe(true);
    asked.push(slot.locked(1, async () => "late"));
    expect(await Promise.all(asked)).toEqual(["analysis", "explain"].map((activeKind) => ({ ok: false, error: "analysis_running", activeRunId: "run", activeKind })));
  });

  it("R477: a stop ends the job of its own kind and run only", async () => {
    const slot = new JobSlot();
    const explaining = job(slot, "explain");
    slot.take(explaining);
    expect(await slot.stop("analysis", "run")).toBe(false);
    expect(await slot.stop("explain", "other")).toBe(false);
    expect(explaining.controller.signal.aborted).toBe(false);
    expect(await slot.stop("explain", "run")).toBe(true);
    expect(slot.active).toBeNull();
  });

  it("R471: once the server stops nothing takes the slot, also not the explaining of an analysis that ends then", async () => {
    const slot = new JobSlot();
    let took: boolean | null = null;
    slot.take(job(slot, "analysis", "run", () => (took = slot.take(job(slot, "explain")))));
    await slot.shutdown();
    expect([took, slot.busy, slot.stopped]).toEqual([false, false, true]);
    expect(await slot.locked(1, async () => "started")).toEqual({ ok: false, error: "server_stopping" });
  });

  it("R103: the stop waits for a start that is being prepared, and ends the job that it began", async () => {
    const slot = new JobSlot();
    const started = job(slot, "analysis");
    // The runner looks at `stopped` before it takes the slot; one that had taken it just before is ended.
    const start = slot.locked(1, async () => slot.take(started));
    const stopped = slot.shutdown();
    await stopped;
    expect(await start).toBe(true);
    expect([started.controller.signal.aborted, slot.busy]).toEqual([true, false]);
  });
});
