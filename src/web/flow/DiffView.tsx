// One file edit of the session as a diff (2-5 R160).
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { FlowEdit, Hunk } from "../../shared/api";
import { causesLeftOut, hunkWindow, numbersBefore, outOfViewText } from "./causeLines";
import { CodeLine, CodeLines, MoreLines, type CodeLineProps } from "./CodeLines";
import type { StepEdit } from "./edits";
import { marksOn, type CodeMark } from "./lineMarks";
import type { OnNext } from "./LineNotes";

const NO_DIFF_LABELS: Record<NonNullable<FlowEdit["noDiff"]>, string> = {
  other_tool: "셸 명령이나 다른 도구로 고친 파일: diff 없음",
  unknown_content: "수정 전이나 뒤의 내용을 몰라 diff를 만들지 못함",
  timed_out: "파일이 커서 diff를 만들지 못함",
};

/** In front of a line number: whether it is the one before the edit or the one after it. */
const BEFORE = "수정 전 ";
const AFTER = "수정 뒤 ";

/** What is said of the lines of a diff. A cause names a line by its number before the edit, a next step by the one after it. */
export interface DiffMarks {
  before: CodeMark[];
  after: CodeMark[];
}

/** The lines of a hunk with their numbers before and after the edit. */
function linesOf(hunk: Hunk, marks: DiffMarks): CodeLineProps[] {
  const before = numbersBefore(hunk);
  let after = hunk.newStart;
  return hunk.lines.map((line, i) => {
    const sign = line.slice(0, 1);
    const old = before[i]!;
    const now = sign === "-" ? null : after++;
    const said = [...(old === null ? [] : marksOn(marks.before, old)), ...(now === null ? [] : marksOn(marks.after, now))];
    return { className: sign === "+" ? "is-add" : sign === "-" ? "is-del" : undefined, numbers: [old, now], sign, text: line.slice(1), marks: said };
  });
}

/** The name of the lines from `first` on. Only an added line has no number before the edit. */
function nameOf(place: string, [before, after]: CodeLineProps["numbers"]): string {
  return `${place} diff, ${before == null ? `${AFTER}${after}` : `${BEFORE}${before}`}번 줄부터`;
}

/**
 * Opens more lines of a block. The panel scrolls so that the first line that was there stays where it is on the screen,
 * also where the browser itself does that. It cannot scroll up past its top: there the lines move up when fewer come in
 * than the button was high.
 */
export function openLines(block: HTMLElement, open: () => void): void {
  // The button disappears; keep keyboard focus on an element that stays.
  block.focus({ preventScroll: true });
  const line = block.querySelector(".code-line");
  // R245: the body of the panel scrolls, or below the diagram the panel itself. The one that cannot scroll stays at 0.
  const boxes = [block.closest(".panel-body"), block.closest(".panel")].filter((b) => b !== null);
  if (!line || boxes.length === 0) return open();
  const before = line.getBoundingClientRect().top;
  flushSync(open);
  for (const box of boxes) box.scrollTop += line.getBoundingClientRect().top - before;
}

function HunkLines({ place, hunk, causeLines, marks, onNext }: Pick<DiffViewProps, "place" | "marks" | "onNext"> & { hunk: Hunk; causeLines: number[] }) {
  const [opened, setOpened] = useState({ above: false, below: false });
  const block = useRef<HTMLPreElement>(null);
  const { from, to, causesBelow } = hunkWindow(hunk, causeLines, opened);
  const below = hunk.lines.length - to;
  const lines = linesOf(hunk, marks).slice(from, to);
  const show = (side: "above" | "below") => (): void => openLines(block.current!, () => setOpened((o) => ({ ...o, [side]: true })));
  return (
    <div className="hunk">
      {from > 0 && <MoreLines label={`앞의 ${from}줄 보기`} onShow={show("above")} />}
      <CodeLines name={nameOf(place, lines[0]?.numbers ?? [])} last={Math.max(hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines) - 1} linesRef={block}>
        {lines.map((line, i) => <CodeLine key={from + i} {...line} onNext={onNext} />)}
      </CodeLines>
      {below > 0 && <MoreLines label={`${below}줄 더 보기`} missing={outOfViewText(causesBelow, BEFORE)} onShow={show("below")} />}
    </div>
  );
}

export interface DiffViewProps {
  /** The path of the edited file, with the repo in front where it needs one. */
  place: string;
  stepEdit: StepEdit;
  marks: DiffMarks;
  onNext: OnNext;
}

export function DiffView({ place, stepEdit: { edit, causeLines, main, rest, changeHidden }, marks, onNext }: DiffViewProps) {
  const draw = (hunks: Hunk[]) => hunks.map((hunk, i) => <HunkLines key={i} place={place} hunk={hunk} causeLines={causeLines} marks={marks} onNext={onNext} />);
  const leftOut = outOfViewText(causesLeftOut(edit.hunks ?? [], causeLines), BEFORE);
  return (
    <figure className="code">
      <figcaption><span className="code-name">{place}</span></figcaption>
      {draw(main)}
      {rest.length > 0 && (
        <details className="code-rest">
          <summary>같은 파일의 다른 수정 {rest.length}곳</summary>
          {draw(rest)}
        </details>
      )}
      {edit.noDiff && <p className="code-note">{NO_DIFF_LABELS[edit.noDiff]}</p>}
      {edit.hunks?.length === 0 && <p className="code-note">바뀐 줄이 없음(고쳤다가 되돌림)</p>}
      {edit.omittedLines > 0 && (
        <p className="code-note">
          {edit.omittedLines}줄은 보이지 않음
          {changeHidden && <><br />이 단계에서 바뀐 줄은 지금 보이지 않는 줄에 있음</>}
          {leftOut && <><br />{leftOut}</>}
        </p>
      )}
      {edit.cutLines && <p className="code-note">긴 줄은 500자까지 보임</p>}
      {edit.shellMentionAfterLastEdit && <p className="code-note">이 수정 뒤에 셸 명령이 같은 파일을 다룸</p>}
    </figure>
  );
}
