// R190: one day of the list: a section named by its date head, and the sessions last active that day.
import type { ReactNode } from "react";
import { dayCountText, type DayGroup } from "./model";

/**
 * `children` are the day's SessionRows. The section and the li are the only children the spine's selectors expect. The
 * h2 can take the focus: a row that goes with the control that had it gives the focus to its day (R228, SESSION_AROUND).
 */
export function SessionDay({ group, headingId, children }: { group: DayGroup; headingId: string; children: ReactNode }) {
  return (
    <section className="day" aria-labelledby={headingId}>
      <h2 className="day-head" id={headingId} tabIndex={-1}>
        {group.label} <span className="day-count">{dayCountText(group.total)}</span>
      </h2>
      <ol className="sessions">{children}</ol>
    </section>
  );
}
