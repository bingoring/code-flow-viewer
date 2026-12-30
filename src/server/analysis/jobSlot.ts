import type { JobKind } from "../../shared/api";

// R99, R466: one job at a time in the whole server, whether it is an analysis or the explaining of its steps.

export interface ActiveJob {
  kind: JobKind;
  runId: string;
  /** R201, R227. */
  workspaceId: number;
  sessionId: string;
  /** The user's stop and the stop of the server (R103). */
  controller: AbortController;
  /** Resolves after cleanup and the row of the end are written; never rejects. */
  promise: Promise<void>;
}

/** A start that the slot refuses. While another start is prepared there is no job to name. */
export type SlotRefusal =
  | { ok: false; error: "server_stopping" }
  | { ok: false; error: "analysis_running"; activeRunId: string | null; activeKind: JobKind | null };

export class JobSlot {
  private job: ActiveJob | null = null;
  private starting = false;
  /** R201: the workspace of the start that holds the lock. */
  private startingWorkspaceId: number | null = null;
  private startWork: Promise<unknown> | null = null;
  private isStopped = false;

  /** R103: the job in progress, its cleanup included. */
  get active(): ActiveJob | null {
    return this.job;
  }

  /** R384: true also while a start is prepared: it would be lost as well. */
  get busy(): boolean {
    return this.starting || this.job !== null;
  }

  get stopped(): boolean {
    return this.isStopped;
  }

  /** R227: the job in progress for the screens. */
  activeRun(): { runId: string; workspaceId: number; sessionId: string; kind: JobKind } | null {
    if (this.job === null) return null;
    const { runId, workspaceId, sessionId, kind } = this.job;
    return { runId, workspaceId, sessionId, kind };
  }

  /** R201: a start for this workspace holds the lock, or its job is in progress. */
  busyWith(workspaceId: number): boolean {
    return (this.starting && this.startingWorkspaceId === workspaceId) || this.job?.workspaceId === workspaceId;
  }

  /** R99, R201: one start at a time, and none while a job is in progress. The lock is taken before the first await. */
  locked<T>(workspaceId: number | null, fn: () => Promise<T>): Promise<T | SlotRefusal> {
    if (this.isStopped) return Promise.resolve({ ok: false, error: "server_stopping" });
    if (this.busy) return Promise.resolve({ ok: false, error: "analysis_running", activeRunId: this.job?.runId ?? null, activeKind: this.job?.kind ?? null });
    this.starting = true;
    this.startingWorkspaceId = workspaceId;
    const work = fn().finally(() => {
      this.starting = false;
      this.startingWorkspaceId = null;
      this.startWork = null;
    });
    this.startWork = work;
    return work;
  }

  /** Takes the free slot; false when there is a job or the server stops. A start calls it inside its lock. */
  take(job: ActiveJob): boolean {
    if (this.isStopped || this.job !== null) return false;
    this.job = job;
    return true;
  }

  release(job: ActiveJob): void {
    if (this.job === job) this.job = null;
  }

  /** Ends the job of this kind of a run, and waits until its end is written. False when there is none. */
  async stop(kind: JobKind, runId: string): Promise<boolean> {
    const job = this.job;
    if (job === null || job.kind !== kind || job.runId !== runId) return false;
    job.controller.abort();
    await job.promise;
    return true;
  }

  /** R103: the server stops. Refuses every later start, ends the job in progress and waits for its cleanup. */
  async shutdown(): Promise<void> {
    this.isStopped = true;
    await this.startWork?.catch(() => undefined);
    while (this.job !== null) await this.stop(this.job.kind, this.job.runId);
  }
}
