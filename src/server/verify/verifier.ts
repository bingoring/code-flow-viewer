import { setImmediate as nextTurn } from "node:timers/promises";
import type { LineText, RepoCodeState, SessionRead, Trigger } from "../../shared/api";
import { nodeKey, normalizeLocator } from "../../shared/locator";
import type { Verdict } from "../../shared/verdicts";
import type { MergedAnalysisOutput } from "../analysis/merge";
import { verifyActivities } from "./activities";
import { verifyCauses } from "./causes";
import { CodeReader } from "./codeReader";
import { verifyEntries } from "./entries";
import { changedFiles, type FileText } from "./fileTexts";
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
  /** R327: what the files the flows name held when the flows were found. */
  texts: FileText[];
  signal: AbortSignal;
}

const position = (n: { path: string; lineStart: number; lineEnd: number }): string => `${n.path}\0${n.lineStart}\0${n.lineEnd}`;

/** R366: what is said of a step or a link when the code that reads its file fails. An error of the system still ends the run. */
const UNREAD: Verdict = { confirmed: false, reason: "file_unreadable" };
async function orUnread<T>(judge: () => Promise<T>, unread: () => T): Promise<T> {
  try {
    return await judge();
  } catch (err) {
    if (!(err instanceof TypeError || err instanceof RangeError || err instanceof SyntaxError) || "code" in err) throw err;
    return unread();
  }
}

/** Throws when the run was cancelled or the server is stopping; the pipeline then reports `cancelled`. */
function ensureLive(signal: AbortSignal): void {
  if (signal.aborted) throw new Error("verification aborted");
}

type ClaimedTrigger = SanitizedFlow["entries"][number]["trigger"];

export async function verifyRun(args: VerifyRunArgs): Promise<VerifiedRun> {
  const { output, session, repos, texts, signal } = args;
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
  const changed = changedFiles(texts, reader);
  /**
   * R327: the flows were found in other code, so what they say about a changed file is no longer sure, also where a name
   * or a line number still fits: the lines around it decide what it means (an import, a class, the function it is in).
   */
  const stillSure = async (verdict: Verdict, repoKey: string, path: string): Promise<Verdict> =>
    verdict.confirmed && (await changed(repoKey, path)) ? { confirmed: false, reason: "file_changed" } : verdict;

  // W2 step 1: one verdict per node key, from the first step that has the key (R122).
  const nodes = new Map<string, VerifiedNode>();
  const otherPositions = new Map<string, Set<string>>();
  const firstAt = new Map<string, string>(); // node key to "flows[i].steps[j]" of its first step
  const keyOfStep = new Map<string, string>(); // "flowIndex\0stepRef" to node key
  let notesOut = 0;
  let unread = 0;
  let notesMoved = 0;
  /** R270: the notes on lines of the place that is stored for the node, which is the first one. R327: none in a changed file. */
  const notesAt = async (place: { path: string; lineStart: number; lineEnd: number }, repo: string, path: string, notes: LineText[] = []): Promise<LineText[]> => {
    if (await changed(repo, path)) {
      notesMoved += notes.length;
      return [];
    }
    const inside = notes.filter((t) => path === place.path && t.line >= place.lineStart && t.line <= place.lineEnd);
    notesOut += notes.length - inside.length;
    return inside;
  };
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
        // R269: the first text there is, wherever the step comes again.
        first.role ??= n.role ?? null;
        const notes = await notesAt(first, n.repo, path, n.notes);
        if (first.notes.length === 0) first.notes = notes;
        continue;
      }
      ensureLive(signal);
      const { verdict, registrationEnd } = await orUnread(
        () => verifyNode({ node: { ...n, path } }, reader, pathIssues),
        () => (unread++, { verdict: UNREAD, registrationEnd: null }),
      );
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
        role: n.role ?? null,
        notes: await notesAt({ path, lineStart: n.lineStart, lineEnd: n.lineEnd }, n.repo, path, n.notes),
        verdict: await stillSure(verdict, n.repo, path),
        registrationEnd,
      });
      // W1 step 5: cached files make the checks run without a pause; let a cancel request in after each verdict.
      await nextTurn();
    }
  }
  for (const [key, set] of otherPositions) {
    warnings.push(`같은 단계가 다른 위치 ${set.size}곳에도 나와 ${firstAt.get(key)}의 위치를 썼습니다.`);
  }
  if (notesOut > 0) warnings.push(`단계의 줄 범위 밖에 있는 줄 설명 ${notesOut}개를 뺐습니다.`);
  if (notesMoved > 0) warnings.push(`분석을 시작한 뒤 바뀐 파일의 줄 설명 ${notesMoved}개를 뺐습니다.`);

  // W2 step 2: one verdict per (from key, to key, kind), from the first link; every flow link points at that entry. R367,
  // R409: when that one does not hold, from the first later one that does, in the same flow or in another one.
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
      for (const claim of [l, ...(l.again ?? []).map((a) => ({ ...l, ...a }))]) {
        const known = idx === undefined ? undefined : links[idx]!;
        if (known !== undefined && (known.verdict.confirmed || claim.evidence.length === 0)) continue;
        ensureLive(signal);
        const to = nodes.get(toKey)!;
        const { verdict: found, evidence, claimedLine } = await orUnread(
          () => verifyLink(claim, nodes.get(fromKey)!, to, reader, pathIssues),
          () => (unread++, { verdict: UNREAD, evidence: null, claimedLine: claim.evidence[0]?.line ?? null }),
        );
        // The from step's own file was judged with that step. The evidence can be in another one (R294, 2-7), and most kinds do not look at the to step.
        const there = await stillSure(found, to.repoKey, to.path);
        const verdict = evidence === null ? there : await stillSure(there, evidence.repoKey, evidence.path);
        const judged: VerifiedLink = { fromKey, toKey, kind: l.kind, evidence, claimedLine, claimed: claimedEvidence(claim, to, pathIssues), linkKey: claim.linkKey ?? null, why: known?.why ?? l.why ?? null, verdict };
        if (idx === undefined) {
          idx = links.length;
          linkIndex.set(id, idx);
          links.push(judged);
        } else if (verdict.confirmed) links[idx] = judged;
        await nextTurn();
      }
      links[idx!]!.why ??= l.why ?? null; // R269
      mine.push({ fromRef: l.from, toRef: l.to, linkIdx: idx! });
    }
    flowLinks.push(mine);
  }

  if (unread > 0) warnings.push(`코드를 읽다가 오류가 나서 확인하지 못한 단계와 연결이 ${unread}개 있습니다.`);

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

  /** R274, R275: reading the file of its line also stores the state of that file. R327: no line in a changed file. */
  let { triggerLinesOut } = sanitized;
  const triggerOf = async (claimed: ClaimedTrigger): Promise<Trigger | null> => {
    if (claimed === undefined) return null;
    const { kind, name, line } = claimed;
    if (line === undefined) return { kind, name, line: null };
    const file = await reader.read(line.repo, line.path);
    const inFile = file.ok && line.line <= file.lines.length && !(await changed(line.repo, line.path));
    if (!inFile) triggerLinesOut++;
    return { kind, name, line: inFile ? { repoKey: line.repo, path: line.path, line: line.line } : null };
  };

  // W2 steps 4 and 5: entries and cause lines, per flow.
  const outFlows: VerifiedFlow[] = [];
  for (const [fi, flow] of storedFlows.entries()) {
    ensureLive(signal);
    const entries: VerifiedFlow["entries"] = [];
    for (const [i, entry] of verifyEntries({ flow, flowIndex: fi, activities, rejectedEntries }).entries()) {
      entries.push({ ...entry, trigger: await triggerOf(flow.entries[i]!.trigger) });
    }
    ensureLive(signal);
    const debug = await verifyCauses({ flow, session, repos, reader, pathIssues, changed });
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

  if (triggerLinesOut > 0) warnings.push(`외부 트리거의 코드 줄 ${triggerLinesOut}개를 뺐습니다.`);

  // W2 step 6: after every verdict, so every file that was read is in.
  return { nodes: [...nodes.values()], links, flows: outFlows, activities, fileStates: reader.fileStates(), warnings };
}
