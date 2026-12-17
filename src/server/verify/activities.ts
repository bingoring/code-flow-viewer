import { isAbsolute, relative } from "node:path";
import type { Activity } from "../../shared/api";
import { isInsideOrEqual, stripClaudeWorktree } from "../paths";
import { stripDot, type SanitizedFlow, type SanitizeResult } from "./sanitize";
import type { VerifiedActivity } from "./types";

// R120: whether a session activity really belongs to the step the analyzer mapped it to.

export interface ActivityRepo {
  repoKey: string;
  copyPath: string;
  baseCopyPath?: string | undefined;
}

export interface VerifyActivitiesArgs {
  /** Sanitized analyzer activities. */
  activities: SanitizeResult["activities"];
  flows: SanitizedFlow[];
  /** The session's raw activities; `mentioned` reads their input. */
  sessionActivities: Pick<Activity, "seq" | "input">[];
  repos: ActivityRepo[];
}

type Target = VerifiedActivity["targets"][number];

/** A relative path with no `..` segment: a node path must be one before a target can match it (an absolute target path outside the roots stays absolute and so differs). */
function safeRelative(path: string): boolean {
  return path !== "" && !isAbsolute(path) && !/^[A-Za-z]:/.test(path) && !path.split(/[\\/]/).includes("..");
}

/** R120: "./" removed; an absolute path becomes relative to the longest of the repo's own roots that holds it; the folder of a Claude Code worktree is not part of the path. */
function normalizeTarget(repos: ActivityRepo[], repoKey: string, rawPath: string): string {
  const path = stripDot(rawPath);
  if (!isAbsolute(path)) return stripClaudeWorktree(path);
  let best: string | null = null;
  for (const r of repos) {
    if (r.repoKey !== repoKey) continue;
    for (const root of [r.copyPath, r.baseCopyPath]) {
      if (root !== undefined && isInsideOrEqual(path, root) && (best === null || root.length > best.length)) best = root;
    }
  }
  return best === null ? path : stripClaudeWorktree(relative(best, path));
}

/** The file name (last path segment) as written in the JSON text of the input; JSON escaping is applied to the name. */
function isMentioned(path: string, inputJson: string | undefined): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (inputJson === undefined || name === "" || name === "." || name === "..") return false;
  return inputJson.includes(JSON.stringify(name).slice(1, -1));
}

/** Both ends present and ordered on both sides, and the ranges share a line. */
function overlaps(a: { lineStart: number; lineEnd: number }, b: { lineStart: number; lineEnd: number }): boolean {
  return a.lineStart <= a.lineEnd && b.lineStart <= b.lineEnd && a.lineStart <= b.lineEnd && b.lineStart <= a.lineEnd;
}

export function verifyActivities(args: VerifyActivitiesArgs): VerifiedActivity[] {
  const { activities, flows, sessionActivities, repos } = args;
  const inputJson = new Map<number, string | undefined>();
  for (const a of sessionActivities) if (!inputJson.has(a.seq)) inputJson.set(a.seq, JSON.stringify(a.input));

  return activities.map((a) => {
    const json = inputJson.get(a.seq);
    const targets = a.targets.map((t) => {
      const path = normalizeTarget(repos, t.repo, t.path);
      const out: Target = { repoKey: t.repo, path, mentioned: isMentioned(path, json) };
      if (t.lineStart !== undefined) out.lineStart = t.lineStart;
      if (t.lineEnd !== undefined) out.lineEnd = t.lineEnd;
      return out;
    });

    const mappings = a.mapping.map((m): VerifiedActivity["mappings"][number] => {
      if (m.step === null) return { flowIndex: m.flow, stepRef: null, verdict: null };
      const node = flows[m.flow]?.steps.find((st) => st.ref === m.step)?.node;
      // A group step has no node, and a step that does not exist cannot be confirmed: both stay a guess.
      if (node === undefined) return { flowIndex: m.flow, stepRef: m.step, verdict: "guess" };
      const nodePath = stripDot(node.path);
      const hit = safeRelative(nodePath) && targets.some((t) => {
        if (!t.mentioned || t.repoKey !== node.repo || t.path !== nodePath) return false;
        return t.lineStart === undefined || t.lineEnd === undefined || overlaps({ lineStart: t.lineStart, lineEnd: t.lineEnd }, node);
      });
      return { flowIndex: m.flow, stepRef: m.step, verdict: hit ? "match" : "guess" };
    });

    return { seq: a.seq, kind: a.kind, summary: a.summary, targets, mappings };
  });
}
