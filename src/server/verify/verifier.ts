import { setImmediate as nextTurn } from "node:timers/promises";
import type { RepoCodeState, SessionRead } from "../../shared/api";
import { nodeKey, normalizeLocator } from "../../shared/locator";
import type { MergedAnalysisOutput } from "../analysis/merge";
import { verifyActivities } from "./activities";
import { verifyCauses } from "./causes";
import { CodeReader } from "./codeReader";
import { verifyEntries } from "./entries";
import { claimedEvidence, verifyLink } from "./links";
import { verifyNode } from "./nodes";
import { sanitizeFlows, stripDot, type SanitizedFlow } from "./sanitize";
import type { VerifiedFlow, VerifiedLink, VerifiedNode, VerifiedRun } from "./types";

// W1 step 5 and W2 (R122, R124): judges the merged analyzer output against the run's code copies.

export interface VerifyRunArgs {
  output: MergedAnalysisOutput;
  /** The session as stored in the run's snapshot (fileEdits merged): CauseLine.fileEditIndex indexes this list. */
  session: SessionRead;
  repos: RepoCodeState[];
  signal: AbortSignal;
}

const position = (n: { path: string; lineStart: number; lineEnd: number }): string => `${n.path}\0${n.lineStart}\0${n.lineEnd}`;

/** Throws when the run was cancelled or the server is stopping; the pipeline then reports `cancelled`. */
function ensureLive(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("verification aborted");
}

export async function verifyRun(args: VerifyRunArgs): Promise<VerifiedRun> {
  const { output, session, repos, signal } = args;
  ensureLive(signal);

  const copyRoots = new Map(repos.map((r) => [r.repoKey, r.copyPath]));
  const sanitized = await sanitizeFlows(output.flows, output.activities, {
    seqs: new Set(session.activities.map((a) => a.seq)),
    instructionIndexes: new Set(session.instructions.map((i) => i.index)),
    copyRoots,
  });
  const { flows, pathIssues, rejectedEntries } = sanitized;
  const warnings = [...sanitized.warnings];
  const reader = new CodeReader(copyRoots);

  // W2 step 1: one verdict per node key, from the first step that has the key (R122).
  const nodes = new Map<string, VerifiedNode>();
  const otherPositions = new Map<string, Set<string>>();
  const firstAt = new Map<string, string>(); // node key to "flows[i].steps[j]" of its first step
  const keyOfStep = new Map<string, string>(); // "flowIndex\0stepRef" to node key
  for (const [fi, flow] of flows.entries()) {
    for (const step of flow.steps) {
      if (step.node === undefined) continue;
      const n = step.node;
      const path = stripDot(n.path);
      const key = nodeKey(n.repo, n.kind, n.locator);
      keyOfStep.set(`${fi}\0${step.ref}`, key);
      const first = nodes.get(key);
      if (first === undefined) firstAt.set(key, `flows[${fi}].steps[${flow.steps.indexOf(step)}]`);
      if (first !== undefined) {
        if (position({ path, lineStart: n.lineStart, lineEnd: n.lineEnd }) !== position(first)) {
          const set = otherPositions.get(key) ?? new Set<string>();
          set.add(position({ path, lineStart: n.lineStart, lineEnd: n.lineEnd }));
          otherPositions.set(key, set);
        }
        continue;
      }
      ensureLive(signal);
      const { verdict, registrationEnd } = await verifyNode({ node: { ...n, path } }, reader, pathIssues);
      nodes.set(key, {
        key,
        repoKey: n.repo,
        kind: n.kind,
        locator: normalizeLocator(n.kind, n.locator),
        name: n.name,
        path,
        lineStart: n.lineStart,
        lineEnd: n.lineEnd,
        inputs: n.inputs,
        outputs: n.outputs,
        verdict,
        registrationEnd,
      });
      // W1 step 5: cached files make the checks run without a pause; let a cancel request in after each verdict.
      await nextTurn();
    }
  }
  for (const [key, set] of otherPositions) {
    warnings.push(`같은 단계가 다른 위치 ${set.size}곳에도 나와 ${firstAt.get(key)}의 위치를 썼습니다.`);
  }

  // W2 step 2: one verdict per (from key, to key, kind), from the first link; every flow link points at that entry.
  const links: VerifiedLink[] = [];
  const linkIndex = new Map<string, number>();
  const flowLinks: VerifiedFlow["links"][] = [];
  for (const [fi, flow] of flows.entries()) {
    const mine: VerifiedFlow["links"] = [];
    for (const l of flow.links) {
      const fromKey = keyOfStep.get(`${fi}\0${l.from}`);
      const toKey = keyOfStep.get(`${fi}\0${l.to}`);
      if (fromKey === undefined || toKey === undefined) throw new Error("link refers to a step without a node");
      const id = `${fromKey}\0${toKey}\0${l.kind}`;
      let idx = linkIndex.get(id);
      if (idx === undefined) {
        ensureLive(signal);
        const to = nodes.get(toKey)!;
        const { verdict, evidence, claimedLine } = await verifyLink(l, nodes.get(fromKey)!, to, reader, pathIssues);
        idx = links.length;
        linkIndex.set(id, idx);
        links.push({ fromKey, toKey, kind: l.kind, evidence, claimedLine, claimed: claimedEvidence(l, to, pathIssues), linkKey: l.linkKey ?? null, verdict });
        await nextTurn();
      }
      mine.push({ fromRef: l.from, toRef: l.to, linkIdx: idx });
    }
    flowLinks.push(mine);
  }

  // Steps 3 and 4 judge against what is stored: a repeated node key or link pair has the first occurrence's position and link key (R122).
  const storedFlows: SanitizedFlow[] = flows.map((flow, fi) => ({
    ...flow,
    steps: flow.steps.map((st) => {
      const key = keyOfStep.get(`${fi}\0${st.ref}`);
      const vn = key === undefined ? undefined : nodes.get(key);
      return st.node === undefined || vn === undefined ? st : { ...st, node: { ...st.node, locator: vn.locator, path: vn.path, lineStart: vn.lineStart, lineEnd: vn.lineEnd } };
    }),
    links: flow.links.map((l, li) => {
      const { linkKey: _own, ...rest } = l;
      const stored = links[flowLinks[fi]![li]!.linkIdx]!.linkKey;
      return stored === null ? rest : { ...rest, linkKey: stored };
    }),
  }));

  // W2 step 3: activities.
  ensureLive(signal);
  const activities = verifyActivities({
    activities: sanitized.activities,
    flows: storedFlows,
    sessionActivities: session.activities,
    repos: repos.map((r) => ({ repoKey: r.repoKey, copyPath: r.copyPath, baseCopyPath: r.baseCopyPath })),
  });

  // W2 steps 4 and 5: entries and cause lines, per flow.
  const outFlows: VerifiedFlow[] = [];
  for (const [fi, flow] of storedFlows.entries()) {
    ensureLive(signal);
    const entries = verifyEntries({ flow, flowIndex: fi, activities, rejectedEntries });
    ensureLive(signal);
    const debug = await verifyCauses({ flow, session, repos, reader, pathIssues });
    outFlows.push({
      index: fi,
      title: flow.title,
      sessionTaskIndex: flow.sessionTaskIndex,
      steps: flow.steps.map((s) => ({
        ref: s.ref,
        nodeKey: keyOfStep.get(`${fi}\0${s.ref}`) ?? null,
        group: s.group === undefined ? null : { name: s.group.name, ownerRef: s.group.ownerRef },
        child: s.child === undefined ? null : { groupRef: s.child.groupRef, order: s.child.order },
        isError: s.isError ?? false,
      })),
      links: flowLinks[fi]!,
      entries,
      debug,
    });
  }

  // W2 step 6: after every verdict, so every file that was read is in.
  return { nodes: [...nodes.values()], links, flows: outFlows, activities, fileStates: reader.fileStates(), warnings };
}
