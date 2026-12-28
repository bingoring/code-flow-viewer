// R202-R209: the progress of one analysis (#/analyses/<runId>). It reads the run and its session through one ReloadQueue
// (R185): everything on opening and on every open of the stream, and what reloadPlanOf says for each event. Ending, it
// stays: it never moves to another screen by itself (R209). The decisions (the steps, the sentences, where the focus goes)
// are pure functions in model.ts and cancel.ts; ProgressScreenView draws them.
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type Ref } from "react";
import type { AnalysisRunDetail, CancelAnalysisResponse, ServerEvent } from "../../shared/api";
import { getJson, isNoSession, requestJson } from "../api";
import { RESUME_NEXT_TEXT } from "../../shared/labels";
import { FailureDetail, FailureReason, hasProbeLink, ProbeLink } from "../Failure";
import { Icon } from "../flow/icons";
import { focusFell } from "../focusLoss";
import { ELAPSED_TICK_MS, NO_SESSION_TEXT } from "../format";
import { Mark } from "../Mark";
import { ReadFailed } from "../ReadFailed";
import { mergeProgressScopes, ReloadQueue, reloadPlanOf, serverEventOf, type ProgressScope } from "../reload";
import { documentTitleOf } from "../route";
import { useReread, useServerEvent } from "../serverEvents";
import { blockerOf, confirmedStepsText, latestVerifiedFlows, markKindOf, resumeOfferedFor, runStateOf } from "../sessions/model";
import { StartConfirm, StartOfScreen, useStartOfScreen } from "../sessions/StartConfirm";
import { confirmKeyOf, confirmSlotReducer, NO_CONFIRM, openConfirmOf, RESUME_BUTTON, type ConfirmSlot, type OpenConfirm } from "../sessions/startConfirmState";
import { CANCEL_CLOSED, cancelAnswerOf, cancelOpen, cancelReducer, type CancelAction, type CancelState } from "./cancel";
import { CancelConfirm } from "./CancelConfirm";
import { applyProgressRead, INITIAL_PROGRESS, readProgress, runsOf, sessionOf, type FlowsLoad, type ListedSession, type ProgressState } from "./data";
import { explainLineOf, STOP_EXPLAIN_BUTTON, STOP_EXPLAIN_FAILED_TEXT, type ExplainStop } from "./explaining";
import {
  againOfferedFor,
  completedNoteOf,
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
  type FocusTarget,
  type FocusView,
  type WarningBand,
} from "./model";
import { ProgressSteps } from "./ProgressSteps";

/** The base key of this screen's confirms (「다시 분석」, 「이어서 분석」) in its slot (R195, R198, R318). */
const AGAIN = "again";

/** R202-R209: the progress screen of one run. Another run is another screen (its ErrorBoundary key, R173). */
export function ProgressScreen({ runId }: { runId: string }) {
  const [state, setState] = useState<ProgressState>(INITIAL_PROGRESS);
  const [cancel, dispatchCancel] = useReducer(cancelReducer, CANCEL_CLOSED);
  const [again, dispatchAgain] = useReducer(confirmSlotReducer, NO_CONFIRM);
  const [explainStop, setExplainStop] = useState<ExplainStop>("none");
  const start = useStartOfScreen();
  const [now, setNow] = useState(() => Date.now());
  const heading = useRef<HTMLHeadingElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const cancelTitle = useRef<HTMLHeadingElement>(null);
  const cancelTrigger = useRef<HTMLButtonElement>(null);
  const againTrigger = useRef<HTMLButtonElement>(null);
  const resumeTrigger = useRef<HTMLButtonElement>(null);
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

  // R185: every open of the stream reads everything again; each event reads what reloadPlanOf says (this run's events
  // the run, a run starting or ending also the workspace list, the workspace's sessions and runs, and the status).
  useReread(readAll);
  const onEvent = (kind: ServerEvent["kind"]) => (data: unknown) => {
    const e = serverEventOf(kind, data);
    const plan = e && reloadPlanOf("analysis", e, { runId });
    if (plan) queue.request(plan);
  };
  useServerEvent("analysis", onEvent("analysis"));
  useServerEvent("status", onEvent("status"));

  // R173: the h1 takes the focus once the first read is done.
  const loaded = state.load.kind !== "loading";
  const focusedOnce = useRef(false);
  useEffect(() => {
    if (!loaded || focusedOnce.current) return;
    focusedOnce.current = true;
    heading.current?.focus();
  }, [loaded]);

  // R173: the document is named after the session while it is known, and plainly 「분석」 when it is not (any more).
  const title = sessionOf(state)?.title || null;
  useEffect(() => {
    document.title = documentTitleOf({ page: "analysis", runId }, title ?? undefined);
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
  const view: FocusView = { load: state.load.kind, running, cancel, reread: rereadAtOf(state) !== null, again: canAgainOf(state), resume: resumeOf(state) !== null, explaining: isExplaining(state) };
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
  }, [view.load, view.running, view.cancel, view.reread, view.again, view.resume, view.explaining]);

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

  // R469, R486: nothing that is written is lost, so it is not asked about. 409 and 404: it has ended already.
  useEffect(() => {
    if (!view.explaining) setExplainStop("none");
  }, [view.explaining]);
  const stopExplaining = useCallback(() => {
    if (explainStop === "asked") return;
    setExplainStop("asked");
    void requestJson(`/api/analyses/${runId}/explanations/cancel`, { method: "POST" }).then((res) => {
      if (!alive.current) return;
      if (!(res.ok || res.status === 409 || res.status === 404 || isNoSession(res))) setExplainStop("failed");
      readRun();
    });
  }, [explainStop, runId, readRun]);

  const on: ProgressScreenViewProps["on"] = {
    retry: () => {
      // Everything is read again: a run that could not be read anew (its button goes, the h1 takes the focus), or what
      // could not be read beside a shown run, its flows or its workspace (the status sentence takes the focus).
      if (state.load.kind === "failed") setState((before) => (before.load.kind === "failed" ? { ...before, load: { kind: "loading" } } : before));
      readAll();
    },
    cancel: dispatchCancel,
    sendCancel,
    stopExplaining,
    toggleAgain: (resume, open) => dispatchAgain({ type: "toggle", key: confirmKeyOf(AGAIN, resume), open, held: null }),
    againOpened: ({ key }) => dispatchAgain({ type: "opened", key }),
    againBusy: ({ key }, busy, unseen) => dispatchAgain({ type: "busy", key, busy, unseen }),
    againClosed: ({ key, resume }, { returnFocus, reloadList }) => {
      // R195, R228: the button that opened it takes the focus back before the confirm goes. 「이어서 분석」 may be gone by then
      // (another run of the session started meanwhile): the status sentence takes it.
      if (returnFocus) ((resume === null ? againTrigger : resumeTrigger).current ?? status.current)?.focus();
      dispatchAgain({ type: "toggle", key, open: false, held: null });
      if (reloadList) readAll();
    },
    // R198: 409 analysis_running: the status and the workspace's runs name the run in progress.
    running: readAll,
    focusIn: (target) => {
      if (target instanceof Element) lastFocus.current = target;
    },
  };

  return (
    <StartOfScreen value={start}>
      <ProgressScreenView
        state={state}
        cancel={cancel}
        again={again}
        explainStop={explainStop}
        now={now}
        on={on}
        headingRef={heading}
        statusRef={status}
        cancelTitleRef={cancelTitle}
        cancelTriggerRef={cancelTrigger}
        againTriggerRef={againTrigger}
        resumeTriggerRef={resumeTrigger}
      />
    </StartOfScreen>
  );
}

/** R202: 「분석 정보 다시 읽기」 beside a shown run: its flows or its workspace could not be read. */
const rereadAtOf = ({ load, contextFailedAt }: ProgressState): number | null => {
  if (load.kind !== "ok") return null;
  return load.flows.kind === "failed" ? Math.max(load.flows.at, contextFailedAt ?? 0) : contextFailedAt;
};

/**
 * R209, R317: 「다시 분석」 for a failed or cancelled run and for a completed one with no flows to show, once its session is
 * known (the start confirm is named after it).
 */
const canAgainOf = (state: ProgressState): boolean => state.load.kind === "ok" && againOfferedFor(state.load.run) && sessionOf(state) !== null;

/** R317: the run 「이어서 분석」 resumes, or null. It needs no session: the run kept what it read of it. */
const resumeOf = (state: ProgressState): string | null => (state.load.kind === "ok" ? resumeOfferedFor(state.load.run, runsOf(state)?.runs ?? null) : null);

const isExplaining = ({ load }: ProgressState): boolean => load.kind === "ok" && explainLineOf(load.run)?.canStop === true;

export interface ProgressScreenViewProps {
  state: ProgressState;
  cancel: CancelState;
  /** The slot of the confirms of 「다시 분석」 and 「이어서 분석」. */
  again: ConfirmSlot;
  /** Whether the explanations were asked to stop. */
  explainStop: ExplainStop;
  now: number;
  /** The browser's own when absent; tests give one. */
  timeZone?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  statusRef?: Ref<HTMLParagraphElement>;
  cancelTitleRef?: Ref<HTMLHeadingElement>;
  cancelTriggerRef?: Ref<HTMLButtonElement>;
  againTriggerRef?: Ref<HTMLButtonElement>;
  resumeTriggerRef?: Ref<HTMLButtonElement>;
  on: {
    /** 「분석 정보 다시 읽기」. */
    retry(): void;
    /** Opening and closing the cancel confirm. */
    cancel(action: CancelAction): void;
    sendCancel(): void;
    /** 「설명 멈추기」. */
    stopExplaining(): void;
    /** `resume`: the run of 「이어서 분석」, or null for 「다시 분석」. */
    toggleAgain(resume: string | null, open: boolean): void;
    againOpened(confirm: OpenConfirm): void;
    againBusy(confirm: OpenConfirm, busy: boolean, unseen: boolean): void;
    againClosed(confirm: OpenConfirm, how: { returnFocus: boolean; reloadList: boolean }): void;
    /** R198: a start was refused because another run is in progress. */
    running(): void;
    /** An element of the screen took the focus. */
    focusIn(target: EventTarget): void;
  };
}

/** R202-R209: the head, the status sentence (a live region drawn in every state), the body and the facts beside it. */
export function ProgressScreenView(props: ProgressScreenViewProps) {
  const { state, explainStop, timeZone, headingRef, statusRef, on } = props;
  const { load, head } = state;
  const session = sessionOf(state);
  const lead = session !== null && head !== null ? leadText(head.workspace.name, session.startedAt, timeZone) : null;
  const run = load.kind === "ok" ? load.run : null;
  const statusLine = run !== null ? statusTextOf(run) : load.kind === "loading" ? LOADING_TEXT : load.kind === "no_session" ? NO_SESSION_TEXT : "";

  return (
    <main className="screen screen-mid" onFocus={(e) => on.focusIn(e.target)}>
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
                <ReadFailed text={LOAD_FAILED_TEXT} at={load.at} timeZone={timeZone} />
              </p>
              <button type="button" onClick={on.retry}>
                {RETRY_TEXT}
              </button>
            </div>
          )}
          {run !== null && load.kind === "ok" && <RunBody run={run} flows={load.flows} resumable={resumeOf(state) !== null} rereadAt={rereadAtOf(state)} timeZone={timeZone} explainStop={explainStop} onStopExplaining={on.stopExplaining} onRetry={on.retry} />}
        </div>
        {run !== null && <RunAside {...props} run={run} session={session} />}
      </div>
    </main>
  );
}

/**
 * R204-R207, R209: the failure, the copy warning, what could not be read beside the run, then the flows of a completed run
 * (in place of its steps, as the approved design draws it) or the steps, and what the analyzer left.
 */
function RunBody({ run, flows, resumable, rereadAt, timeZone, explainStop, onStopExplaining, onRetry }: { run: AnalysisRunDetail; flows: FlowsLoad; resumable: boolean; rereadAt: number | null; timeZone?: string; explainStop: ExplainStop; onStopExplaining(): void; onRetry(): void }) {
  const steps = stepsOf(run);
  const band = warningBandOf(run);
  const note = completedNoteOf(run);
  // R204: a cancelled run says it in its status sentence alone; its failure code repeats it.
  const failed = run.status === "failed";
  return (
    <>
      {failed && run.failureCode !== null && <FailureReason code={run.failureCode} next={resumable ? RESUME_NEXT_TEXT[run.failureCode] : undefined} />}
      {band !== null && <WarnBand band={band} />}
      {rereadAt !== null && (
        <div className="run-problem">
          <p role="alert" className="problem">
            <ReadFailed text={LOAD_FAILED_TEXT} at={rereadAt} timeZone={timeZone} />
          </p>
          <button className="secondary" type="button" onClick={onRetry}>
            {RETRY_TEXT}
          </button>
        </div>
      )}
      <RunExplained run={run} stop={explainStop} onStop={onStopExplaining} />
      {run.status === "completed" ? (
        // R209: the flows, or why there are none (R192's words); 「다시 분석」 is beside, in the aside.
        note !== null ? <p className="steps-note">{note}</p> : <ResultFlows flows={flows} />
      ) : steps.length > 0 ? (
        <ProgressSteps steps={steps} stoppedWord={stoppedWordOf(run)} />
      ) : (
        <p className="steps-note">{NO_STOPPED_PHASE_TEXT}</p>
      )}
      {failed && <FailureDetail detail={run.failureDetail} />}
    </>
  );
}

/** R486: how far the explanations are, above the flows. Its place is there from the start, so that what comes into it is read. */
function RunExplained({ run, stop, onStop }: { run: AnalysisRunDetail; stop: ExplainStop; onStop(): void }) {
  const line = explainLineOf(run);
  return (
    <div className="run-explained">
      <p role="status">{line?.text}</p>
      {line?.canStop && (
        <button className="secondary" type="button" aria-disabled={stop === "asked" ? "true" : undefined} onClick={onStop}>
          {STOP_EXPLAIN_BUTTON}
        </button>
      )}
      {line?.canStop && stop === "failed" && <p role="alert">{STOP_EXPLAIN_FAILED_TEXT}</p>}
    </div>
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
function ResultFlows({ flows }: { flows: FlowsLoad }) {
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
function RunAside(props: ProgressScreenViewProps & { run: AnalysisRunDetail; session: ListedSession | null }) {
  const { run, session, state, cancel, again, now, timeZone, cancelTitleRef, cancelTriggerRef, againTriggerRef, resumeTriggerRef, on } = props;
  const running = isRunningStatus(run.status);
  const confirmOpen = running && cancelOpen(cancel);
  const canAgain = canAgainOf(state);
  const resumable = resumeOf(state);
  const open = openConfirmOf(again.key, AGAIN);
  const resuming = open?.resume ?? null;
  // The confirm of a resume stays with its run in the key, whatever a read says meanwhile; the one of a new analysis goes
  // with the session it is named after.
  const shown = open !== null && (resuming !== null || canAgain) ? open : null;
  const againOpen = shown !== null;
  // R325: while the confirm sends, neither button can open or close one: they say so and keep the focus.
  const sending = again.sending ? "true" : undefined;
  const facts = factsOf(run, { now, timeZone });
  const runs = runsOf(state);
  const actions = [
    running && cancel.kind !== "answered" && (
      <button key="cancel" className="secondary" type="button" aria-expanded={confirmOpen} aria-disabled={cancel.kind === "sending" ? "true" : undefined} ref={cancelTriggerRef} onClick={() => on.cancel({ type: confirmOpen ? "close" : "open" })}>
        분석 취소
      </button>
    ),
    resumable !== null && (
      <button key="resume" type="button" aria-expanded={resuming === resumable} aria-disabled={sending} ref={resumeTriggerRef} onClick={() => on.toggleAgain(resumable, resuming !== resumable)}>
        {RESUME_BUTTON}
      </button>
    ),
    canAgain && (
      <button
        key="again"
        className={resumable !== null ? "secondary" : undefined}
        type="button"
        aria-expanded={againOpen && resuming === null}
        aria-disabled={sending}
        ref={againTriggerRef}
        onClick={() => on.toggleAgain(null, !(againOpen && resuming === null))}
      >
        다시 분석
      </button>
    ),
    run.status === "failed" && run.failureCode !== null && hasProbeLink(run.failureCode) && <ProbeLink key="probe" code={run.failureCode} />,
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
      {confirmOpen && <CancelConfirm state={cancel} completedCalls={run.completedCalls} titleRef={cancelTitleRef} onAction={on.cancel} onSend={on.sendCancel} />}
      {shown !== null && (
        <StartConfirm
          workspaceId={run.workspaceId}
          session={{ id: run.sessionId, title: session?.title ?? null }}
          resume={resuming}
          // R197: the flows a new run replaces, while the session's runs are known.
          previousFlows={runs !== null ? (latestVerifiedFlows(runs)?.count ?? null) : null}
          // R196: with the runs unknown (their read failed), the status alone names a run in progress.
          blockedBy={blockerOf(state.items ?? [], state.status.activeRun)}
          judgeKey={state.status.judgeKey}
          takeFocus={again.takeFocus}
          onOpened={() => on.againOpened(shown)}
          onBusy={(busy, unseen) => on.againBusy(shown, busy, unseen)}
          onClose={(how) => on.againClosed(shown, how)}
          onRestart={canAgain ? () => on.toggleAgain(null, true) : null}
          onRunning={on.running}
        />
      )}
    </aside>
  );
}
