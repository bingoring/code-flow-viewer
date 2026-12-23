// Where the flow goes on from a step, and which line of its code does that (2-8 R248, R252); what the analyzer says of the lines (2-9 R279). Pure.
import type { CodeBasis, FlowEdit, FlowGraph, FlowGraphLink, FlowGraphNode } from "../../shared/api";
import { usesNoEvidence } from "../../shared/evidence";
import type { Verdict } from "../../shared/verdicts";
import type { CodeMark, NextMark } from "./lineMarks";
import { findCard, isSameFile, type FlowCard, type FlowModel, type RepoFile } from "./model";

export interface NextStep {
  card: FlowCard;
  /** Of the link that leads there. */
  verdict: Verdict;
  /** The line of the step's own file that leads there; null when it is not known or in another file. */
  line: number | null;
  /** R278: why it is called, in the analyzer's words. A link that is not confirmed tells only why not. */
  why: string | null;
}

/**
 * The line a link leaves from. A link that is judged without evidence (R118) has none, but its place is known: what a step
 * contains begins on its own first line, and a handler is registered where its start point stands.
 */
function placeOfLink({ kind, evidence, claimed }: FlowGraphLink, from: FlowGraphNode, to: FlowGraphNode): (RepoFile & { line: number }) | null {
  const at = evidence ?? claimed;
  if (at || !usesNoEvidence(kind, to.kind)) return at;
  const { repoKey, path, lineStart } = kind === "contain" ? to : from;
  return { repoKey, path, line: lineStart };
}

/** R248: one for each link that leaves the step, those with a line first and by line. */
export function stepsAfter(flow: FlowGraph, model: FlowModel, stepId: number): NextStep[] {
  const nodeOf = (id: number): FlowGraphNode | null => flow.steps.find((s) => s.id === id)!.node;
  const from = nodeOf(stepId);
  if (!from) return [];
  return flow.links
    .filter((l) => l.fromStepId === stepId && l.toStepId !== stepId)
    .map((l): NextStep => {
      const at = placeOfLink(l, from, nodeOf(l.toStepId)!);
      return { card: findCard(model, l.toStepId)!, verdict: l.verdict, line: at && isSameFile(at, from) ? at.line : null, why: l.verdict.confirmed ? l.why : null };
    })
    .sort((a, b) => (a.line === null || b.line === null ? Number(a.line === null) - Number(b.line === null) : a.line - b.line));
}

/** The lines of the analyzed code that lead to a next step. */
export const nextMarks = (steps: NextStep[]): NextMark[] => steps.flatMap(({ card, verdict, line, why }) => (line === null ? [] : [{ kind: "next", line, card, verdict, why }]));

/** R279: what the analyzer says of the lines of a step. */
export const textMarks = ({ notes }: Pick<FlowGraphNode, "notes">): CodeMark[] => notes.map(({ line, text }) => ({ kind: "text", line, text }));

/**
 * R252, R279: both for the lines after an edit. They are the lines of the analyzed code only when that was checked against
 * the end of the session: not when the files of today were analyzed, nor for a file a shell command touched afterwards.
 */
export function marksAfterEdit(steps: NextStep[], { edit, node, codeBasis }: { edit: FlowEdit; node: RepoFile & Pick<FlowGraphNode, "notes">; codeBasis: CodeBasis | null }): CodeMark[] {
  const isAnalyzedCode = (codeBasis === "session_copy" || codeBasis === "temp_worktree") && !edit.shellMentionAfterLastEdit;
  return isAnalyzedCode && isSameFile(edit, node) ? [...nextMarks(steps), ...textMarks(node)] : [];
}
