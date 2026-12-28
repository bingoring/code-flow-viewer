import { basename, dirname, isAbsolute, join, normalize, relative } from "node:path";
import type { FileEdit } from "../../shared/api";
import type { ActivityBatchOutput, FlowCallOutput, TruncatedField } from "../../shared/analyzerSchema";
import { isInsideOrEqual, realPathOrSelf, realPathWithMissingTail } from "../paths";

// R96, R97, R98: validation of the two analyzer call outputs, merging, and the shell-edit supplement.

export interface AllowedRepo {
  repoKey: string;
  copyPath: string;
  /** The copy a temp worktree was made from (R89); accepted as another name of the repo. */
  baseCopyPath?: string;
}

export interface MergeRepoCopy extends AllowedRepo {
  baseCopyPath: string;
}

export type Flows = FlowCallOutput["flows"];
export type ValidateResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface MergedAnalysisOutput {
  flows: Flows;
  activities: ActivityBatchOutput["activities"];
  truncatedFields: TruncatedField[];
}

export class MergeError extends Error {}

const trimSlash = (p: string): string => (p.length > 1 ? p.replace(/\/+$/, "") : p);

/** repoKey, or a copyPath / baseCopyPath (trailing slash ignored), to the repoKey; null when not in the table. */
export function normalizeRepo(repo: string, allowed: AllowedRepo[]): string | null {
  const byKey = allowed.find((r) => r.repoKey === repo);
  if (byKey) return byKey.repoKey;
  const p = trimSlash(repo);
  return allowed.find((r) => trimSlash(r.copyPath) === p || (r.baseCopyPath !== undefined && trimSlash(r.baseCopyPath) === p))?.repoKey ?? null;
}

function hasDotDot(path: string): boolean {
  return path.split(/[\\/]/).includes("..");
}

type EditTarget = { kind: "inside"; relPath: string } | { kind: "drop" } | { kind: "escape" };

/**
 * R97, R98: where an edit target lands in its repo. An absolute path outside the repo's copy and base copy, or any
 * path naming the repo root itself, is "drop" (left out of the targets); a relative path with ".." is "escape" (rejected).
 */
function classifyEditTarget(path: string, repo: AllowedRepo): EditTarget {
  if (isAbsolute(path)) {
    const p = trimSlash(normalize(path));
    const roots = [repo.baseCopyPath, repo.copyPath].filter((r): r is string => r !== undefined).map(trimSlash);
    for (const root of roots) {
      if (isInsideOrEqual(p, root)) return p === root ? { kind: "drop" } : { kind: "inside", relPath: relative(root, p) };
    }
    return { kind: "drop" };
  }
  if (hasDotDot(path)) return { kind: "escape" };
  const relPath = normalize(path).replace(/\/+$/, "");
  return relPath === "" || relPath === "." ? { kind: "drop" } : { kind: "inside", relPath };
}

/** R96: cross references, repo normalization, and the cycle check. */
export function validateFlowOutput(flows: Flows, allowedRepos: AllowedRepo[]): ValidateResult<Flows> {
  const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
  const seenRefs = new Set<string>();
  const out: Flows = [];

  for (let fi = 0; fi < flows.length; fi++) {
    const flow = flows[fi]!;
    const at = `flows[${fi}]`;
    const kinds = new Map<string, "node" | "group">();
    for (const s of flow.steps) {
      if (seenRefs.has(s.ref)) return fail(`${at}: duplicate step ref ${s.ref}`);
      seenRefs.add(s.ref);
      if ((s.node === undefined) === (s.group === undefined)) return fail(`${at}: step ${s.ref} needs exactly one of node and group`);
      if (s.child !== undefined && s.node === undefined) return fail(`${at}: step ${s.ref} has child without node`);
      kinds.set(s.ref, s.node ? "node" : "group");
    }
    const needNode = (ref: string, what: string): string | null =>
      kinds.get(ref) === "node" ? null : `${at}: ${what} ${ref} is not a node step of this flow`;

    let repoError: string | null = null;
    const repoOf = (repo: string, what: string): string => {
      const key = normalizeRepo(repo, allowedRepos);
      if (key === null) {
        repoError ??= `${at}: unknown repo in ${what}: ${repo}`;
        return repo;
      }
      return key;
    };

    const steps = flow.steps.map((s) => {
      if (s.node) return { ...s, node: { ...s.node, repo: repoOf(s.node.repo, `${s.ref}.node.repo`) } };
      return s;
    });
    for (const s of flow.steps) {
      if (s.group) {
        const e = needNode(s.group.ownerRef, "group.ownerRef");
        if (e) return fail(e);
      }
      if (s.child) {
        if (kinds.get(s.child.groupRef) !== "group") return fail(`${at}: child.groupRef ${s.child.groupRef} is not a group step of this flow`);
      }
    }
    const links = flow.links.map((l) => ({ ...l, evidence: l.evidence.map((ev) => ({ ...ev, repo: repoOf(ev.repo, "link evidence") })) }));
    for (const l of flow.links) {
      const e = needNode(l.from, "link.from") ?? needNode(l.to, "link.to");
      if (e) return fail(e);
    }
    for (const en of flow.entries) {
      const e = needNode(en.step, "entry.step");
      if (e) return fail(e);
    }
    // R274: the line of a trigger is no reason to reject the result. One in an unknown repo is dropped later (sanitizeFlows).
    const entries = flow.entries.map((en) => {
      const line = en.trigger?.line;
      return line ? { ...en, trigger: { ...en.trigger!, line: { ...line, repo: normalizeRepo(line.repo, allowedRepos) ?? line.repo } } } : en;
    });
    if (flow.steps.length > 0 && flow.entries.length === 0) return fail(`${at}: entries must not be empty when steps exist`);

    let debug = flow.debug;
    if (debug) {
      const e = needNode(debug.errorStep, "debug.errorStep");
      if (e) return fail(e);
      for (const c of debug.causes) {
        const ce = needNode(c.step, "cause.step");
        if (ce) return fail(ce);
      }
      debug = {
        ...debug,
        symptom: {
          ...debug.symptom,
          ...(debug.symptom.stackFiles
            ? { stackFiles: debug.symptom.stackFiles.map((f) => ({ ...f, repo: repoOf(f.repo, "symptom.stackFiles") })) }
            : {}),
        },
        causes: debug.causes.map((c) => ({ ...c, line: { ...c.line, repo: repoOf(c.line.repo, "cause.line") } })),
      };
    }
    if (repoError) return fail(repoError);

    const cycle = findCycle(flow.links.map((l) => [l.from, l.to] as const));
    if (cycle) return fail(`${at}: link cycle through ${cycle}`);

    out.push({ ...flow, steps, links, entries, ...(debug ? { debug } : {}) });
  }
  return { ok: true, value: out };
}

// Returns a step ref on a cycle, or null (iterative-free DFS with colors; flows are small).
function findCycle(edges: (readonly [string, string])[]): string | null {
  const next = new Map<string, string[]>();
  for (const [a, b] of edges) next.set(a, [...(next.get(a) ?? []), b]);
  const color = new Map<string, 1 | 2>();
  const visit = (n: string): string | null => {
    color.set(n, 1);
    for (const m of next.get(n) ?? []) {
      const c = color.get(m);
      if (c === 1) return m;
      if (c === undefined) {
        const r = visit(m);
        if (r) return r;
      }
    }
    color.set(n, 2);
    return null;
  };
  for (const n of next.keys()) {
    if (!color.has(n)) {
      const r = visit(n);
      if (r) return r;
    }
  }
  return null;
}

/** R97: the batch must answer exactly the seqs it was given; mappings and target repos must resolve. */
export function validateBatchOutput(
  batch: ActivityBatchOutput,
  expectedSeqs: number[],
  flows: Flows,
  allowedRepos: AllowedRepo[],
): ValidateResult<ActivityBatchOutput> {
  const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
  const expected = new Set(expectedSeqs);
  const seen = new Set<number>();
  for (const a of batch.activities) {
    if (!expected.has(a.seq)) return fail(`unexpected seq ${a.seq}`);
    if (seen.has(a.seq)) return fail(`duplicate seq ${a.seq}`);
    seen.add(a.seq);
  }
  const missing = expectedSeqs.filter((s) => !seen.has(s));
  if (missing.length > 0) return fail(`missing seq ${missing.slice(0, 5).join(", ")}`);

  const refsOfFlow = flows.map((f) => new Set(f.steps.map((s) => s.ref)));
  const activities: ActivityBatchOutput["activities"] = [];
  for (const a of batch.activities) {
    if (flows.length === 0 && a.mapping.length > 0) return fail(`seq ${a.seq}: mapping must be empty when there are no flows`);
    for (const m of a.mapping) {
      if (m.flow >= flows.length) return fail(`seq ${a.seq}: flow ${m.flow} out of range`);
      if (m.step !== null && !refsOfFlow[m.flow]!.has(m.step)) return fail(`seq ${a.seq}: step ${m.step} not in flow ${m.flow}`);
    }
    const targets = [];
    for (const t of a.targets) {
      const key = normalizeRepo(t.repo, allowedRepos);
      if (key === null) return fail(`seq ${a.seq}: unknown repo ${t.repo}`);
      if (a.kind === "edit") {
        const where = classifyEditTarget(t.path, allowedRepos.find((r) => r.repoKey === key)!);
        if (where.kind === "escape") return fail(`seq ${a.seq}: path escapes the repo: ${t.path}`);
        if (where.kind === "drop") continue; // outside the copies or the repo root itself: not a file edit we can show
      }
      targets.push({ ...t, repo: key });
    }
    activities.push({ ...a, targets });
  }
  return { ok: true, value: { activities } };
}

// R98: absolute path of an edit target under the base copy; null for targets the validation drops; throws on ".." traversal.
function resolveEditTarget(path: string, repo: MergeRepoCopy): string | null {
  const where = classifyEditTarget(path, repo);
  if (where.kind === "escape") throw new MergeError(`edit target escapes the repo copy: ${path}`);
  if (where.kind === "drop") return null;
  return join(trimSlash(repo.baseCopyPath), where.relPath);
}

/** R96~R98: sorts the batches' activities by seq and appends none-source FileEdits for shell edits. */
export async function mergeAnalysisResults(args: {
  flows: Flows;
  batches: ActivityBatchOutput[];
  sessionFileEdits: FileEdit[];
  repoCopies: MergeRepoCopy[];
  truncatedFields: TruncatedField[];
}): Promise<{ output: MergedAnalysisOutput; fileEdits: FileEdit[] }> {
  // Shallow copies: out-of-copy edit targets are taken out below without touching the callers' batches.
  const activities = args.batches.flatMap((b) => b.activities.map((a) => ({ ...a }))).sort((a, b) => a.seq - b.seq);
  const fileEdits = [...args.sessionFileEdits];
  const known = new Map(fileEdits.map((e) => [e.path, e]));
  const added = new Map<string, FileEdit>();
  const realRoots = new Map<string, string[]>();
  const rootsOf = async (repo: MergeRepoCopy): Promise<string[]> => {
    let roots = realRoots.get(repo.repoKey);
    if (!roots) realRoots.set(repo.repoKey, (roots = await Promise.all([repo.baseCopyPath, repo.copyPath].map((p) => realPathOrSelf(trimSlash(p))))));
    return roots;
  };

  for (const a of activities) {
    if (a.kind !== "edit") continue;
    const kept: typeof a.targets = [];
    for (const t of a.targets) {
      const repo = args.repoCopies.find((r) => r.repoKey === t.repo);
      if (!repo) {
        kept.push(t);
        continue;
      }
      const abs = resolveEditTarget(t.path, repo);
      if (abs === null) continue;
      const path = join(await realPathOrSelf(dirname(abs)), basename(abs));
      // A symlinked folder inside the copy can lead outside it, even below folders that do not exist yet:
      // dropped like any other out-of-copy target.
      const resolved = await realPathWithMissingTail(abs);
      if (!(await rootsOf(repo)).some((root) => resolved !== root && isInsideOrEqual(resolved, root))) continue;
      kept.push(t);
      if (known.has(path)) continue;
      const prior = added.get(path);
      if (prior) {
        if (!prior.activitySeqs.includes(a.seq)) prior.activitySeqs.push(a.seq);
        continue;
      }
      const edit: FileEdit = {
        path,
        activitySeqs: [a.seq],
        before: { state: "unknown", reason: "no_base" },
        after: { state: "unknown", reason: "no_base" },
        source: "none",
        hunks: null,
        afterRanges: null,
        shellMentionAfterLastEdit: false,
        diffTimedOut: false,
      };
      added.set(path, edit);
      fileEdits.push(edit);
    }
    a.targets = kept;
  }
  return { output: { flows: args.flows, activities, truncatedFields: args.truncatedFields }, fileEdits };
}
