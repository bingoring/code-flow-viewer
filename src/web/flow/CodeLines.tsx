// The lines of a code block and of a diff (2-5 R160, R161). Code comes from repos and sessions: it is only ever text.
import type { CSSProperties, ReactNode, Ref } from "react";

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
  text: string;
  /** Why the line stands out, in words. It stays in view when the line is scrolled. */
  label?: string;
}

export function CodeLine({ className, numbers, sign, text, label }: CodeLineProps) {
  return (
    <span className={["code-line", className].filter(Boolean).join(" ")}>
      {numbers.map((n, i) => <span key={i} className="line-number">{n}</span>)}
      {sign !== undefined && <span className="line-sign">{sign}</span>}
      <span className="line-text">{text}</span>
      {label && <span className="line-label">{label}</span>}
    </span>
  );
}
