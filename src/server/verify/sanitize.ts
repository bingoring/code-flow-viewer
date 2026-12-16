import { isAbsolute, join } from "node:path";
import type { ActivityBatchOutput } from "../../shared/analyzerSchema";
import { parseLocator } from "../../shared/locator";
import type { Flows } from "../analysis/merge";
import { isInsideOrEqual, realPathOrSelf, realPathWithMissingTail } from "../paths";

// R108, R109, R110: path, sequence and shape checks on the merged analyzer output (2-4 W1 step 5).

type Flow = Flows[number];
type Step = Flow["steps"][number];
type Activities = ActivityBatchOutput["activities"];
export type SanitizedFlow = Omit<Flow, "sessionTaskIndex"> & { sessionTaskIndex: number | null };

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
  warnings: string[];
}

/** A path with its leading "./" segments removed. */
export function stripDot(path: string): string {
  let p = path;
  while (p.startsWith("./")) p = p.slice(2);
  return p;
}

function relativeOk(rel: string): boolean {
  if (rel === "" || rel === ".") return false;
  if (isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) return false;
  return !rel.split(/[\\/]/).includes("..");
}

/** R108: the real absolute path of relPath inside the copy, or null when it is not a safe relative path inside it. */
export async function resolveInCopy(copyRoot: string, relPath: string): Promise<string | null> {
  const rel = stripDot(relPath);
  if (!relativeOk(rel)) return null;
  const real = await realPathWithMissingTail(join(copyRoot, rel));
  const root = await realPathOrSelf(copyRoot);
  return isInsideOrEqual(real, root) ? real : null;
}

/** The file slot of a locator, for the kinds that have one. */
function locatorFile(node: NonNullable<Step["node"]>): string | null {
  const p = parseLocator(node.kind, node.locator);
  return p !== null && "file" in p ? p.file : null;
}

function stripLocatorFile(node: NonNullable<Step["node"]>): string {
  const file = locatorFile(node);
  if (file === null || !file.startsWith("./")) return node.locator;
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
  };

  const memo = new Map<string, Promise<boolean>>();
  /** Returns the path with "./" stripped; records an issue when it fails R108. */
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
    let links = [];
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

    // R110 (1): duplicate links.
    const seenLinks = new Set<string>();
    links = links.filter((l) => {
      const key = `${l.from}\0${l.to}\0${l.kind}`;
      if (seenLinks.has(key)) {
        counts.dupLinks++;
        return false;
      }
      seenLinks.add(key);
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
    const seenEntry = new Set<string>();
    const before = entries.length;
    entries = entries.filter((e) => {
      if (incoming.has(e.step) || seenEntry.has(e.step)) return false;
      seenEntry.add(e.step);
      return true;
    });
    counts.entriesRemoved += before - entries.length;
    if (entries.length === 0) {
      for (const st of steps) {
        if (st.node !== undefined && st.child === undefined && !incoming.has(st.ref)) {
          entries.push({ step: st.ref, basis: "none" });
          counts.entriesAdded++;
        }
      }
    }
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
    if (n > 0) warnings.push(`sanitize: ${text.replace("#", String(n))}`);
  };
  add(counts.stackFiles, "removed # stack files outside the copy");
  add(counts.seqs, "removed # unknown activity seq references");
  add(counts.taskIndexes, "reset # invalid session task indexes");
  add(counts.dupLinks, "removed # duplicate links");
  add(counts.dupMappings, "removed # duplicate activity mappings");
  add(counts.childLinks, "removed # links into child steps");
  add(counts.entriesRemoved, "removed # entries");
  add(counts.entriesAdded, "added # entries");

  return { flows: outFlows, activities: outActivities, pathIssues, rejectedEntries, warnings };
}
