import type { DatabaseSync } from "node:sqlite";
import type { LinkKey } from "../../shared/analyzerSchema";
import type { CauseLine, CodeBasis, ExplainedSource, FlowGraph, FlowGraphLink, FlowGraphNode, FlowGraphStep, FlowListItem, LineText, Symptom, Trigger } from "../../shared/api";
import { computeStepVerdicts } from "../../shared/flowVerdicts";
import type { ReasonCode, Verdict } from "../../shared/verdicts";
import type { FileStateRow, VerifiedRun } from "../verify/types";
import { writeRunCompletion, type CompletePatch } from "./analysisStore";
import { deletePartialsOfSession } from "./partialStore";

// The service map and verified flows (2-4 R122~R127, domain-entities §2.4).

const toColumns = (v: Verdict): { verdict: "confirmed" | "unconfirmed"; reason: string | null } =>
  v.confirmed ? { verdict: "confirmed", reason: null } : { verdict: "unconfirmed", reason: v.reason };
const fromColumns = (verdict: string, reason: string | null): Verdict => (verdict === "confirmed" ? { confirmed: true } : { confirmed: false, reason: reason as ReasonCode });
const json = (v: unknown): string => JSON.stringify(v);
const jsonOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : JSON.stringify(v));

function need<T>(m: Map<string, T>, key: string, what: string): T {
  const v = m.get(key);
  if (v === undefined) throw new Error(`unknown ${what}: ${key}`);
  return v;
}

/**
 * W3 / R122: stores a verified run and completes the run row in one transaction.
 * Throws after rolling everything back when anything fails, including a run row that no longer exists.
 */
export function saveVerifiedRun(
  db: DatabaseSync,
  args: { runId: string; workspaceId: number; sessionId: string; verified: VerifiedRun; complete: CompletePatch },
): void {
  const { runId, workspaceId, sessionId, verified: v } = args;
  db.exec("BEGIN");
  try {
    if (!db.prepare("SELECT 1 FROM analysis_runs WHERE id = ?").get(runId)) throw new Error(`analysis run not found: ${runId}`);

    // 1. R123: the newest analysis of this session supersedes its earlier latest flows (same workspace and session only).
    db.prepare("UPDATE flows SET status = 'superseded' WHERE workspace_id = ? AND session_id = ? AND status = 'latest'").run(workspaceId, sessionId);

    // 2. Nodes: find by (workspace, key), add or refresh name and last_run_id; one observation per key (first wins, R122).
    const upsertNode = db.prepare(
      `INSERT INTO map_nodes (workspace_id, node_key, repo_key, kind, locator, name, first_run_id, last_run_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (workspace_id, node_key) DO UPDATE SET name = excluded.name, last_run_id = excluded.last_run_id RETURNING id`,
    );
    const insNodeObs = db.prepare(
      `INSERT INTO node_observations (node_id, run_id, repo_key, path, line_start, line_end, registration_end, inputs_json, outputs_json, verdict, reason, role, notes_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const nodeIds = new Map<string, number>();
    for (const n of v.nodes) {
      if (nodeIds.has(n.key)) continue;
      const { id } = upsertNode.get(workspaceId, n.key, n.repoKey, n.kind, n.locator, n.name, runId, runId) as { id: number };
      nodeIds.set(n.key, id);
      const c = toColumns(n.verdict);
      insNodeObs.run(id, runId, n.repoKey, n.path, n.lineStart, n.lineEnd, n.registrationEnd, json(n.inputs), json(n.outputs), c.verdict, c.reason, n.role, n.notes.length === 0 ? null : json(n.notes));
    }

    // 3. Links, by (workspace, from, to, kind); one observation per link.
    const upsertLink = db.prepare(
      `INSERT INTO map_links (workspace_id, from_node_id, to_node_id, kind) VALUES (?, ?, ?, ?)
ON CONFLICT (workspace_id, from_node_id, to_node_id, kind) DO UPDATE SET kind = excluded.kind RETURNING id`,
    );
    const insLinkObs = db.prepare(`INSERT INTO link_observations (link_id, run_id, evidence_json, claimed_line, claimed_json, link_key_json, verdict, reason, why) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const linkIds: number[] = [];
    const seenLinks = new Set<number>();
    for (const l of v.links) {
      const { id } = upsertLink.get(workspaceId, need(nodeIds, l.fromKey, "node key"), need(nodeIds, l.toKey, "node key"), l.kind) as { id: number };
      linkIds.push(id);
      if (seenLinks.has(id)) continue;
      seenLinks.add(id);
      const c = toColumns(l.verdict);
      insLinkObs.run(id, runId, jsonOrNull(l.evidence), l.claimedLine, jsonOrNull(l.claimed), jsonOrNull(l.linkKey), c.verdict, c.reason, l.why);
    }

    // 4. Flows and everything that hangs off them.
    const insFlow = db.prepare(`INSERT INTO flows (workspace_id, run_id, session_id, flow_index, title, session_task_index, status) VALUES (?, ?, ?, ?, ?, ?, 'latest') RETURNING id`);
    const insStep = db.prepare(`INSERT INTO flow_steps (flow_id, ref, node_id, group_name, child_order, is_error) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`);
    const setStepRefs = db.prepare(`UPDATE flow_steps SET owner_step_id = ?, group_step_id = ? WHERE id = ?`);
    const insFlowLink = db.prepare(`INSERT INTO flow_links (flow_id, from_step_id, to_step_id, map_link_id) VALUES (?, ?, ?, ?)`);
    const insEntry = db.prepare(`INSERT INTO flow_entries (flow_id, step_id, role, basis, basis_activity_seq, basis_verdict, trigger_json) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const insDebug = db.prepare(`INSERT INTO debug_paths (flow_id, symptom_json, error_step_id) VALUES (?, ?, ?)`);
    const insCause = db.prepare(`INSERT INTO debug_causes (flow_id, step_id, line_json, name, activity_seqs_json, verdict, reason) VALUES (?, ?, ?, ?, ?, ?, ?)`);
    const insMapping = db.prepare(`INSERT INTO activity_mappings (flow_id, seq, step_id, verdict) VALUES (?, ?, ?, ?)`);

    const flowIds = new Map<number, number>();
    const stepIdsByFlow = new Map<number, Map<string, number>>();
    for (const f of v.flows) {
      const { id: flowId } = insFlow.get(workspaceId, runId, sessionId, f.index, f.title, f.sessionTaskIndex) as { id: number };
      flowIds.set(f.index, flowId);
      const stepIds = new Map<string, number>();
      stepIdsByFlow.set(f.index, stepIds);
      for (const st of f.steps) {
        const nodeId = st.nodeKey === null ? null : need(nodeIds, st.nodeKey, "node key");
        const { id } = insStep.get(flowId, st.ref, nodeId, st.group?.name ?? null, st.child?.order ?? null, st.isError ? 1 : 0) as { id: number };
        stepIds.set(st.ref, id);
      }
      for (const st of f.steps) {
        if (!st.group && !st.child) continue;
        setStepRefs.run(st.group ? need(stepIds, st.group.ownerRef, "step ref") : null, st.child ? need(stepIds, st.child.groupRef, "step ref") : null, stepIds.get(st.ref)!);
      }
      for (const l of f.links) {
        const linkId = linkIds[l.linkIdx];
        if (linkId === undefined) throw new Error(`unknown link index: ${l.linkIdx}`);
        insFlowLink.run(flowId, need(stepIds, l.fromRef, "step ref"), need(stepIds, l.toRef, "step ref"), linkId);
      }
      for (const e of f.entries) insEntry.run(flowId, need(stepIds, e.stepRef, "step ref"), e.role, e.basis, e.basisActivitySeq, e.basisVerdict, jsonOrNull(e.trigger));
      if (f.debug) {
        insDebug.run(flowId, json(f.debug.symptom), need(stepIds, f.debug.errorStepRef, "step ref"));
        for (const c of f.debug.causes) {
          const cv = toColumns(c.verdict);
          insCause.run(flowId, need(stepIds, c.stepRef, "step ref"), json(c.line), c.name, json(c.activitySeqs), cv.verdict, cv.reason);
        }
      }
    }

    // 5. Activities (with their per-flow mappings) and file states.
    const insActivity = db.prepare(`INSERT INTO run_activities (run_id, seq, kind, summary, targets_json) VALUES (?, ?, ?, ?, ?)`);
    for (const a of v.activities) {
      insActivity.run(runId, a.seq, a.kind, a.summary, json(a.targets));
      for (const m of a.mappings) {
        const flowId = flowIds.get(m.flowIndex);
        if (flowId === undefined) throw new Error(`unknown flow index: ${m.flowIndex}`);
        insMapping.run(flowId, a.seq, m.stepRef === null ? null : need(stepIdsByFlow.get(m.flowIndex)!, m.stepRef, "step ref"), m.verdict);
      }
    }
    const insFile = db.prepare(`INSERT INTO file_states (run_id, repo_key, path, state, blob_sha1) VALUES (?, ?, ?, ?, ?)`);
    for (const fs of v.fileStates) insFile.run(runId, fs.repoKey, fs.path, fs.state, fs.blobSha1);

    // 6. Complete the run (R122); the verifier's warnings go after the existing ones.
    if (writeRunCompletion(db, runId, args.complete, { verified: true, appendWarnings: v.warnings }) !== 1) throw new Error(`analysis run not found: ${runId}`);
    // 7. R305: the session's analysis is complete, so nothing is kept to go on from.
    deletePartialsOfSession(db, workspaceId, sessionId);
    db.exec("COMMIT");
  } catch (e) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // keep the original error; a failed rollback must not replace it
    }
    throw e;
  }
}

type FlowRow = {
  id: number;
  run_id: string;
  session_id: string;
  title: string;
  session_task_index: number | null;
  status: "latest" | "superseded";
  code_basis: string | null;
};

const FLOW_SELECT = `SELECT f.id, f.run_id, f.session_id, f.title, f.session_task_index, f.status, r.code_basis
FROM flows f JOIN analysis_runs r ON r.id = f.run_id`;

/** W4: reads one flow as a FlowGraph. A constant number of queries per flow. */
export function loadFlowGraph(db: DatabaseSync, flowId: number): FlowGraph | null {
  const f = db.prepare(`${FLOW_SELECT} WHERE f.id = ?`).get(flowId) as FlowRow | undefined;
  if (!f) return null;

  // Observations come from the flow's own run, so an old flow keeps its own verdicts.
  const stepRows = db
    .prepare(
      `SELECT s.id, s.ref, s.group_name, s.owner_step_id, s.group_step_id, s.child_order, s.is_error,
  n.node_key, n.repo_key AS node_repo_key, n.kind, n.locator, n.name,
  o.repo_key, o.path, o.line_start, o.line_end, o.registration_end, o.inputs_json, o.outputs_json, o.role, o.notes_json, o.verdict, o.reason
FROM flow_steps s
LEFT JOIN map_nodes n ON n.id = s.node_id
LEFT JOIN node_observations o ON o.node_id = s.node_id AND o.run_id = ?
WHERE s.flow_id = ? ORDER BY s.id`,
    )
    .all(f.run_id, flowId) as {
    id: number;
    ref: string;
    group_name: string | null;
    owner_step_id: number | null;
    group_step_id: number | null;
    child_order: number | null;
    is_error: number;
    node_key: string | null;
    node_repo_key: string | null;
    kind: string | null;
    locator: string | null;
    name: string | null;
    repo_key: string | null;
    path: string | null;
    line_start: number | null;
    line_end: number | null;
    registration_end: number | null;
    inputs_json: string | null;
    outputs_json: string | null;
    role: string | null;
    notes_json: string | null;
    verdict: string | null;
    reason: string | null;
  }[];

  const linkRows = db
    .prepare(
      `SELECT fl.from_step_id, fl.to_step_id, ml.kind, lo.evidence_json, lo.claimed_json, lo.link_key_json, lo.why, lo.verdict, lo.reason
FROM flow_links fl
JOIN map_links ml ON ml.id = fl.map_link_id
LEFT JOIN link_observations lo ON lo.link_id = fl.map_link_id AND lo.run_id = ?
WHERE fl.flow_id = ? ORDER BY fl.rowid`,
    )
    .all(f.run_id, flowId) as { from_step_id: number; to_step_id: number; kind: string; evidence_json: string | null; claimed_json: string | null; link_key_json: string | null; why: string | null; verdict: string | null; reason: string | null }[];

  const entryRows = db
    .prepare(`SELECT step_id, role, basis, basis_activity_seq, basis_verdict, trigger_json FROM flow_entries WHERE flow_id = ? ORDER BY id`)
    .all(flowId) as { step_id: number; role: string; basis: string; basis_activity_seq: number | null; basis_verdict: string | null; trigger_json: string | null }[];

  const debugRow = db.prepare(`SELECT symptom_json, error_step_id FROM debug_paths WHERE flow_id = ?`).get(flowId) as { symptom_json: string; error_step_id: number } | undefined;
  const causeRows = db
    .prepare(`SELECT step_id, line_json, name, activity_seqs_json, verdict, reason FROM debug_causes WHERE flow_id = ? ORDER BY id`)
    .all(flowId) as { step_id: number; line_json: string; name: string; activity_seqs_json: string; verdict: string; reason: string | null }[];

  const activityRows = db
    .prepare(
      `SELECT m.seq, a.kind, a.summary, m.step_id, m.verdict
FROM activity_mappings m JOIN run_activities a ON a.run_id = ? AND a.seq = m.seq
WHERE m.flow_id = ? ORDER BY m.rowid`,
    )
    .all(f.run_id, flowId) as { seq: number; kind: string; summary: string; step_id: number | null; verdict: string | null }[];

  const seen = new Set(activityRows.filter((a) => a.verdict === "match" && a.step_id !== null).map((a) => a.step_id));

  const steps: FlowGraphStep[] = stepRows.map((r) => {
    if (r.node_key !== null && r.verdict === null) throw new Error(`no node observation for step ${r.id} in run ${f.run_id}`);
    const node: FlowGraphNode | null =
      r.node_key === null
        ? null
        : {
            key: r.node_key,
            repoKey: r.node_repo_key as string,
            kind: r.kind as FlowGraphNode["kind"],
            locator: r.locator as string,
            name: r.name as string,
            path: r.path as string,
            lineStart: r.line_start as number,
            lineEnd: r.line_end as number,
            registrationEnd: r.registration_end,
            inputs: JSON.parse(r.inputs_json as string) as string[],
            outputs: JSON.parse(r.outputs_json as string) as string[],
            role: r.role,
            notes: r.notes_json === null ? [] : (JSON.parse(r.notes_json) as LineText[]),
            verdict: fromColumns(r.verdict as string, r.reason),
          };
    return {
      id: r.id,
      ref: r.ref,
      node,
      group: r.group_name === null ? null : { name: r.group_name, ownerStepId: r.owner_step_id! },
      child: r.group_step_id === null ? null : { groupStepId: r.group_step_id, order: r.child_order! },
      isError: r.is_error === 1,
      sessionSeen: seen.has(r.id),
    };
  });

  const links: FlowGraphLink[] = linkRows.map((r) => {
    if (r.verdict === null) throw new Error(`no link observation for step link ${r.from_step_id}->${r.to_step_id} in run ${f.run_id}`);
    return {
    fromStepId: r.from_step_id,
    toStepId: r.to_step_id,
    kind: r.kind as FlowGraphLink["kind"],
    evidence: r.evidence_json === null ? null : (JSON.parse(r.evidence_json) as FlowGraphLink["evidence"]),
    claimed: r.claimed_json === null ? null : (JSON.parse(r.claimed_json) as FlowGraphLink["claimed"]),
    linkKey: r.link_key_json === null ? null : (JSON.parse(r.link_key_json) as LinkKey),
    why: r.why,
    verdict: fromColumns(r.verdict, r.reason),
    };
  });

  return {
    id: f.id,
    runId: f.run_id,
    sessionId: f.session_id,
    title: f.title,
    sessionTaskIndex: f.session_task_index,
    status: f.status,
    codeBasis: f.code_basis as CodeBasis | null,
    steps,
    links,
    entries: entryRows.map((e) => ({
      stepId: e.step_id,
      role: e.role as "main" | "other",
      basis: e.basis as FlowGraph["entries"][number]["basis"],
      basisActivitySeq: e.basis_activity_seq,
      basisVerdict: e.basis_verdict as "accepted" | "rejected" | null,
      trigger: e.trigger_json === null ? null : (JSON.parse(e.trigger_json) as Trigger),
    })),
    debug: debugRow
      ? {
          symptom: JSON.parse(debugRow.symptom_json) as Symptom,
          errorStepId: debugRow.error_step_id,
          causes: causeRows.map((c) => ({
            stepId: c.step_id,
            line: JSON.parse(c.line_json) as CauseLine,
            name: c.name,
            activitySeqs: JSON.parse(c.activity_seqs_json) as number[],
            verdict: fromColumns(c.verdict, c.reason),
          })),
        }
      : null,
    activities: activityRows.map((a) => ({
      seq: a.seq,
      kind: a.kind as FlowGraph["activities"][number]["kind"],
      summary: a.summary,
      stepId: a.step_id,
      verdict: a.verdict as "match" | "guess" | null,
    })),
  };
}

function toListItem(g: FlowGraph): FlowListItem {
  const v = computeStepVerdicts(g);
  return {
    id: g.id,
    runId: g.runId,
    sessionId: g.sessionId,
    title: g.title,
    sessionTaskIndex: g.sessionTaskIndex,
    status: g.status,
    stepCount: g.steps.length,
    confirmedSteps: v.confirmedSteps,
    countedSteps: v.countedSteps,
  };
}

function itemsOf(db: DatabaseSync, ids: number[]): FlowListItem[] {
  return ids.map((id) => toListItem(loadFlowGraph(db, id)!));
}

/** R125: the flows of one run in the analyzer's order. A run that was not verified has none. */
export function listFlowsByRun(db: DatabaseSync, runId: string): FlowListItem[] {
  const ids = db.prepare("SELECT id FROM flows WHERE run_id = ? ORDER BY flow_index").all(runId) as { id: number }[];
  return itemsOf(db, ids.map((r) => r.id));
}

/** R125: the flows of a session, newest run first (the order runs were saved in), superseded ones included. */
export function listFlowsBySession(db: DatabaseSync, workspaceId: number, sessionId: string): FlowListItem[] {
  const ids = db
    .prepare(
      `SELECT f.id FROM flows f WHERE f.workspace_id = ? AND f.session_id = ?
ORDER BY (SELECT MIN(f2.id) FROM flows f2 WHERE f2.run_id = f.run_id) DESC, f.flow_index`,
    )
    .all(workspaceId, sessionId) as { id: number }[];
  return itemsOf(db, ids.map((r) => r.id));
}

/** W5 steps 1~2: the stored file states of the files a flow uses (step node files, link evidence files, state-shaped cause files, the files of trigger lines, and those of the other code that the explanations name: 2-14 R478). */
export function loadFlowFiles(db: DatabaseSync, flowId: number): { runId: string; files: FileStateRow[] } | null {
  const f = db.prepare("SELECT run_id FROM flows WHERE id = ?").get(flowId) as { run_id: string } | undefined;
  if (!f) return null;
  const used = new Set<string>();
  const add = (repoKey: string, path: string) => used.add(json([repoKey, path]));

  const nodeFiles = db
    .prepare(
      `SELECT DISTINCT o.repo_key, o.path FROM flow_steps s JOIN node_observations o ON o.node_id = s.node_id AND o.run_id = ? WHERE s.flow_id = ?`,
    )
    .all(f.run_id, flowId) as { repo_key: string; path: string }[];
  for (const n of nodeFiles) add(n.repo_key, n.path);

  const evidence = db
    .prepare(`SELECT lo.evidence_json FROM flow_links fl JOIN link_observations lo ON lo.link_id = fl.map_link_id AND lo.run_id = ? WHERE fl.flow_id = ? AND lo.evidence_json IS NOT NULL`)
    .all(f.run_id, flowId) as { evidence_json: string }[];
  for (const e of evidence) {
    const ev = JSON.parse(e.evidence_json) as { repoKey: string; path: string };
    add(ev.repoKey, ev.path);
  }

  const causes = db.prepare("SELECT line_json FROM debug_causes WHERE flow_id = ?").all(flowId) as { line_json: string }[];
  for (const c of causes) {
    const line = JSON.parse(c.line_json) as CauseLine;
    if (line.kind === "state") add(line.repoKey, line.path);
  }

  const triggers = db.prepare("SELECT trigger_json FROM flow_entries WHERE flow_id = ? AND trigger_json IS NOT NULL").all(flowId) as { trigger_json: string }[];
  for (const t of triggers) {
    const { line } = JSON.parse(t.trigger_json) as Trigger;
    if (line) add(line.repoKey, line.path);
  }

  const explained = db
    .prepare("SELECT DISTINCT e.node_id, e.sources_json FROM flow_steps s JOIN node_explanations e ON e.run_id = ? AND e.node_id = s.node_id WHERE s.flow_id = ?")
    .all(f.run_id, flowId) as { sources_json: string }[];
  for (const e of explained) for (const s of JSON.parse(e.sources_json) as ExplainedSource[]) add(s.repoKey, s.path);

  const rows = db.prepare("SELECT repo_key, path, state, blob_sha1 FROM file_states WHERE run_id = ? ORDER BY repo_key, path").all(f.run_id) as {
    repo_key: string;
    path: string;
    state: FileStateRow["state"];
    blob_sha1: string | null;
  }[];
  const files = rows.filter((r) => used.has(json([r.repo_key, r.path]))).map((r) => ({ repoKey: r.repo_key, path: r.path, state: r.state, blobSha1: r.blob_sha1 }));
  return { runId: f.run_id, files };
}
