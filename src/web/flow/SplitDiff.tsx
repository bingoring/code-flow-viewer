// A hunk with the lines before the edit at the left and those after it at the right (2-8 R255).
import type { CSSProperties, ReactNode, Ref } from "react";
import { CodeLine } from "./CodeLines";
import { marksOn, type CodeMark, type DiffMarks } from "./lineMarks";
import type { OnNext } from "./LineNotes";
import type { SplitCell, SplitRow } from "./splitRows";

interface SideProps {
  cell: SplitCell | null;
  changed: boolean;
  marks: CodeMark[];
  onNext: OnNext;
}

/** Which side a line is on tells a table with its heads; that it is no longer there, or new, only the sign and the color tell. */
function Side({ cell, changed, marks, onNext, sign, word, tone }: SideProps & { sign: string; word: string; tone: string }) {
  if (!cell) return <td className="is-none" />;
  return (
    <td className={changed ? tone : undefined}>
      <CodeLine className={changed ? tone : undefined} numbers={[cell.n]} sign={changed ? sign : " "} signWord={changed ? word : undefined} text={cell.text} marks={marksOn(marks, cell.n)} onNext={onNext} />
    </td>
  );
}

export interface SplitDiffProps {
  name: string;
  rows: SplitRow[];
  /** The highest line number of the hunk. */
  last: number;
  marks: DiffMarks;
  onNext: OnNext;
  /** The first hunk of a file shows the heads for all of them. */
  first: boolean;
  /** What stands for the lines that are not shown. */
  above: ReactNode;
  below: ReactNode;
  tableRef: Ref<HTMLTableElement>;
}

export function SplitDiff({ name, rows, last, marks, onNext, first, above, below, tableRef }: SplitDiffProps) {
  const head = (text: string) => <th scope="col">{first ? text : <span className="visually-hidden">{text}</span>}</th>;
  return (
    <table className="split" aria-label={name} tabIndex={-1} style={{ "--digits": String(last).length } as CSSProperties} ref={tableRef}>
      <thead><tr>{head("수정 전")}{head("수정 뒤")}</tr></thead>
      <tbody>
        {above && <tr><td colSpan={2}>{above}</td></tr>}
        {rows.map(({ before, after, changed }) => (
          <tr key={`${before?.n} ${after?.n}`}>
            <Side cell={before} changed={changed} marks={marks.before} onNext={onNext} sign="-" word="지운 줄 " tone="is-del" />
            <Side cell={after} changed={changed} marks={marks.after} onNext={onNext} sign="+" word="더한 줄 " tone="is-add" />
          </tr>
        ))}
        {below && <tr><td colSpan={2}>{below}</td></tr>}
      </tbody>
    </table>
  );
}
