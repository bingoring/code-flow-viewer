// One file edit of the session as a diff (2-5 R160).
import { useRef, useState } from "react";
import type { FlowEdit, Hunk } from "../../shared/api";
import { causesLeftOut, hunkWindow, numbersBefore, outOfViewText } from "./causeLines";
import { CodeLine, CodeLines, MoreLines, type CodeLineProps } from "./CodeLines";
import type { StepEdit } from "./edits";

const NO_DIFF_LABELS: Record<NonNullable<FlowEdit["noDiff"]>, string> = {
  other_tool: "셸 명령이나 다른 도구로 고친 파일: diff 없음",
  unknown_content: "수정 전이나 뒤의 내용을 몰라 diff를 만들지 못함",
  timed_out: "파일이 커서 diff를 만들지 못함",
};

/** In front of line numbers that are those before the edit. */
const BEFORE = "수정 전 ";

/** The lines of a hunk with their numbers before and after the edit. */
function linesOf(hunk: Hunk, causeLines: number[]): CodeLineProps[] {
  const before = numbersBefore(hunk);
  let after = hunk.newStart;
  return hunk.lines.map((line, i) => {
    const sign = line.slice(0, 1);
    const old = before[i]!;
    const isCause = old !== null && causeLines.includes(old);
    const classes = [sign === "+" && "is-add", sign === "-" && "is-del", isCause && "is-cause"].filter(Boolean).join(" ");
    return { className: classes, numbers: [old, sign === "-" ? null : after++], sign, text: line.slice(1), label: isCause ? "원인" : undefined };
  });
}

function HunkLines({ place, hunk, causeLines }: { place: string; hunk: Hunk; causeLines: number[] }) {
  const [opened, setOpened] = useState({ above: false, below: false });
  const block = useRef<HTMLPreElement>(null);
  const { from, to, causesBelow } = hunkWindow(hunk, causeLines, opened);
  const below = hunk.lines.length - to;
  const lines = linesOf(hunk, causeLines).slice(from, to);
  const show = (side: "above" | "below") => (): void => {
    // The button disappears; keep keyboard focus on an element that stays.
    block.current?.focus({ preventScroll: true });
    setOpened((o) => ({ ...o, [side]: true }));
  };
  return (
    <div className="hunk">
      {from > 0 && <MoreLines label={`앞의 ${from}줄 보기`} onShow={show("above")} />}
      <CodeLines name={`${place} diff, ${lines[0]?.numbers.find((n) => n !== null)}번 줄부터`} last={Math.max(hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines) - 1} linesRef={block}>
        {lines.map((line, i) => <CodeLine key={from + i} {...line} />)}
      </CodeLines>
      {below > 0 && <MoreLines label={`${below}줄 더 보기`} missing={outOfViewText(causesBelow, BEFORE)} onShow={show("below")} />}
    </div>
  );
}

/** `place`: the path of the edited file, with the repo in front where it needs one. */
export function DiffView({ place, stepEdit: { edit, causeLines, main, rest } }: { place: string; stepEdit: StepEdit }) {
  const draw = (hunks: Hunk[]) => hunks.map((hunk, i) => <HunkLines key={i} place={place} hunk={hunk} causeLines={causeLines} />);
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
      {edit.omittedLines > 0 && <p className="code-note">{edit.omittedLines}줄은 보이지 않음{leftOut && <><br />{leftOut}</>}</p>}
      {edit.cutLines && <p className="code-note">긴 줄은 500자까지 보임</p>}
      {edit.shellMentionAfterLastEdit && <p className="code-note">이 수정 뒤에 셸 명령이 같은 파일을 다룸</p>}
    </figure>
  );
}
