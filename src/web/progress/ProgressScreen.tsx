// R202-R209: the progress of one analysis (#/analyses/<runId>). It reads the run and its session through one ReloadQueue
// (R185), reads the run again on its own analysis events, and everything again on every open of the stream and on status
// events (a run starting or ending). Ending, it stays: it never moves to another screen by itself (R209). The decisions
// (the steps, the sentences, the cancel confirm, where the focus goes) are pure functions in model.ts; ProgressScreenView
// draws them.
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent, type Ref } from "react";
import type { AnalysisRunDetail, CancelAnalysisResponse } from "../../shared/api";
import { getJson, requestJson } from "../api";
import { FailureDetail, FailureReason, ProbeLink } from "../Failure";
import { Icon } from "../flow/icons";
import { ELAPSED_TICK_MS, NO_SESSION_TEXT } from "../format";
import { Mark } from "../Mark";
import { ReloadQueue, reloadPlanOf, serverEventOf } from "../reload";
import { documentTitleOf } from "../route";
import { useReread, useServerEvent } from "../serverEvents";
import { blockerOf, confirmedStepsText, latestVerifiedFlows, markKindOf, runStateOf, type SessionItem } from "../sessions/model";
import { StartConfirm } from "../sessions/StartConfirm";
import { confirmSlotReducer, NO_CONFIRM, type ConfirmSlot } from "../sessions/startConfirmState";
import { applyProgressRead, INITIAL_PROGRESS, mergeProgressScopes, readProgress, sessionOf, type FlowsLoad, type ProgressScope, type ProgressState } from "./data";
import {
  CANCEL_BODY,
  CANCEL_CLOSED,
  CANCEL_FAILED_TEXT,
  CANCEL_TITLE,
  cancelAnswerOf,
  cancelEscape,
  cancelOpen,
  cancelReducer,
  factsOf,
  focusAfter,
  headingText,
  isRunningStatus,
  leadText,
  LOAD_FAILED_TEXT,
  LOADING_TEXT,
  NO_STOPPED_PHASE_TEXT,
  NOT_FOUND_TEXT,
  RETRY_TEXT,
  statusTextOf,
  stepsOf,
  stoppedWordOf,
  warningBandOf,
  type CancelAction,
  type CancelState,
  type FocusTarget,
  type FocusView,
  type WarningBand,
} from "./model";
import { ProgressSteps } from "./ProgressSteps";

/** The key of this screen's one start confirm (「다시 분석」) in its slot (R195, R198). */
const AGAIN = "again";

/** The focus fell out of everything: the control that had it was taken away (WCAG 2.4.3). */
const focusFell = (): boolean => {
  const active = document.activeElement;
  return active === null || active === document.body || !active.isConnected;
};

/** R202-R209: the progress screen of one run. Another run is another screen (its ErrorBoundary key, R173). */
export function ProgressScreen({ runId }: { runId: string }) {
  const [state, setState] = useState<ProgressState>(INITIAL_PROGRESS);
  const [cancel, dispatchCancel] = useReducer(cancelReducer, CANCEL_CLOSED);
  const [again, dispatchAgain] = useReducer(confirmSlotReducer, NO_CONFIRM);
  const [now, setNow] = useState(() => Date.now());
  const main = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const cancelTitle = useRef<HTMLHeadingElement>(null);
  const cancelTrigger = useRef<HTMLButtonElement>(null);
  const againTrigger = useRef<HTMLButtonElement>(null);
  const alive = useRef(true);
  const cancelSending = useRef(false);
  // The element in the screen that last had the focus: a change that removes it moves the focus (focusAfter).
  const lastFocus = useRef<Element | null>(null);

  // R185: one read at a time; what comes while it reads is merged and read once after it.
  const queue = useMemo(
    () =>
      new ReloadQueue<ProgressScope>(async (scope) => {
        const read = await readProgress(getJson, runId, scope);
        if (!alive.current) return;
        setState((before) => applyProgressRead(before, read));
        setNow(Date.now());
      }, mergeProgressScopes),
    [runId],
  );
  const readAll = useCallback(() => queue.request({ context: true }), [queue]);
  const readRun = useCallback(() => queue.request({ context: false }), [queue]);

  // Arriving from another screen brings no open of the stream, so the screen reads on its own first.
  useEffect(() => {
    alive.current = true;
    readAll();
    return () => {
      alive.current = false;
    };
  }, [readAll]);

  // R185: every open of the stream reads everything again; this run's events read the run; a status event (a run started
  // or ended) reads the status and the workspace's runs again, which an open start confirm judges its block by (R196).
  useReread(readAll);
  useServerEvent("analysis", (data) => {
    const e = serverEventOf("analysis", data);
    if (e && reloadPlanOf("analysis", e, { runId })?.run) readRun();
  });
  useServerEvent("status", readAll);

  // R173: the h1 takes the focus once the first read is done.
  const loaded = state.load.kind !== "loading";
  const focusedOnce = useRef(false);
  useEffect(() => {
    if (!loaded || focusedOnce.current) return;
    focusedOnce.current = true;
    heading.current?.focus();
  }, [loaded]);

  // R173: the document is named after the session once it is known. The App names it 「분석 - …」 before; it runs its
  // effect only when the screen changes, which draws this screen anew, so it never covers this one.
  const title = sessionOf(state)?.title || null;
  useEffect(() => {
    if (title !== null) document.title = documentTitleOf({ page: "analysis", runId }, title);
  }, [runId, title]);

  // R208, R230: the time gone by, computed again every 30 s while the run runs (outside the live region).
  const running = state.load.kind === "ok" && isRunningStatus(state.load.run.status);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS);
    return () => clearInterval(timer);
  }, [running]);

  // R209, R228, WCAG 2.4.3: after every change of what the screen shows, the focus goes where focusAfter says: to the
  // cancel confirm's title when it opens, back to 「분석 취소」 when the user closes it, and to an element that stays when
  // the change took away the control that had it (only then, so a focus the user put elsewhere stays there).
  const flowsFailed = state.load.kind === "ok" && state.load.flows.kind === "failed";
  const view: FocusView = { load: state.load.kind, running, cancel, flowsFailed };
  const shownView = useRef(view);
  useLayoutEffect(() => {
    const before = shownView.current;
    shownView.current = view;
    const last = lastFocus.current;
    const lost = last !== null && !last.isConnected && focusFell();
    const target = focusAfter(before, view, lost);
    const to: Record<FocusTarget, HTMLElement | null> = { heading: heading.current, status: status.current, cancel_title: cancelTitle.current, cancel_trigger: cancelTrigger.current };
    if (target !== null) to[target]?.focus();
    // The view's parts are its identity: a new object with the same parts is no change.
  }, [view.load, view.running, view.cancel, view.flowsFailed]);

  // R209: the cancel. Its answer, when the user is still here, reads the run again; one that comes after the user left
  // moves no focus and reads nothing.
  const sendCancel = useCallback(() => {
    if (cancelSending.current || (cancel.kind !== "open" && cancel.kind !== "failed")) return;
    cancelSending.current = true;
    dispatchCancel({ type: "send" });
    void requestJson<CancelAnalysisResponse>(`/api/analyses/${runId}/cancel`, { method: "POST" }).then((res) => {
      cancelSending.current = false;
      if (!alive.current) return;
      const answer = cancelAnswerOf(res);
      dispatchCancel(answer);
      if (answer.outcome === "reread") readRun();
    });
  }, [cancel.kind, runId, readRun]);

  const on: ProgressScreenViewProps["on"] = {
    retry: () => {
      // A run that could not be read is read anew (its button goes, the h1 takes the focus); flows that could not be read
      // are read with the run.
      if (state.load.kind === "failed") {
        setState((before) => (before.load.kind === "failed" ? { ...before, load: { kind: "loading" } } : before));
        readAll();
      } else readRun();
    },
    cancel: dispatchCancel,
    sendCancel,
    toggleAgain: (open) => dispatchAgain({ type: "toggle", key: AGAIN, open }),
    againOpened: () => dispatchAgain({ type: "opened", key: AGAIN }),
    againBusy: (busy) => dispatchAgain({ type: "busy", key: AGAIN, busy }),
    againClosed: ({ returnFocus, reloadList }) => {
      // R195: the button that opened it takes the focus back before the confirm goes.
      if (returnFocus) againTrigger.current?.focus();
      dispatchAgain({ type: "toggle", key: AGAIN, open: false });
      if (reloadList) readAll();
    },
    // R198: 409 analysis_running: the status and the workspace's runs name the run in progress.
    running: readAll,
    focusIn: (target) => {
      if (target instanceof Element) lastFocus.current = target;
    },
  };

  return (
    <ProgressScreenView
      state={state}
      cancel={cancel}
      again={again}
      now={now}
      on={on}
      mainRef={main}
      headingRef={heading}
      statusRef={status}
      cancelTitleRef={cancelTitle}
      cancelTriggerRef={cancelTrigger}
      againTriggerRef={againTrigger}
    />
  );
}

export interface ProgressScreenViewProps {
  state: ProgressState;
  cancel: CancelState;
  /** The slot of the start confirm of 「다시 분석」. */
  again: ConfirmSlot;
  now: number;
  /** The browser's own when absent; tests give one. */
  timeZone?: string;
  mainRef?: Ref<HTMLElement>;
  headingRef?: Ref<HTMLHeadingElement>;
  statusRef?: Ref<HTMLParagraphElement>;
  cancelTitleRef?: Ref<HTMLHeadingElement>;
  cancelTriggerRef?: Ref<HTMLButtonElement>;
  againTriggerRef?: Ref<HTMLButtonElement>;
  on: {
    /** 「분석 정보 다시 읽기」. */
    retry(): void;
    /** Opening and closing the cancel confirm. */
    cancel(action: CancelAction): void;
    sendCancel(): void;
    toggleAgain(open: boolean): void;
    againOpened(): void;
    againBusy(busy: boolean): void;
    againClosed(how: { returnFocus: boolean; reloadList: boolean }): void;
    /** R198: a start was refused because another run is in progress. */
    running(): void;
    /** An element of the screen took the focus. */
    focusIn(target: EventTarget): void;
  };
}

/** R202-R209: the head, the status sentence (a live region drawn in every state), the body and the facts beside it. */
export function ProgressScreenView(props: ProgressScreenViewProps) {
  const { state, cancel, again, now, timeZone, mainRef, headingRef, statusRef, on } = props;
  const { load } = state;
  const session = sessionOf(state);
  const lead = session !== null && state.context !== null ? leadText(state.context.workspace.name, session.startedAt, timeZone) : null;
  const run = load.kind === "ok" ? load.run : null;
  const statusLine = run !== null ? statusTextOf(run) : load.kind === "loading" ? LOADING_TEXT : load.kind === "no_session" ? NO_SESSION_TEXT : "";

  return (
    <main className="screen screen-mid" ref={mainRef} onFocus={(e) => on.focusIn(e.target)}>
      <a className="crumb" href="#/">
        세션 목록
      </a>
      <h1 tabIndex={-1} ref={headingRef}>
        {headingText(session?.title ?? null)}
      </h1>
      {lead !== null && <p className="lead">{lead}</p>}
      <div className="run">
        <div>
          {/* R203, R228: drawn in every state, so that a change of its sentence is read; R209: it takes the focus after a cancel. */}
          <p className={run?.status === "failed" ? "run-status is-problem" : "run-status"} role="status" tabIndex={-1} ref={statusRef}>
            {run !== null && <Mark kind={markKindOf(runStateOf(run))} />}
            {statusLine}
          </p>
          {load.kind === "not_found" && (
            <div className="run-problem">
              <p role="alert">{NOT_FOUND_TEXT}</p>
              <a href="#/">세션 목록으로</a>
            </div>
          )}
          {load.kind === "failed" && (
            <div className="run-problem">
              <p role="alert" className="problem">
                {LOAD_FAILED_TEXT}
              </p>
              <button type="button" onClick={on.retry}>
                {RETRY_TEXT}
              </button>
            </div>
          )}
          {run !== null && load.kind === "ok" && <RunBody run={run} flows={load.flows} onRetry={on.retry} />}
        </div>
        {run !== null && <RunAside {...props} run={run} session={session} />}
      </div>
    </main>
  );
}

/** R204-R207, R209: the failure, the copy warning, the flows of a completed run, the steps and what the analyzer left. */
function RunBody({ run, flows, onRetry }: { run: AnalysisRunDetail; flows: FlowsLoad; onRetry(): void }) {
  const steps = stepsOf(run);
  const band = warningBandOf(run);
  // R204: a cancelled run says it in its status sentence alone; its failure code repeats it.
  const failed = run.status === "failed";
  return (
    <>
      {failed && run.failureCode !== null && <FailureReason code={run.failureCode} />}
      {band !== null && <WarnBand band={band} />}
      {run.status === "completed" && <ResultFlows flows={flows} onRetry={onRetry} />}
      {steps.length > 0 ? <ProgressSteps steps={steps} stoppedWord={stoppedWordOf(run)} /> : <p className="steps-note">{NO_STOPPED_PHASE_TEXT}</p>}
      {failed && <FailureDetail detail={run.failureDetail} />}
    </>
  );
}

/** R207: the warning band: one warning as the approved design draws it; the current code and a list otherwise. */
function WarnBand({ band }: { band: WarningBand }) {
  if (band.lead === null && band.items.length === 1) {
    return (
      <p className="warn-band">
        <Icon name="warning" />
        {band.items[0]}
      </p>
    );
  }
  return (
    <div className="warn-band">
      <Icon name="warning" />
      <div>
        {band.lead !== null && (
          <p>
            <strong>{band.lead.strong}</strong> {band.lead.text}
          </p>
        )}
        {band.items.length > 0 && (
          <ul>
            {band.items.map((text, i) => (
              <li key={i}>{text}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** R209: the flows a completed run found, each with its verified steps. */
function ResultFlows({ flows, onRetry }: { flows: FlowsLoad; onRetry(): void }) {
  if (flows.kind === "failed") {
    return (
      <div className="run-problem">
        <p role="alert" className="problem">
          {LOAD_FAILED_TEXT}
        </p>
        <button className="secondary" type="button" onClick={onRetry}>
          {RETRY_TEXT}
        </button>
      </div>
    );
  }
  if (flows.kind !== "ok" || flows.flows.length === 0) return null;
  return (
    <ul className="result-flows">
      {flows.flows.map((flow) => (
        <li key={flow.id}>
          <a href={`#/flows/${flow.id}`}>{flow.title}</a>
          <span className="confirmed">{confirmedStepsText(flow)}</span>
        </li>
      ))}
    </ul>
  );
}

/** R208, R209: the facts, what can be done now, and the confirm it opens, right under the button that opened it. */
function RunAside(props: ProgressScreenViewProps & { run: AnalysisRunDetail; session: SessionItem | null }) {
  const { run, session, state, cancel, again, now, timeZone, cancelTitleRef, cancelTriggerRef, againTriggerRef, on } = props;
  const running = isRunningStatus(run.status);
  const confirmOpen = running && cancelOpen(cancel);
  // R209: 「다시 분석」 for a failed run, once its session is known (the confirm is named after it).
  const canAgain = run.status === "failed" && session !== null && state.context !== null;
  const againOpen = canAgain && again.key === AGAIN;
  const facts = factsOf(run, { now, timeZone });
  const actions = [
    running && cancel.kind !== "answered" && (
      <button key="cancel" className="secondary" type="button" aria-expanded={confirmOpen} ref={cancelTriggerRef} onClick={() => on.cancel({ type: confirmOpen ? "close" : "open" })}>
        분석 취소
      </button>
    ),
    canAgain && (
      <button key="again" type="button" aria-expanded={againOpen} ref={againTriggerRef} onClick={() => on.toggleAgain(!againOpen)}>
        다시 분석
      </button>
    ),
    run.status === "failed" && run.failureCode !== null && <ProbeLink key="probe" code={run.failureCode} />,
    run.status === "completed" && (
      <a key="sessions" href="#/">
        세션 목록으로
      </a>
    ),
  ].filter(Boolean);

  return (
    <aside className="run-aside" aria-label="분석 정보">
      <dl className="facts">
        {facts.map((f) => (
          <div key={f.term}>
            <dt>{f.term}</dt>
            <dd className={f.mono ? "mono" : undefined}>{f.value}</dd>
          </div>
        ))}
      </dl>
      {actions.length > 0 && <div className="actions">{actions}</div>}
      {confirmOpen && <CancelConfirm state={cancel} titleRef={cancelTitleRef} onAction={on.cancel} onSend={on.sendCancel} />}
      {againOpen && session !== null && state.context !== null && (
        <StartConfirm
          workspaceId={run.workspaceId}
          session={{ id: session.id, title: session.title }}
          previousFlows={latestVerifiedFlows(session)?.count ?? null}
          blockedBy={blockerOf(state.context.items, state.status.activeRun)}
          judgeKey={state.status.judgeKey}
          takeFocus={again.takeFocus}
          onOpened={on.againOpened}
          onBusy={on.againBusy}
          onClose={on.againClosed}
          onRunning={on.running}
        />
      )}
    </aside>
  );
}

/** R209, R228: the cancel confirm: its h4 title takes the focus; Escape and 「계속 분석」 close it, but not while it sends. */
function CancelConfirm({ state, titleRef, onAction, onSend }: { state: CancelState; titleRef?: Ref<HTMLHeadingElement>; onAction(a: CancelAction): void; onSend(): void }) {
  const titleId = useId();
  const sending = state.kind === "sending";
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const action = cancelEscape({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode });
    if (action) onAction(action);
  };
  return (
    <section className="confirm" aria-labelledby={titleId} onKeyDown={onKeyDown}>
      <h4 id={titleId} tabIndex={-1} ref={titleRef}>
        {CANCEL_TITLE}
      </h4>
      <p>{CANCEL_BODY}</p>
      {state.kind === "failed" && <p role="alert">{CANCEL_FAILED_TEXT}</p>}
      <div className="actions">
        {/* R228: sending, both keep their place and the focus; a press does nothing. */}
        <button className="danger" type="button" aria-disabled={sending ? "true" : undefined} onClick={sending ? undefined : onSend}>
          분석 취소
        </button>
        <button className="secondary" type="button" aria-disabled={sending ? "true" : undefined} onClick={() => onAction({ type: "close" })}>
          계속 분석
        </button>
      </div>
    </section>
  );
}
