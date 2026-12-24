// The lines of a code block and of a diff (2-5 R160, R161; 2-8 R249~R251). Code comes from repos and sessions: it is only ever text.
import type { CSSProperties, MouseEvent, ReactNode, Ref } from "react";
import { indentOf, inFileOrder, pressLeadsTo, toneOf, type CodeMark } from "./lineMarks";
import { LineNotes, type OnNext } from "./LineNotes";
import { pressLine } from "./linePress";

/** One block of lines. `last` is the highest number in it or in what belongs to it. It scrolls sideways inside, also by keyboard (R164). */
export function CodeLines({ name, last, linesRef, children }: { name: string; last: number; linesRef?: Ref<HTMLPreElement>; children: ReactNode }) {
  const style = { "--digits": String(last).length } as CSSProperties; // the numbers take no more room than they need
  return (
    <pre className="code-lines" role="group" tabIndex={0} aria-label={name} style={style} ref={linesRef}>
      <code>{children}</code>
    </pre>
  );
}

/** A button for lines that are not shown, with the sentence about cause lines among them (R160, R161). `name`: where the label does not say which lines. */
export function MoreLines({ label, name, missing, onShow }: { label: string; name?: string; missing?: string | null; onShow: () => void }) {
  return (
    <div className="more-lines">
      <button type="button" className="flow-button" aria-label={name} onClick={onShow}>{label}</button>
      {missing && <p>{missing}</p>}
    </div>
  );
}

export interface CodeLineProps {
  className?: string;
  /** Line numbers, one per column; null leaves its place empty. */
  numbers: (number | null)[];
  /** "+" or "-" in a diff, " " in front of a line it kept. Code has none. */
  sign?: string;
  /** Read out in place of the sign, where nothing else tells the line apart. */
  signWord?: string;
  text: string;
  /** What is to be said of this line, in the order it is said in (marksOn). */
  marks?: CodeMark[];
  /** Only a line with a next step needs it. */
  onNext?: OnNext;
}

const nowhere: OnNext = () => {};

export function CodeLine({ className, numbers, sign, signWord, text, marks = [], onNext = nowhere }: CodeLineProps) {
  const tone = toneOf(marks);
  // R251: for the pointer alone. The button below the line is the way for the keyboard and for a screen reader.
  const target = pressLeadsTo(marks);
  const press = target === null ? undefined : (e: MouseEvent) => pressLine(e, () => onNext(target));
  // The notes begin where the code does: behind the numbers, the sign and what the line is indented by.
  const style = marks.length === 0 ? undefined : ({ "--columns": numbers.length, "--sign": sign === undefined ? 0 : 2, "--indent": indentOf(text) } as CSSProperties);
  return (
    <span className={tone ? `line-group is-${tone}` : "line-group"} style={style}>
      <span className={["code-line", className, press && "can-press"].filter(Boolean).join(" ")} onClick={press}>
        {numbers.map((n, i) => <span key={i} className="line-number">{n}</span>)}
        {sign !== undefined && <span className="line-sign">{signWord ? <><span aria-hidden="true">{sign}</span><span className="visually-hidden">{signWord}</span></> : sign}</span>}
        <span className="line-text">{inFileOrder(text)}</span>
      </span>
      {marks.length > 0 && <LineNotes marks={marks} onNext={onNext} />}
    </span>
  );
}
