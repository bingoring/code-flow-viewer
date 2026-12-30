import type { ExplainSkip } from "../../shared/api";
import { readNow } from "../flow/snippet";
import { mapLimited } from "../mapLimited";
import type { CodeStep, SkippedStep } from "../store/explainStore";

// R452, R454: which steps can be explained on the code as it is now, and which go into one call.

/** What the steps of a repo are compared with: a folder, "same" for a commit that is there, or why there is nothing to read. */
export type StepSource = { root: string } | "same" | Exclude<ExplainSkip, "file_changed">;

const HASH_CONCURRENCY = 8;

/** R452: a step is left out when its file is not as the run read it. Each file is read once. */
export async function splitByFile<S extends CodeStep>(steps: S[], sourceOf: ReadonlyMap<string, StepSource>): Promise<{ ready: S[]; skipped: SkippedStep[] }> {
  const byFile = Map.groupBy(steps, (s) => JSON.stringify([s.repoKey, s.path, s.blobSha1]));
  const reasons = new Map<S, ExplainSkip | null>();
  await mapLimited([...byFile.values()], HASH_CONCURRENCY, async (ofFile) => {
    const { repoKey, path, blobSha1 } = ofFile[0]!;
    const source = sourceOf.get(repoKey) ?? "repo_missing";
    let reason: ExplainSkip | null = null;
    if (typeof source === "object") {
      const now = await readNow(source.root, path);
      if (typeof now === "string" || now.sha1 !== blobSha1) reason = "file_changed";
    } else if (source !== "same") reason = source;
    for (const s of ofFile) reasons.set(s, reason);
  });
  return {
    ready: steps.filter((s) => reasons.get(s) === null),
    skipped: steps.flatMap(({ nodeId }, i) => {
      const reason = reasons.get(steps[i]!);
      return reason ? [{ nodeId, reason }] : [];
    }),
  };
}

export const BATCH = { maxSteps: 6, maxLines: 500 };

/** R454: the steps of one call after another, in their order. A step that is longer than a call may be is one alone. */
export function batchesOf<S extends CodeStep>(steps: S[], { maxSteps, maxLines } = BATCH): S[][] {
  const batches: S[][] = [];
  let lines = 0;
  for (const step of steps) {
    const own = step.lineEnd - step.lineStart + 1;
    const last = batches.at(-1);
    if (last && last.length < maxSteps && lines + own <= maxLines) {
      last.push(step);
      lines += own;
    } else {
      batches.push([step]);
      lines = own;
    }
  }
  return batches;
}
