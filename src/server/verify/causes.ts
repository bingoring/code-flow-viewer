import type { FileEdit, Hunk, SessionRead } from "../../shared/api";
import type { ReasonCode, Verdict } from "../../shared/verdicts";
import { mapFileEditToRepo, type RunInputRepo } from "../analysis/inputs";
import type { CodeReader } from "./codeReader";
import { linePlace, type Place } from "./places";
import { stripDot, type SanitizedFlow } from "./sanitize";
import type { CauseLine, VerifiedFlow } from "./types";

// R121: whether the line a cause points at exists, in the code copy (state shape) or in a session edit (before shape).

export interface VerifyCausesArgs {
  flow: SanitizedFlow;
  /** Only the file edits are read. */
  session: Pick<SessionRead, "fileEdits">;
  repos: Pick<RunInputRepo, "repoKey" | "copyPath" | "baseCopyPath">[];
  reader: CodeReader;
  /** "repoKey\0path" of paths that failed R108 (sanitize output). */
  pathIssues: Set<string>;
  /** R327: whether the lines hold something else than when the flows were found. */
  changed: (place: Place) => Promise<boolean>;
}

const fail = (reason: ReasonCode): Verdict => ({ confirmed: false, reason });

/** Whether `line` is an old-side line of the hunk: ' ' and '-' lines count from oldStart, '+' lines do not. */
function hunkHasOldLine(h: Hunk, line: number): boolean {
  let old = h.oldStart;
  for (const text of h.lines) {
    if (text.startsWith("+")) continue;
    if (!text.startsWith(" ") && !text.startsWith("-")) continue;
    if (old === line) return true;
    old++;
  }
  return false;
}

export async function verifyCauses(args: VerifyCausesArgs): Promise<VerifiedFlow["debug"]> {
  const { flow, session, repos, reader, pathIssues, changed } = args;
  const debug = flow.debug;
  if (debug === undefined) return null;

  // Where each file edit lives as (repo key, repo-relative path), in session order.
  const editSites = session.fileEdits.map((e: FileEdit) => mapFileEditToRepo(e.path, repos));

  const causes: NonNullable<VerifiedFlow["debug"]>["causes"] = [];
  for (const c of debug.causes) {
    const path = stripDot(c.line.path);
    const base = { stepRef: c.step, name: c.name, activitySeqs: c.activitySeqs };
    const issue = pathIssues.has(`${c.line.repo}\0${path}`);

    if ("line" in c.line) {
      const line: CauseLine = { kind: "state", repoKey: c.line.repo, path, line: c.line.line };
      if (issue) {
        causes.push({ ...base, line, verdict: fail("path_outside_copy") });
        continue;
      }
      const read = await reader.read(c.line.repo, path);
      const verdict: Verdict = !read.ok
        ? fail(read.reason)
        : c.line.line < 1 || c.line.line > read.lines.length
          ? fail("line_out_of_range")
          : (await changed(linePlace(c.line)))
            ? fail("file_changed") // R327: only the number is checked, and it may be another line now
            : { confirmed: true };
      causes.push({ ...base, line, verdict });
      continue;
    }

    const beforeLine = c.line.beforeLine;
    const unresolved: CauseLine = { kind: "unresolved", repoKey: c.line.repo, path, beforeLine };
    if (issue) {
      causes.push({ ...base, line: unresolved, verdict: fail("path_outside_copy") });
      continue;
    }
    // Several edits can share one (repo, path) (the copy and its base copy); the first that holds the line wins.
    const index = session.fileEdits.findIndex((e, i) => {
      const site = editSites[i];
      return site?.repoKey === c.line.repo && site.repoPath === path && (e.hunks ?? []).some((h) => hunkHasOldLine(h, beforeLine));
    });
    if (index < 0) causes.push({ ...base, line: unresolved, verdict: fail("edit_not_found") });
    else causes.push({ ...base, line: { kind: "edit", fileEditIndex: index, beforeLine }, verdict: { confirmed: true } });
  }
  return { symptom: debug.symptom, errorStepRef: debug.errorStep, causes };
}
