import { isParam, parseLocator } from "../../shared/locator";
import type { EntryBasis } from "../../shared/analyzerSchema";
import { reach, stripDot, type SanitizedFlow } from "./sanitize";
import type { VerifiedActivity, VerifiedFlow } from "./types";

// R119: which entry path of a flow is the main one, judged by the basis the analyzer named for each entry.

export interface VerifyEntriesArgs {
  /** The sanitized flow; its debug symptom is the one the bases are judged against. */
  flow: SanitizedFlow;
  /** The flow's index in the analyzer output (the key space of mappings and rejectedEntries). */
  flowIndex: number;
  /** Judged activities (verifyActivities output); only `match` mappings to this flow count. */
  activities: VerifiedActivity[];
  /** "flowIndex\0stepRef" of entries whose basis seq was removed (R109). */
  rejectedEntries: Set<string>;
}

type Entry = SanitizedFlow["entries"][number];
type Step = SanitizedFlow["steps"][number];

/** Higher wins: error request path > message > stack > session activity (R119). */
const PRIORITY: Record<Exclude<EntryBasis, "none">, number> = { error_request: 4, message: 3, stack: 2, session_activity: 1 };

function withoutEndSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

/** R119: the path of a request as an analyzer may write it: without a method, scheme and host in front, query string, fragment or a slash at the end. */
function pathOfRequest(request: string): string {
  const target = request.trim().replace(/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i, "").replace(/^https?:\/\/[^/?#]*/i, "");
  return withoutEndSlash(target.split(/[?#]/, 1)[0]!) || "/";
}

/** The path of the request, split on "/" and compared with the endpoint pattern's segments. */
function requestMatches(request: string, pattern: string): boolean {
  const want = pathOfRequest(request).split("/");
  const have = withoutEndSlash(pattern).split("/");
  if (want.length !== have.length) return false;
  return have.every((seg, i) => (isParam(seg) ? want[i]!.length > 0 : seg === want[i]));
}

/** R119: whether the claimed basis of one entry holds for the steps only that entry reaches. */
function basisHolds(entry: Entry, set: Step[], flow: SanitizedFlow, flowIndex: number, activities: VerifiedActivity[]): boolean {
  const symptom = flow.debug?.symptom;
  const nodes = set.flatMap((st) => (st.node === undefined ? [] : [st.node]));
  switch (entry.basis) {
    case "none":
      return false;
    case "error_request": {
      const request = symptom?.requestPath;
      if (request === undefined) return false;
      return nodes.some((n) => {
        if (n.kind !== "endpoint") return false;
        const p = parseLocator("endpoint", n.locator);
        return p !== null && p.kind === "endpoint" && requestMatches(request, p.path);
      });
    }
    case "message": {
      const action = symptom?.messageAction;
      if (action === undefined) return false;
      const refs = new Set(set.map((st) => st.ref));
      // A flow that starts at the worker has no sender: its entry step is the consumer of the action.
      const start = set.find((st) => st.ref === entry.step)?.node;
      const consumed = start?.kind === "queue_action" ? parseLocator("queue_action", start.locator) : null;
      if (consumed?.kind === "queue_action" && consumed.action === action) return true;
      return flow.links.some((l) => l.kind === "boundary" && l.linkKey?.type === "action" && l.linkKey.value === action && refs.has(l.from) && refs.has(l.to));
    }
    case "stack": {
      const files = symptom?.stackFiles ?? [];
      return files.some((f) => nodes.some((n) => n.repo === f.repo && stripDot(n.path) === stripDot(f.path)));
    }
    case "session_activity": {
      if (entry.basisActivitySeq === undefined) return false;
      const refs = new Set(set.map((st) => st.ref));
      return activities.some(
        (a) => a.seq === entry.basisActivitySeq && a.mappings.some((m) => m.flowIndex === flowIndex && m.verdict === "match" && m.stepRef !== null && refs.has(m.stepRef)),
      );
    }
  }
}

/** In the order of the flow's entries. A trigger gets no verdict, so it is not in here (2-9 R276). */
export function verifyEntries(args: VerifyEntriesArgs): Omit<VerifiedFlow["entries"][number], "trigger">[] {
  const { flow, flowIndex, activities, rejectedEntries } = args;
  const stepByRef = new Map(flow.steps.map((st) => [st.ref, st]));
  const reachOf = new Map<string, Set<string>>();
  for (const e of flow.entries) if (!reachOf.has(e.step)) reachOf.set(e.step, reach([e.step], flow.links));

  const judged = flow.entries.map((e) => {
    if (e.basis === "none") return { e, accepted: null as boolean | null };
    if (rejectedEntries.has(`${flowIndex}\0${e.step}`)) return { e, accepted: false };
    // Entries on the same step share one set; only other steps take steps away (R119, §2.3).
    const others = [...reachOf].filter(([step]) => step !== e.step).map(([, r]) => r);
    const unique = [...reachOf.get(e.step)!].filter((ref) => !others.some((r) => r.has(ref)));
    const set = unique.flatMap((ref) => {
      const st = stepByRef.get(ref);
      return st === undefined ? [] : [st];
    });
    return { e, accepted: basisHolds(e, set, flow, flowIndex, activities) };
  });

  // The main path: the single accepted entry of the highest priority; a tie or no accepted entry leaves none.
  let top = 0;
  let topCount = 0;
  let mainIdx = -1;
  judged.forEach((j, i) => {
    if (j.accepted !== true || j.e.basis === "none") return;
    const rank = PRIORITY[j.e.basis];
    if (rank > top) {
      top = rank;
      topCount = 1;
      mainIdx = i;
    } else if (rank === top) topCount++;
  });

  return judged.map((j, i) => ({
    stepRef: j.e.step,
    role: i === mainIdx && topCount === 1 ? ("main" as const) : ("other" as const),
    basis: j.e.basis,
    basisActivitySeq: j.e.basisActivitySeq ?? null,
    basisVerdict: j.accepted === null ? null : j.accepted ? ("accepted" as const) : ("rejected" as const),
  }));
}
