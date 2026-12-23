// R220: the analyzer probe. The button keeps its place and the focus while it probes (aria-disabled, never disabled), and
// the result region is there from the start. The result shown is the later of the one this screen received and the
// status's last (another tab may probe too).
import { useRef, useState } from "react";
import type { ProbeResult, StatusResponse } from "../../shared/api";
import { loginText, PROBE_NEXT_TEXT } from "../../shared/labels";
import { requestJson } from "../api";
import { FailureDetail, FailureReason } from "../Failure";
import { Icon } from "../flow/icons";
import { useKeepFocus } from "../focusKeeper";
import { describeProbe } from "../format";
import { MetaRow } from "../MetaRow";
import type { SettingsScope } from "../reload";
import { PROBE_HINT, PROBE_TITLE, probeAnswerOf, probeViewOf, shownProbe, type ProbeNote, type ProbeView } from "./analyzer";
import { scopeOf, type Part } from "./data";
import { useMounted } from "./useMounted";

const STATUS_ONLY = scopeOf({ server: true });

export interface ProbeSectionProps {
  status: Part<StatusResponse>;
  timeZone?: string;
  on: { request(scope: SettingsScope): void; noSession(): void };
}

export function ProbeSection({ status, timeZone, on }: ProbeSectionProps) {
  const [requesting, setRequesting] = useState(false);
  const [received, setReceived] = useState<ProbeResult | null>(null);
  const [note, setNote] = useState<ProbeNote | null>(null);
  const mounted = useMounted();
  const busy = useRef(false);
  const last = status.value?.lastProbe ?? null;
  const shown = useRef<ProbeResult | null>(null);
  shown.current = shownProbe(received, last);

  // The button stays in every state; any other control of the section that goes gives the focus to the heading (R228).
  useKeepFocus();

  const view = probeViewOf({ requesting, running: status.value?.probeRunning ?? false, received, last, note });

  const onProbe = () => {
    if (busy.current || view.busy) return;
    busy.current = true;
    setRequesting(true);
    setNote(null);
    void requestJson<ProbeResult>("/api/analyzer/probe", { method: "POST" }).then((res) => {
      busy.current = false;
      const answer = probeAnswerOf(res);
      if (answer.kind === "no_session") return on.noSession();
      on.request(STATUS_ONLY);
      if (!mounted.current) return;
      setRequesting(false);
      if (answer.kind === "result") setReceived(answer.result);
      else setNote({ text: answer.text, after: shown.current?.finishedAt ?? null });
    });
  };

  return <ProbeSectionView view={view} timeZone={timeZone} onProbe={onProbe} />;
}

export interface ProbeSectionViewProps {
  view: ProbeView;
  timeZone?: string;
  onProbe(): void;
}

export function ProbeSectionView({ view, timeZone, onProbe }: ProbeSectionViewProps) {
  const { result, note } = view;
  return (
    <div className="probe">
      <h3>{PROBE_TITLE}</h3>
      <p className="hint">{PROBE_HINT}</p>
      <div className="actions">
        {/* R228: probing, its words say so (「점검하는 중입니다」) and it keeps its colors. */}
        <button className="secondary" type="button" aria-disabled={view.busy ? "true" : undefined} data-busy={view.busy ? "true" : undefined} onClick={onProbe}>
          {view.buttonText}
        </button>
      </div>
      <div role="status" className="probe-result">
        {note !== null && <p>{note}</p>}
        {note === null && result !== null && result.outcome === "ok" && <Passed result={{ ...result, outcome: "ok" }} timeZone={timeZone} />}
        {note === null && result !== null && result.outcome !== "ok" && (
          // R220: the probe's own next step; the settings are where the probe is, so the way to it is left out.
          <div>
            <FailureReason code={result.outcome} next={PROBE_NEXT_TEXT[result.outcome]} />
            {/* R316: which plan ran out, say. A failed sign-in says it itself, and what the login says may contradict it. */}
            {result.login !== null && result.outcome !== "auth_failed" && <p className="hint">{loginText(result.login)}</p>}
            <FailureDetail detail={result.detail} />
          </div>
        )}
      </div>
    </div>
  );
}

function Passed({ result, timeZone }: { result: ProbeResult & { outcome: "ok" }; timeZone?: string }) {
  const { text, meta } = describeProbe(result, timeZone);
  return (
    <>
      <Icon name="check" />
      <div>
        <p>{text}</p>
        <MetaRow className="probe-meta" items={meta} />
        {result.login !== null && <p className="hint">{loginText(result.login)}</p>}
      </div>
    </>
  );
}
