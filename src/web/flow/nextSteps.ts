// Where the flow goes on from a step, and which line of its code does that (2-8 R248, R252); what the analyzer says of the lines (2-9 R279, 2-14 R480). Pure.
import type { CodeBasis, FlowEdit, FlowGraph, FlowGraphLink, FlowGraphNode, LineText, StepExplanation } from "../../shared/api";
import { usesNoEvidence } from "../../shared/evidence";
import { NO_CODE, type Verdict } from "../../shared/verdicts";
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

/** R480: what the analyzer says of the lines of a step. An explanation takes the place of the first notes, also when it has none of its own. */
export const notesOf = (node: Pick<FlowGraphNode, "notes">, explanation: StepExplanation | null): LineText[] => explanation?.notes ?? node.notes;

export const textMarks = (notes: LineText[]): CodeMark[] => notes.map(({ line, text }) => ({ kind: "text", line, text }));

/**
 * R252, R279: both for the lines after an edit. They are the lines of the analyzed code only when that was checked against
 * the end of the session: not when the files of today were analyzed, nor for a file a shell command touched afterwards.
 */
export function marksAfterEdit(steps: NextStep[], { edit, node, notes, codeBasis }: { edit: FlowEdit; node: RepoFile; notes: LineText[]; codeBasis: CodeBasis | null }): CodeMark[] {
  const isAnalyzedCode = (codeBasis === "session_copy" || codeBasis === "temp_worktree") && !edit.shellMentionAfterLastEdit;
  return isAnalyzedCode && isSameFile(edit, node) ? [...nextMarks(steps), ...textMarks(notes)] : [];
}

/** R481: the other step of the flow that has a line in its code; of several the one with the least code. */
export function stepAt(flow: FlowGraph, at: RepoFile & { line: number }, self: number): number | null {
  const found = flow.steps
    .flatMap(({ id, node }) => (node && id !== self && isSameFile(node, at) && node.lineStart <= at.line && at.line <= node.lineEnd && (node.verdict.confirmed || !NO_CODE.includes(node.verdict.reason)) ? [{ id, lines: node.lineEnd - node.lineStart }] : []))
    .sort((a, b) => a.lines - b.lines);
  return found[0]?.id ?? null;
}
