// What stands below a line of code (2-8 R249, R250): what goes wrong here, what shows the link, where the flow goes on, and what the line does.
import { REASON_LABELS } from "../../shared/verdicts";
import { HiddenComma } from "../MetaRow";
import { Icon } from "./icons";
import { isNext, type CodeMark, type NextMark } from "./lineMarks";
import { Mark } from "./StepCard";
import { Words } from "./Words";

/** The step of a next mark was chosen. */
export type OnNext = (stepId: number) => void;

/** How many next steps are named below one line. The panel lists all of them. */
const MAX_NEXT = 3;

function Note({ mark }: { mark: Exclude<CodeMark, NextMark> }) {
  if (mark.kind === "text") return <span className="line-note"><span><span><span className="visually-hidden">설명 </span><Words text={mark.text} /></span></span></span>;
  if (mark.kind === "evidence") return mark.claimed ? null : <span className="line-note is-evidence"><span><strong>근거</strong></span></span>;
  return (
    <span className="line-note is-cause">
      <span><Icon name="error" /><strong>원인</strong> <span>{mark.name}</span>{!mark.confirmed && <> <Mark mark="unconfirmed" /></>}</span>
    </span>
  );
}

function Next({ mark: { card, verdict, why }, onNext }: { mark: NextMark; onNext: OnNext }) {
  return (
    <span className={verdict.confirmed ? "line-note is-next" : "line-note is-unsure"}>
      <span>
        <Icon name={verdict.confirmed ? "next" : "question"} />
        <button type="button" className="go" onClick={() => onNext(card.id)}><span className="visually-hidden">다음 단계 </span>{card.name}</button>
        {!verdict.confirmed && <> <span>확인 안 됨: {REASON_LABELS[verdict.reason]}</span></>}
        {why !== null && <><HiddenComma /> <span>{why}</span></>}
      </span>
    </span>
  );
}

/** `marks` are those of one line, in their order. */
export function LineNotes({ marks, onNext }: { marks: CodeMark[]; onNext: OnNext }) {
  const next = marks.filter(isNext);
  const notes = (isText: boolean) => marks.map((mark, i) => !isNext(mark) && (mark.kind === "text") === isText && <Note key={i} mark={mark} />);
  return (
    <>
      {notes(false)}
      {next.slice(0, MAX_NEXT).map((mark, i) => <Next key={i} mark={mark} onNext={onNext} />)}
      {next.length > MAX_NEXT && <span className="line-note"><span>나머지 {next.length - MAX_NEXT}개는 「다음 단계」 목록에 있음</span></span>}
      {notes(true)}
    </>
  );
}
