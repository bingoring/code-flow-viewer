// The causes on a step and the edits that belong to it (2-5 R160).
import type { CauseLine, CodeBasis, FlowGraphNode, LineText, SessionViewResponse } from "../../shared/api";
import { DiffView } from "./DiffView";
import type { FlowCause, StepEdit } from "./edits";
import type { CodeMark } from "./lineMarks";
import type { OnNext } from "./LineNotes";
import type { RepoFile, TimelineItem } from "./model";
import { marksAfterEdit, type NextStep } from "./nextSteps";
import { placeOf, SessionProblem, VerdictLine, verdictOf, type PanelProps } from "./PanelParts";
import { activityWords } from "./StepCard";

/** Causes that name a line before the same edit stand together over its diff. */
interface Block {
  causes: FlowCause[];
  edit: StepEdit | null;
}

/** In the order of the causes, then the edits no cause names. */
function blocksOf(causes: FlowCause[], edits: StepEdit[]): Block[] {
  const blocks: Block[] = [];
  for (const cause of causes) {
    const { line } = cause;
    const edit = line.kind === "edit" ? (edits.find((e) => e.edit.index === line.fileEditIndex) ?? null) : null;
    const same = edit && blocks.find((b) => b.edit === edit);
    if (same) same.causes.push(cause);
    else blocks.push({ causes: [cause], edit });
  }
  return [...blocks, ...edits.filter((edit) => !blocks.some((b) => b.edit === edit)).map((edit) => ({ causes: [], edit }))];
}

/** R157: which activities found a cause. One that is not in this flow has no number in its timeline. */
function foundBy(seqs: number[], timeline: TimelineItem[]): string | null {
  if (seqs.length === 0) return null;
  const numbers = timeline.filter((t) => seqs.includes(t.seq)).map((t) => t.number);
  const others = seqs.filter((seq) => !timeline.some((t) => t.seq === seq)).length;
  const parts = [...(numbers.length > 0 ? [activityWords(numbers)] : []), ...(others > 0 ? [`이 흐름과 이어지지 않은 작업 ${others}개`] : [])];
  return `${parts.join(", ")}에서 찾음`;
}

/** Where a cause is. Only the session view knows the file of a line before an edit: until then, or without the edit, it is no line of the step's own file. */
function CausePlace({ line, edited, place }: { line: CauseLine; edited: RepoFile | undefined; place: (file: RepoFile) => string }) {
  const file = line.kind === "edit" ? edited : line;
  return (
    <p className="panel-place">
      {file ? <span className="code-name">{place(file)}</span> : "수정한 파일의"} {line.kind === "state" ? `${line.line}번 줄` : `수정 전 ${line.beforeLine}번 줄`}
    </p>
  );
}

function Cause({ cause: { name, activitySeqs, line, verdict }, model, view, place }: Pick<StepEditsProps, "model" | "view"> & { cause: FlowCause; place: (file: RepoFile) => string }) {
  const found = foundBy(activitySeqs, model.timeline);
  const edited = line.kind === "edit" ? view?.edits.find((e) => e.index === line.fileEditIndex) : undefined;
  return (
    <div className="cause">
      <p><strong>{name}</strong>{found && <> <span className="panel-note">{found}</span></>}</p>
      <CausePlace line={line} edited={edited} place={place} />
      <VerdictLine {...verdictOf(verdict)} />
      {view && line.kind === "edit" && !edited && <p>세션 기록에 이 수정이 없어 diff를 보이지 못함</p>}
    </div>
  );
}

/** The causes of a block name lines before its edit. */
const causeMarks = (causes: FlowCause[]): CodeMark[] =>
  causes.flatMap(({ name, line, verdict }): CodeMark[] => (line.kind === "edit" ? [{ kind: "cause", line: line.beforeLine, name, confirmed: verdict.confirmed }] : []));

export interface StepEditsProps extends Pick<PanelProps, "model" | "repoName" | "onRetrySessionView"> {
  node: FlowGraphNode;
  /** What is said of the lines of the step (notesOf). */
  notes: LineText[];
  causes: FlowCause[];
  /** Empty until the session view is there. */
  edits: StepEdit[];
  next: NextStep[];
  onNext: OnNext;
  codeBasis: CodeBasis | null;
  /** Whether there is room for before and after side by side. */
  wide: boolean;
  view: SessionViewResponse | null;
  /** The session view could not be read, so whether the step was edited is not known. */
  sessionView: PanelProps["sessionView"];
}

export function StepEdits({ model, repoName, onRetrySessionView, node, notes, causes, edits, next, onNext, codeBasis, wide, view, sessionView }: StepEditsProps) {
  const failed = sessionView !== null && view === null;
  if (causes.length === 0 && edits.length === 0 && !failed) return null;
  const place = (file: RepoFile): string => placeOf(file, node.repoKey, repoName);
  return (
    <section>
      <h3>원인과 수정</h3>
      {blocksOf(causes, edits).map(({ causes, edit }, i) => (
        <div key={i} className="step-edit">
          {causes.map((cause, j) => <Cause key={j} cause={cause} model={model} view={view} place={place} />)}
          {edit && <DiffView place={place(edit.edit)} stepEdit={edit} marks={{ before: causeMarks(causes), after: marksAfterEdit(next, { edit: edit.edit, node, notes, codeBasis }) }} onNext={onNext} wide={wide} />}
        </div>
      ))}
      {failed && <SessionProblem sessionView={sessionView} onRetry={onRetrySessionView} />}
    </section>
  );
}
