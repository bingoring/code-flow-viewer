import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import type { ActivityBatchOutput } from "../../shared/analyzerSchema";
import { parseLocator } from "../../shared/locator";
import type { Flows } from "../analysis/merge";
import { isInsideOrEqual, realPathOrSelf, realPathWithMissingTail } from "../paths";

// R108, R109, R110: path, sequence and shape checks on the merged analyzer output (2-4 W1 step 5).

type Flow = Flows[number];
type Step = Flow["steps"][number];
type Activities = ActivityBatchOutput["activities"];
type Link = Flow["links"][number];
/** A link with the places and the keys of those that said the same after it. */
export type SanitizedLink = Link & { again?: Pick<Link, "evidence" | "linkKey">[] };
export type SanitizedFlow = Omit<Flow, "sessionTaskIndex" | "links"> & { sessionTaskIndex: number | null; links: SanitizedLink[] };

export interface SanitizeContext {
  /** The session's activity seqs. */
  seqs: Set<number>;
  /** The session's instruction ordinals (1-based). */
  instructionIndexes: Set<number>;
  /** repoKey to the repo's code-state copy folder. */
  copyRoots: Map<string, string>;
}

export interface SanitizeResult {
  flows: SanitizedFlow[];
  activities: Activities;
  /** "repoKey\0path" of every path that failed R108 (kept in the flows; the verdict step reports it). */
  pathIssues: Set<string>;
  /** "flowIndex\0stepRef" of entries whose basisActivitySeq was removed (R109). */
  rejectedEntries: Set<string>;
  /** How many lines of triggers were dropped (2-9 R274). The verifier drops more and warns about all of them at once. */
  triggerLinesOut: number;
  warnings: string[];
}

/** R363: the one spelling of a relative path: `src/a.ts` for `./src//a.ts` and `src/./a.ts`. A `..` stays, as R108 rejects it. */
export function stripDot(path: string): string {
  if (!/(?:^|\/)\.?(?:\/|$)/.test(path)) return path;
  return path.split("/").filter((s, i, all) => s !== "." && (s !== "" || i === 0 || i === all.length - 1)).join("/");
}

export function relativeOk(rel: string): boolean {
  if (rel === "" || rel === "." || rel.includes("\0")) return false;
  if (isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return false;
  return !rel.split(/[\\/]/).includes("..");
}

/**
 * Errors of a path that leads nowhere, or that may not be read. realpath gives them for some paths that do open, so they
 * say nothing about opening until opening itself has failed.
 */
const CANNOT_OPEN = new Set(["ENOENT", "ENOTDIR", "EACCES", "ELOOP"]);

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? "";

/**
 * R460: the one name of a file in its copy, as the disk has it. Without it one file has several: a file system can take
 * `SRC/a.ts` for `src/a.ts`, and a link names another file. Null when it is not inside the copy.
 */
export async function pathOnDisk(copyRoot: string, relPath: string): Promise<string | null> {
  const real = await resolveInCopy(copyRoot, relPath);
  return real === null ? null : relative(await realPathOrSelf(copyRoot), real);
}

/** R108: the real absolute path of relPath inside the copy, or null when it is not a safe relative path inside it. */
export async function resolveInCopy(copyRoot: string, relPath: string): Promise<string | null> {
  const rel = stripDot(relPath);
  if (!relativeOk(rel)) return null;
  const real = await realPathWithMissingTail(join(copyRoot, rel));
  const root = await realPathOrSelf(copyRoot);
  if (!isInsideOrEqual(real, root)) return null;
  // realPathWithMissingTail takes every error for "not there yet", so `real` can still go through a link that leads out of
  // the copy, and opening it would follow that link. Only a confirmed path, or one that does not open, may be used.
  let tooLong = false;
  try {
    return (await realpath(real)) === real ? real : null;
  } catch (err) {
    tooLong = codeOf(err) === "ENAMETOOLONG";
    if (!tooLong && !CANNOT_OPEN.has(codeOf(err))) return null;
  }
  // On macOS a link that may not be read itself, an ACL that denies readattr or a resource fork stops realpath but not open.
  try {
    await (await open(real, constants.O_RDONLY | constants.O_NONBLOCK)).close(); // O_NONBLOCK: a FIFO must not wait
    return null;
  } catch (err) {
    // A long path can be a link that the system still follows, so then only a name that is too long for opening too will do.
    return (tooLong ? codeOf(err) === "ENAMETOOLONG" : CANNOT_OPEN.has(codeOf(err))) ? real : null;
  }
}

/** Everything reachable from `starts` along link direction, `starts` included. */
export function reach(starts: Iterable<string>, links: readonly { from: string; to: string }[]): Set<string> {
  const next = new Map<string, string[]>();
  for (const l of links) {
    const list = next.get(l.from);
    if (list === undefined) next.set(l.from, [l.to]);
    else list.push(l.to);
  }
  const seen = new Set(starts);
  // A Set loop also visits what is added on the way.
  for (const ref of seen) for (const to of next.get(ref) ?? []) seen.add(to);
  return seen;
}

/** The file slot of a locator, for the kinds that have one. */
function locatorFile(node: NonNullable<Step["node"]>): string | null {
  const p = parseLocator(node.kind, node.locator);
  return p !== null && "file" in p ? p.file : null;
}

function stripLocatorFile(node: NonNullable<Step["node"]>): string {
  const file = locatorFile(node);
  if (file === null || file === stripDot(file)) return node.locator;
  const text = node.locator.trim();
  const stripped = stripDot(file);
  if (node.kind === "send") {
    const at = text.lastIndexOf(`@${file}#`);
    return at < 0 ? node.locator : `${text.slice(0, at + 1)}${stripped}${text.slice(at + 1 + file.length)}`;
  }
  return text.startsWith(file) ? stripped + text.slice(file.length) : node.locator;
}

export async function sanitizeFlows(flows: Flows, activities: Activities, ctx: SanitizeContext): Promise<SanitizeResult> {
  const pathIssues = new Set<string>();
  const rejectedEntries = new Set<string>();
  const counts = {
    seqs: 0,
    taskIndexes: 0,
    stackFiles: 0,
    dupLinks: 0,
    dupMappings: 0,
    childLinks: 0,
    entriesRemoved: 0,
    entriesAdded: 0,
    triggers: 0,
    unreached: 0,
  };
  let triggerLinesOut = 0;

  const memo = new Map<string, Promise<boolean>>();
  /** Returns the path in its one spelling; records an issue when it fails R108. */
  async function checkPath(repo: string, path: string, record = true): Promise<{ path: string; ok: boolean }> {
    const rel = stripDot(path);
    const key = `${repo}\0${rel}`;
    let pending = memo.get(key);
    if (pending === undefined) {
      const root = ctx.copyRoots.get(repo);
      pending = root === undefined ? Promise.resolve(false) : resolveInCopy(root, rel).then((r) => r !== null);
      memo.set(key, pending);
    }
    const ok = await pending;
    if (!ok && record) pathIssues.add(key);
    return { path: rel, ok };
  }

  const outFlows: SanitizedFlow[] = [];
  for (let fi = 0; fi < flows.length; fi++) {
    const flow = flows[fi]!;

    // R108: node paths and locator file slots.
    const steps: Step[] = [];
    for (const step of flow.steps) {
      if (step.node === undefined) {
        steps.push(step);
        continue;
      }
      const n = step.node;
      const checked = await checkPath(n.repo, n.path);
      const file = locatorFile(n);
      if (file !== null) await checkPath(n.repo, file);
      steps.push({ ...step, node: { ...n, path: checked.path, locator: stripLocatorFile(n) } });
    }

    // R108: link evidence.
    let links: SanitizedLink[] = [];
    for (const l of flow.links) {
      const evidence = [];
      for (const ev of l.evidence) evidence.push({ ...ev, path: (await checkPath(ev.repo, ev.path)).path });
      links.push({ ...l, evidence });
    }

    // R108 + R109: debug paths and seqs.
    let debug = flow.debug;
    if (debug !== undefined) {
      const sym = { ...debug.symptom };
      if (sym.stackFiles !== undefined) {
        const kept = [];
        for (const f of sym.stackFiles) {
          const c = await checkPath(f.repo, f.path, false);
          // A stack file is dropped, not reported as a path issue (R108).
          if (c.ok) kept.push({ ...f, path: c.path });
          else counts.stackFiles++;
        }
        sym.stackFiles = kept;
      }
      if (sym.activitySeq !== undefined && !ctx.seqs.has(sym.activitySeq)) {
        delete sym.activitySeq;
        counts.seqs++;
      }
      const causes = [];
      for (const c of debug.causes) {
        const line = { ...c.line, path: (await checkPath(c.line.repo, c.line.path)).path };
        const activitySeqs = c.activitySeqs.filter((q) => ctx.seqs.has(q));
        counts.seqs += c.activitySeqs.length - activitySeqs.length;
        causes.push({ ...c, line, activitySeqs });
      }
      debug = { ...debug, symptom: sym, causes };
    }

    // R109: entry basis seqs.
    const rejectedObjs = new Set<object>();
    let entries = flow.entries.map((e) => {
      if (e.basisActivitySeq === undefined || ctx.seqs.has(e.basisActivitySeq)) return { ...e };
      const { basisActivitySeq: _removed, ...rest } = e;
      counts.seqs++;
      rejectedObjs.add(rest);
      return rest;
    });
    // R273: a trigger without a name says nothing.
    for (const e of entries) {
      if (e.trigger?.name !== "") continue;
      delete e.trigger;
      counts.triggers++;
    }

    // R110 (1): duplicate links. The one that stays takes the first text of them (R269), and the places of the others in case its own does not hold (R409).
    const seenLinks = new Map<string, SanitizedLink>();
    links = links.filter((l) => {
      const key = `${l.from}\0${l.to}\0${l.kind}`;
      const first = seenLinks.get(key);
      if (first !== undefined) {
        first.why ??= l.why;
        (first.again ??= []).push({ evidence: l.evidence, linkKey: l.linkKey });
        counts.dupLinks++;
        return false;
      }
      seenLinks.set(key, l);
      return true;
    });

    // R110 (3): links into child steps keep only the owner's first register link.
    const groupOwner = new Map<string, string>();
    for (const st of steps) if (st.group) groupOwner.set(st.ref, st.group.ownerRef);
    const ownerOfChild = new Map<string, string>();
    for (const st of steps) {
      if (st.child !== undefined) ownerOfChild.set(st.ref, groupOwner.get(st.child.groupRef) ?? "");
    }
    const keptChildLink = new Set<string>();
    links = links.filter((l) => {
      const owner = ownerOfChild.get(l.to);
      if (owner === undefined) return true;
      if (l.kind === "register" && l.from === owner && !keptChildLink.has(l.to)) {
        keptChildLink.add(l.to);
        return true;
      }
      counts.childLinks++;
      return false;
    });

    // R110 (4): entries.
    const incoming = new Set(links.map((l) => l.to));
    const seenEntry = new Map<string, (typeof entries)[number]>();
    const before = entries.length;
    entries = entries.filter((e) => {
      const first = seenEntry.get(e.step);
      if (first === undefined && !incoming.has(e.step)) {
        seenEntry.set(e.step, e);
        return true;
      }
      // R273: a second entry on a step gives its trigger to the first one; a step that others lead to has none.
      if (first !== undefined && first.trigger === undefined) first.trigger = e.trigger;
      else if (e.trigger !== undefined) counts.triggers++;
      return false;
    });
    counts.entriesRemoved += before - entries.length;
    // R273, R274: what a screen or a cron job starts has its start in the code, and a line has to be in a copy.
    const kindOf = new Map(steps.map((st) => [st.ref, st.node?.kind]));
    for (const e of entries) {
      if (e.trigger === undefined) continue;
      const kind = kindOf.get(e.step);
      if (kind === "cron" || kind === "screen") {
        delete e.trigger;
        counts.triggers++;
        continue;
      }
      const { line, ...trigger } = e.trigger;
      if (line === undefined) continue;
      const checked = await checkPath(line.repo, line.path, false);
      if (!checked.ok) triggerLinesOut++;
      e.trigger = checked.ok ? { ...trigger, line: { ...line, path: checked.path } } : trigger;
    }
    if (entries.length === 0) {
      for (const st of steps) {
        if (st.node !== undefined && st.child === undefined && !incoming.has(st.ref)) {
          entries.push({ step: st.ref, basis: "none" });
          counts.entriesAdded++;
        }
      }
    }
    // R110 (5): steps that no entry reaches stay, but the user is told about them.
    const reached = reach(entries.map((e) => e.step), links);
    counts.unreached += steps.filter((st) => st.node !== undefined && st.child === undefined && !reached.has(st.ref)).length;
    for (const e of entries) if (rejectedObjs.has(e)) rejectedEntries.add(`${fi}\0${e.step}`);

    let sessionTaskIndex: number | null = flow.sessionTaskIndex;
    if (!ctx.instructionIndexes.has(sessionTaskIndex)) {
      sessionTaskIndex = null;
      counts.taskIndexes++;
    }
    outFlows.push({ ...flow, sessionTaskIndex, steps, links, entries, ...(debug ? { debug } : {}) });
  }

  // R110 (2): one mapping per (flow, activity).
  const outActivities = activities.map((a) => {
    const chosen = new Map<number, { flow: number; step: string | null }>();
    for (const m of a.mapping) {
      const cur = chosen.get(m.flow);
      if (cur === undefined) chosen.set(m.flow, { ...m });
      else if (cur.step === null && m.step !== null) chosen.set(m.flow, { ...m });
    }
    counts.dupMappings += a.mapping.length - chosen.size;
    return { ...a, targets: a.targets.map((t) => ({ ...t })), mapping: [...chosen.values()] };
  });

  const warnings: string[] = [];
  const add = (n: number, text: string): void => {
    if (n > 0) warnings.push(text.replace("#", String(n)));
  };
  add(counts.stackFiles, "사본 밖 스택 파일 #개를 목록에서 뺐습니다.");
  add(counts.seqs, "없는 작업 순번 참조 #개를 지웠습니다.");
  add(counts.taskIndexes, "맞지 않는 세션 지시 순번 #개를 비웠습니다.");
  add(counts.dupLinks, "중복된 연결 #개를 지웠습니다.");
  add(counts.dupMappings, "중복된 작업 대응 #개를 지웠습니다.");
  add(counts.childLinks, "하위 단계로 들어오는 연결 #개를 지웠습니다.");
  add(counts.entriesRemoved, "진입 경로 #개를 지웠습니다.");
  add(counts.entriesAdded, "진입 경로 #개를 만들었습니다.");
  add(counts.triggers, "외부 트리거 #개를 뺐습니다.");
  add(counts.unreached, "어느 진입 경로에서도 도달하지 않는 단계가 #개 있습니다.");

  return { flows: outFlows, activities: outActivities, pathIssues, rejectedEntries, triggerLinesOut, warnings };
}
