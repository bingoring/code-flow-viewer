// R205, R206, R233: the steps of an analysis on the same axis and marks as the session list. Each step's state is said in
// words beside its mark (the mark is decoration): off the screen for done, current and waiting, on it for the stopped one.
import { Mark, type MarkKind } from "../Mark";
import { STEP_LABELS, STEP_STATE_WORDS, type StepState, type StepView } from "./model";

/** The class of each state (screens.css; the stopped step is drawn as failed). */
const STEP_CLASS: Record<StepState, string> = { done: "done", current: "current", waiting: "waiting", stopped: "failed" };
/** R233: done is filled with a check, current half filled, waiting empty, stopped the problem mark. */
const STEP_MARK: Record<StepState, MarkKind> = { done: "done", current: "run", waiting: "none", stopped: "fail" };

/** `stoppedWord`: 「멈춤」 or 「취소됨」 (stoppedWordOf). */
export function ProgressSteps({ steps, stoppedWord }: { steps: StepView[]; stoppedWord: string }) {
  return (
    <ol className="steps">
      {steps.map((step) => (
        <li key={step.name} className={STEP_CLASS[step.state]} aria-current={step.state === "current" ? "step" : undefined}>
          <Mark kind={STEP_MARK[step.state]} />
          <span className="step-name">
            {STEP_LABELS[step.name]}
            {step.state === "stopped" ? ` (${stoppedWord})` : <span className="visually-hidden"> ({STEP_STATE_WORDS[step.state]})</span>}
          </span>
          {step.detail !== null && <p className="step-detail">{step.detail}</p>}
          {step.progress !== null && (
            <progress max={step.progress.max} value={step.progress.value} aria-label="코드 분석 진행">
              {step.progress.value}/{step.progress.max}
            </progress>
          )}
        </li>
      ))}
    </ol>
  );
}
