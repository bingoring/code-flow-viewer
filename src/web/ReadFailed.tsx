// R323: what every screen says when a read failed: the sentence, and when it was last tried. A read that fails again says
// the same sentence with another time, so the press is seen, and a live region reads it again.
import { formatClockSeconds } from "./format";

/** `at`: when the read failed (JsonOutcome); null when it is not a read that failed that is said (a file that is gone). */
export function ReadFailed({ text, at, timeZone }: { text: string; at: number | null; timeZone?: string }) {
  if (at === null) return text;
  return (
    <>
      {text} <span className="tried">마지막 시도 {formatClockSeconds(at, timeZone)}</span>
    </>
  );
}
