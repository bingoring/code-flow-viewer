// R194: the band of the run in progress, above the list (also when the filters hide its session).
import { Mark } from "../Mark";
import { MetaRow } from "../MetaRow";
import { PHASE_SHORT, isRunningStatus } from "../progress/model";
import { bandTitleText, callsText, type RunningSession } from "./model";

/**
 * The live region is always there, empty without a run, so that only a change of the step is read; the calls and the link
 * are outside it. Without a run the band itself does not show.
 */
export function RunningBand({ running }: { running: RunningSession | null }) {
  const calls = running && callsText(running.run);
  return (
    <div className={running ? "run-band" : undefined}>
      {running && <Mark kind="run" />}
      <MetaRow
        role="status"
        className="band-status"
        items={running && isRunningStatus(running.run.status) ? [<span className="band-title">{bandTitleText(running.title)}</span>, PHASE_SHORT[running.run.status]] : []}
      />
      {calls && <span className="calls">{calls}</span>}
      {running && <a href={`#/analyses/${running.run.id}`}>진행 보기</a>}
    </div>
  );
}
