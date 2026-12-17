// One file edit of the session as a diff (2-5 R160).
import { useRef, useState } from "react";
import type { FlowEdit, Hunk } from "../../shared/api";
import { CodeLine, CodeLines, type CodeLineProps } from "./CodeLines";
import type { StepEdit } from "./edits";

/** A hunk shows this many lines until the rest is asked for. */
const HUNK_LINES = 80;

const NO_DIFF_LABELS: Record<NonNullable<FlowEdit["noDiff"]>, string> = {
  other_tool: "셸 명령이나 다른 도구로 고친 파일: diff 없음",
  unknown_content: "수정 전이나 뒤의 내용을 몰라 diff를 만들지 못함",
  timed_out: "파일이 커서 diff를 만들지 못함",
};

/** The lines of a hunk with their numbers before and after the edit. A cause names a line by its number before it. */
function linesOf(hunk: Hunk, causeLines: number[]): CodeLineProps[] {
  let before = hunk.oldStart;
  let after = hunk.newStart;
  return hunk.lines.map((line) => {
    const sign = line.slice(0, 1);
    const text = line.slice(1);
    if (sign === "+") return { className: "is-add", numbers: [null, after++], sign, text };
    const isCause = causeLines.includes(before);
    const classes = [sign === "-" && "is-del", isCause && "is-cause"].filter(Boolean).join(" ");
    return { className: classes, numbers: [before++, sign === "-" ? null : after++], sign, text, label: isCause ? "원인" : undefined };
  });
}

function HunkLines({ place, hunk, causeLines }: { place: string; hunk: Hunk; causeLines: number[] }) {
  const [open, setOpen] = useState(false);
  const block = useRef<HTMLPreElement>(null);
  const lines = linesOf(hunk, causeLines);
  const hidden = open ? 0 : lines.length - HUNK_LINES;
  const first = hunk.oldLines > 0 ? hunk.oldStart : hunk.newStart;
  return (
    <>
      <CodeLines name={`${place} diff, ${first}번 줄부터`} last={Math.max(hunk.oldStart + hunk.oldLines, hunk.newStart + hunk.newLines) - 1} linesRef={block}>
        {lines.slice(0, open ? undefined : HUNK_LINES).map((line, i) => <CodeLine key={i} {...line} />)}
      </CodeLines>
      {hidden > 0 && (
        <button
          type="button"
          className="flow-button"
          onClick={() => {
            // The button disappears; keep keyboard focus on an element that stays.
            block.current?.focus({ preventScroll: true });
            setOpen(true);
          }}
        >
          {hidden}줄 더 보기
        </button>
      )}
    </>
  );
}

/** `place`: the path of the edited file, with the repo in front where it needs one. */
export function DiffView({ place, stepEdit: { edit, causeLines, main, rest } }: { place: string; stepEdit: StepEdit }) {
  const draw = (hunks: Hunk[]) => hunks.map((hunk, i) => <HunkLines key={i} place={place} hunk={hunk} causeLines={causeLines} />);
  return (
    <figure className="code">
      <figcaption>{place}</figcaption>
      {draw(main)}
      {rest.length > 0 && (
        <details className="code-rest">
          <summary>같은 파일의 다른 수정 {rest.length}곳</summary>
          {draw(rest)}
        </details>
      )}
      {edit.noDiff && <p className="code-note">{NO_DIFF_LABELS[edit.noDiff]}</p>}
      {edit.hunks?.length === 0 && <p className="code-note">바뀐 줄이 없음(고쳤다가 되돌림)</p>}
      {edit.omittedLines > 0 && <p className="code-note">{edit.omittedLines}줄은 보이지 않음</p>}
      {edit.cutLines && <p className="code-note">긴 줄은 500자까지 보임</p>}
      {edit.shellMentionAfterLastEdit && <p className="code-note">이 수정 뒤에 셸 명령이 같은 파일을 다룸</p>}
    </figure>
  );
}
