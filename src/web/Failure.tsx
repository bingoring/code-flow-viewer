// R204, R220: what a failure of the analyzer says, in one place for the progress screen and the probe of the settings
// (2-6 task 11). It is keyed by the failure code and the detail the analyzer left, which a run (failureCode,
// failureDetail) and a probe (outcome, detail) both have. The approved design places the parts apart (the band under the
// status, the disclosure after the steps, the link among the actions), so they are three components of this one module.
import type { FailureCode } from "../shared/api";
import { FAILURE_TEXT, PROBE_LINK_CODES } from "../shared/labels";
import { Icon } from "./flow/icons";

/**
 * R204: the problem band: the short sentence in bold, then what to do (none for a cancel). `next` replaces R204's step
 * where another fits: the probe's own (R220, PROBE_NEXT_TEXT), and that of a run that can be resumed (R317, RESUME_NEXT_TEXT).
 */
export function FailureReason({ code, next: own }: { code: FailureCode; next?: string | null }) {
  const { short } = FAILURE_TEXT[code];
  const next = own === undefined ? FAILURE_TEXT[code].next : own;
  return (
    <div className="reason">
      <strong>{short}</strong>
      {next}
    </div>
  );
}

/** R204, R220: what the analyzer left, as text (never markup), in a disclosure; nothing when it left nothing. */
export function FailureDetail({ detail }: { detail: string | null }) {
  if (detail === null || detail === "") return null;
  return (
    <details className="detail">
      <summary>
        분석기가 남긴 내용
        <Icon name="chevron" />
      </summary>
      <pre>{detail}</pre>
    </details>
  );
}

/** R204: the probe can explain the failure: auth_failed, start_check_failed, schema_mismatch, process_exit. */
export const hasProbeLink = (code: FailureCode): boolean => PROBE_LINK_CODES.has(code);

/** R204: the way to the analyzer probe, for the codes the probe can explain. The settings, where the probe is, leave it out. */
export function ProbeLink({ code }: { code: FailureCode }) {
  return hasProbeLink(code) ? <a href="#/settings">설정에서 분석기 점검</a> : null;
}
