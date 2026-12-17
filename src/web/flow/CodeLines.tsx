// The lines of a code block and of a diff (2-5 R160, R161). Code comes from repos and sessions: it is only ever text.
import type { CSSProperties, ReactNode, Ref } from "react";

/** One block of lines up to the number `last`. It scrolls sideways inside, also by keyboard (R164). */
export function CodeLines({ name, last, linesRef, children }: { name: string; last: number; linesRef?: Ref<HTMLPreElement>; children: ReactNode }) {
  const style = { "--digits": String(last).length } as CSSProperties; // the numbers take no more room than they need
  return (
    <pre className="code-lines" role="group" tabIndex={0} aria-label={name} style={style} ref={linesRef}>
      <code>{children}</code>
    </pre>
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
