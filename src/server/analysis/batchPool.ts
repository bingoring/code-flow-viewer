import type { FailureCode } from "../../shared/api";

// R299, R300: the batch calls of a run, a few at a time.

const ATTEMPTS = 2;

export interface CallFailure {
  code: FailureCode;
  detail: string;
}

export type BatchAttempt = { ok: true } | ({ ok: false } & CallFailure);

/** A batch that ran out of time or answered in a wrong shape says nothing about the others; anything else would stop them too. */
const goesOn = (code: FailureCode): boolean => code === "timeout" || code === "schema_mismatch";

function endOf(k: number, last: CallFailure): CallFailure {
  return last.code === "schema_mismatch"
    ? { code: "incomplete_output", detail: `묶음 ${k} 응답이 다시 시도한 뒤에도 맞지 않습니다: ${last.detail}` }
    : { code: last.code, detail: `묶음 ${k} 호출: ${last.detail}` };
}

/**
 * Runs `attempt` for every batch of `todo`, in order, `concurrency` at a time. Returns why the run fails, or null when
 * every batch is done or `signal` aborted (the caller knows). A failure that stops the others wins over one that does not.
 * Every attempt has settled when it returns. `attempt` must not throw.
 */
export async function runBatches(args: {
  todo: number[];
  concurrency: number;
  signal: AbortSignal;
  attempt: (batchIndex: number, signal: AbortSignal) => Promise<BatchAttempt>;
  /** How often a batch is tried at most. */
  attempts?: number;
}): Promise<CallFailure | null> {
  const { todo, concurrency, signal, attempt, attempts = ATTEMPTS } = args;
  // R103: a failure stops the other batches through this controller, never through the user's.
  const pool = new AbortController();
  const stop = (): void => pool.abort();
  if (signal.aborted) stop();
  else signal.addEventListener("abort", stop, { once: true });

  let stopping: CallFailure | null = null;
  const left: CallFailure[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (!pool.signal.aborted && next < todo.length) {
      const k = todo[next++]!;
      let last: CallFailure | null = null;
      for (let i = 0; i < attempts; i++) {
        const r = await attempt(k, pool.signal);
        last = r.ok ? null : r;
        // Stopped by another batch or by the user: its failure is only that.
        if (r.ok || pool.signal.aborted) break;
        if (!goesOn(r.code)) {
          stopping = endOf(k, r);
          stop();
          break;
        }
      }
      if (last !== null && !pool.signal.aborted) left.push(endOf(k, last));
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
  } finally {
    signal.removeEventListener("abort", stop);
  }
  if (stopping !== null) return stopping;
  const first = left[0];
  if (first === undefined) return null;
  return left.length === 1 ? first : { code: first.code, detail: `마치지 못한 묶음 ${left.length}개. ${first.detail}` };
}
