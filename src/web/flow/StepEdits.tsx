// The causes on a step and the edits that belong to it (2-5 R160).
import type { FlowGraphNode, SessionViewResponse } from "../../shared/api";
import { DiffView } from "./DiffView";
import type { FlowCause, StepEdit } from "./edits";
import type { RepoFile, TimelineItem } from "./model";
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

/** Where a cause is. Only the session view knows the file of a line before an edit. */
function lineText({ line }: FlowCause, view: SessionViewResponse | null, place: (file: RepoFile) => string): string {
  if (line.kind === "state") return `${place(line)} ${line.line}번 줄`;
  const file = line.kind === "edit" ? view?.edits.find((e) => e.index === line.fileEditIndex) : line;
  return `${file ? `${place(file)} ` : ""}수정 전 ${line.beforeLine}번 줄`;
}

export interface StepEditsProps extends Pick<PanelProps, "model" | "repoName" | "onRetrySessionView"> {
  node: FlowGraphNode;
  causes: FlowCause[];
  /** Empty until the session view is there. */
  edits: StepEdit[];
  view: SessionViewResponse | null;
  /** The session view could not be read, so whether the step was edited is not known. */
  failed: boolean;
}

export function StepEdits({ model, repoName, onRetrySessionView, node, causes, edits, view, failed }: StepEditsProps) {
  if (causes.length === 0 && edits.length === 0 && !failed) return null;
  const place = (file: RepoFile): string => placeOf(file, node.repoKey, repoName);
  return (
    <section>
      <h3>원인과 수정</h3>
      {blocksOf(causes, edits).map(({ causes, edit }, i) => (
        <div key={i} className="step-edit">
          {causes.map((cause, j) => {
            const found = foundBy(cause.activitySeqs, model.timeline);
            return (
              <div key={j} className="cause">
                <p><strong>{cause.name}</strong>{found && <> <span className="panel-note">{found}</span></>}</p>
                <p className="panel-place">{lineText(cause, view, place)}</p>
                <VerdictLine {...verdictOf(cause.verdict)} />
              </div>
            );
          })}
          {edit && <DiffView place={place(edit.edit)} stepEdit={edit} />}
        </div>
      ))}
      {failed && <SessionProblem onRetry={onRetrySessionView} />}
    </section>
  );
}
