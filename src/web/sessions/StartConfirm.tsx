// R195-R198, R318-R320: the confirm of a new analysis or of a resume, inside a session row and in the progress screen. The machine and every
// decision it takes (where the focus goes, what an answer does) are in startConfirmState.ts; this file draws it and does
// its requests.
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useReducer, useRef, type FocusEvent, type KeyboardEvent, type Ref } from "react";
import type { AnalysisEstimateResponse, AnalyzerLogin, ResumePreview, ResumePreviewResponse, StartAnalysisResponse } from "../../shared/api";
import { loginText } from "../../shared/labels";
import { requestJson } from "../api";
import { Icon } from "../flow/icons";
import { keptAfterBlur } from "../focusKeeper";
import { focusFell } from "../focusLoss";
import { NO_SESSION_TEXT } from "../format";
import { parseRoute, routeKey } from "../route";
import { useServerEvent } from "../serverEvents";
import type { Blocker } from "./model";
import {
  awaitsEstimate,
  BLOCKED_LEAD,
  blockedText,
  changedFileNames,
  changedFilesText,
  CLOSED,
  confirmFocusLost,
  confirmTitleText,
  ESTIMATE_FAILED_TEXT,
  ESTIMATE_LOADING_TEXT,
  estimateActionOf,
  estimateText,
  escapeAction,
  focusAfter,
  KEPT_TEXT,
  newActivitiesText,
  NOT_FOUND_TEXT,
  openingState,
  overThresholdText,
  previewActionOf,
  readPathOf,
  replaceText,
  RESTART_BUTTON,
  restartOffered,
  RESUME_BUTTON,
  saysKept,
  REFUSED_TEXT,
  resumeText,
  resumeTitleText,
  SEND_FAILED_TEXT,
  sendRequestOf,
  sentActionOf,
  startButtonText,
  startConfirmReducer,
  STARTING_TEXT,
  StartOnItsWay,
  timeText,
  unavailableText,
  type ConfirmView,
  type StartConfirmAction,
  type StartConfirmState,
} from "./startConfirmState";

export interface StartConfirmProps {
  workspaceId: number;
  /** The title is null when the session's file is gone; only a resume can be confirmed then. */
  session: { id: string; title: string | null };
  /** R318: the run to resume, or null for a new analysis. */
  resume: string | null;
  /** latestVerifiedFlows' count: the flows a new analysis replaces (R197), or null. */
  previousFlows: number | null;
  /** R196: the run that blocks a start, as the screen knows it (the merged runs and the status). */
  blockedBy: Blocker | null;
  /** Changes after every read of the status, so that a block is judged again even when blockedBy stays (R196). */
  judgeKey: number;
  /** Opened by its button: the title takes the focus on mounting (not when it mounts again because its row came back). */
  takeFocus: boolean;
  /** The title took the focus. */
  onOpened(): void;
  /** R198, R391: sending started, or its answer came (`unseen`: while this confirm was not drawn). */
  onBusy(busy: boolean, unseen: boolean): void;
  /** The confirm closed. The opener gives the focus back to its button and reads the list again when asked. */
  onClose(how: { returnFocus: boolean; reloadList: boolean }): void;
  /** R319: 「처음부터 분석」 of a resume: its confirm goes and the one of a new analysis opens. null where none can start. */
  onRestart: (() => void) | null;
  /** 409 analysis_running: the screen reads the status and the analyses again (R198). */
  onRunning(): void;
}

/** R391: what the confirms of a screen send. The screen gives its own; without one (a confirm drawn alone) this one does. */
export const StartOfScreen = createContext(new StartOnItsWay());

/** R391: the start of a screen, for StartOfScreen. */
export function useStartOfScreen(): StartOnItsWay {
  const start = useRef<StartOnItsWay | null>(null);
  start.current ??= new StartOnItsWay();
  const own = start.current;
  useEffect(() => {
    own.left = false;
    return () => {
      own.left = true;
    };
  }, [own]);
  return own;
}

/** R173: the screen the address shows now (its route key: another run is another screen). */
const screenNow = (): string => routeKey(parseRoute(location.hash));

/**
 * R195-R198, R318: the confirm of a new analysis or of a resume. Going from one to the other (「처음부터 분석」) is another
 * confirm, which reads its own estimate: nothing the first one showed is left to be sent (decision 1).
 */
export const StartConfirm = (props: StartConfirmProps) => <OpenedConfirm key={props.resume ?? "start"} {...props} />;

/** Opens blocked or reading the estimate; the focus goes to its title. */
function OpenedConfirm(props: StartConfirmProps) {
  const { workspaceId, session, resume, previousFlows, blockedBy, judgeKey, takeFocus, onOpened, onBusy, onClose, onRestart, onRunning } = props;
  const start = useContext(StartOfScreen);
  const reads = readPathOf(workspaceId, session.id, resume);
  const [state, dispatch] = useReducer(startConfirmReducer, blockedBy, (blocker) => openingState(blocker, start, reads, takeFocus));
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(state);
  // R228: the element of the confirm that has the focus, or had it when a step took it away (confirmFocusLost). One the
  // user left for another place while it is still drawn is forgotten (keptAfterBlur).
  const lastFocus = useRef<{ el: HTMLElement } | null>(null);
  const onFocus = useCallback((e: FocusEvent<HTMLElement>) => {
    lastFocus.current = { el: e.target };
  }, []);
  const onBlur = useCallback((e: FocusEvent<HTMLElement>) => {
    const el = e.target;
    // Once the blur settles: some browsers blur a control as it is taken away, which is connected until then.
    queueMicrotask(() => {
      lastFocus.current = keptAfterBlur(lastFocus.current, el, document.activeElement);
    });
  }, []);

  // R391: drawn (again): it takes the answer of its start, or says how that ended.
  useEffect(() => {
    const gone = start.show(reads, dispatch, takeFocus);
    // The model may have changed while it was not drawn (R197).
    if (!takeFocus && resume === null) dispatch({ type: "refresh" });
    return gone;
  }, [start]);

  // R195, R228: opened by its button, the focus goes to the title (it is there in every state).
  useLayoutEffect(() => {
    if (!takeFocus) return;
    if (focusAfter(CLOSED, shown.current, false) === "title") title.current?.focus();
    onOpened();
    // Only on mounting: a confirm that mounts again later was not opened by the user.
  }, []);

  // R195, R228: a step that took away the control of the confirm that had the focus gives the focus to the title.
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = state;
    if (before !== state && focusAfter(before, state, confirmFocusLost(lastFocus.current?.el ?? null, focusFell())) === "title") title.current?.focus();
  }, [state]);

  // R196: judged again whenever the screen's knowledge changes: after a status read (judgeKey) or another blocker.
  useEffect(() => dispatch({ type: "judge", blocker: blockedBy }), [blockedBy?.runId, blockedBy?.title, judgeKey]);

  // R197: reads the estimate when the machine waits for one; an answer nobody waits for any more is dropped.
  const waiting = awaitsEstimate(state);
  useEffect(() => {
    if (!waiting) return;
    let live = true;
    const read = resume === null ? requestJson<AnalysisEstimateResponse>(reads).then(estimateActionOf) : requestJson<ResumePreviewResponse>(reads).then(previewActionOf);
    void read.then((action) => {
      if (live) dispatch(action);
    });
    return () => {
      live = false;
    };
  }, [waiting, reads, resume]);

  // R185, R197: a new model setting: the estimate is read again, what is shown stays meanwhile. A resume keeps the model of
  // its run, so the setting changes nothing there.
  useServerEvent("settings", () => {
    if (resume === null) dispatch({ type: "refresh" });
  });

  const onAction = useCallback(
    (action: StartConfirmAction) => {
      const next = startConfirmReducer(state, action);
      // Closing: the opener moves the focus to its button before this section goes (R195).
      if (next.kind === "closed") onClose({ returnFocus: focusAfter(state, next, false) === "trigger", reloadList: next.reloadList });
      else dispatch(action);
    },
    [state, onClose],
  );

  // Decision 1, R198: only a shown estimate starts, and a second press while sending sends nothing.
  const onStart = useCallback(() => {
    if (start.sending || (state.kind !== "ready" && state.kind !== "send_failed")) return;
    start.begin(reads, state.view);
    onBusy(true, false);
    dispatch({ type: "start" });
    // The screen it is sent from: an answer that comes after the user left it moves nothing (R198).
    const from = screenNow();
    const { path, body } = sendRequestOf(workspaceId, session.id, state.view);
    void requestJson<StartAnalysisResponse>(path, { method: "POST", body }).then((res) => {
      const action = sentActionOf(res);
      // R198, R391: what the answer does does not wait for this confirm to be there (its row may be filtered away, or drawn anew).
      const then = start.end(action, screenNow() !== from);
      onBusy(false, then.waits);
      if (action.type === "sent" && action.outcome.kind === "running") onRunning();
      if (then.navigate !== null) location.hash = then.navigate;
      if (then.close) onClose({ returnFocus: false, reloadList: false });
    });
  }, [start, state, reads, workspaceId, session.id, onBusy, onRunning, onClose]);

  return (
    <StartConfirmView
      state={state}
      titleId={titleId}
      titleRef={title}
      title={resume === null ? confirmTitleText(session.title ?? "") : resumeTitleText(session.title)}
      previousFlows={previousFlows}
      onAction={onAction}
      onStart={onStart}
      onRestart={onRestart}
      onFocus={onFocus}
      onBlur={onBlur}
    />
  );
}

export interface StartConfirmViewProps {
  state: StartConfirmState;
  titleId: string;
  titleRef?: Ref<HTMLHeadingElement>;
  /** The question it asks (confirmTitleText, resumeTitleText). */
  title: string;
  previousFlows: number | null;
  onAction(action: StartConfirmAction): void;
  onStart(): void;
  onRestart: (() => void) | null;
  /** R228: where the focus is in the confirm (confirmFocusLost). */
  onFocus?(e: FocusEvent<HTMLElement>): void;
  onBlur?(e: FocusEvent<HTMLElement>): void;
}

/** R195-R198, R319, R320: one section whose h4 title is the same in every state, so the focus always has a place. */
export function StartConfirmView({ state, titleId, titleRef, title, previousFlows, onAction, onStart, onRestart, onFocus, onBlur }: StartConfirmViewProps) {
  if (state.kind === "closed") return null;
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const action = escapeAction({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode });
    if (action) onAction(action);
  };
  // While sending, 「취소」 cannot close (the run may already start): it says so and keeps its place (R228).
  const busy = state.kind === "sending" || state.kind === "started";
  const cancel = (
    <button className="secondary" type="button" aria-disabled={busy ? "true" : undefined} onClick={() => onAction({ type: "cancel" })}>
      취소
    </button>
  );
  return (
    <section className="confirm" aria-labelledby={titleId} onKeyDown={onKeyDown} onFocus={onFocus} onBlur={onBlur}>
      <h4 id={titleId} tabIndex={-1} ref={titleRef}>
        {title}
      </h4>
      {state.kind === "loading" && (
        <>
          <p>{ESTIMATE_LOADING_TEXT}</p>
          <div className="actions">{cancel}</div>
        </>
      )}
      {state.kind === "blocked" && (
        <>
          <p role={state.refused !== undefined ? "alert" : undefined}>
            <strong>{BLOCKED_LEAD}</strong> {blockedText(state.blocker.title)}
          </p>
          <div className="actions">
            {state.blocker.runId !== null && (
              <a className="button secondary" href={`#/analyses/${state.blocker.runId}`}>
                진행 보기
              </a>
            )}
            <button className="secondary" type="button" onClick={() => onAction({ type: "cancel" })}>
              닫기
            </button>
          </div>
        </>
      )}
      {state.kind === "estimate_failed" && (
        <>
          <p role="alert">{ESTIMATE_FAILED_TEXT}</p>
          <div className="actions">
            <button className="secondary" type="button" onClick={() => onAction({ type: "retry_estimate" })}>
              예상 다시 계산
            </button>
            {cancel}
          </div>
        </>
      )}
      {state.kind === "no_session" && (
        <>
          <p role="alert">{NO_SESSION_TEXT}</p>
          <div className="actions">{cancel}</div>
        </>
      )}
      {state.kind === "not_found" && (
        <>
          <p role="alert">{NOT_FOUND_TEXT[state.error]}</p>
          <div className="actions">
            <button className="secondary" type="button" onClick={() => onAction({ type: "reload_list" })}>
              세션 목록 다시 읽기
            </button>
          </div>
        </>
      )}
      {state.kind === "unavailable" && (
        <>
          <p role="alert">{unavailableText(onRestart !== null)}</p>
          <div className="actions">
            {onRestart !== null && (
              <button type="button" onClick={onRestart}>
                {RESTART_BUTTON}
              </button>
            )}
            {cancel}
          </div>
        </>
      )}
      {(state.kind === "ready" || state.kind === "sending" || state.kind === "send_failed" || state.kind === "started") && (
        <>
          {state.kind === "ready" && state.refused !== undefined && <p role="alert">{REFUSED_TEXT[state.refused]}</p>}
          <WhatItDoes view={state.view} previousFlows={previousFlows} />
          {state.kind === "send_failed" && <p role="alert">{SEND_FAILED_TEXT[state.error]}</p>}
          <div className="actions">
            {busy ? (
              // R198, R228: the button keeps the focus while sending; a press does nothing. Its words say it is busy,
              // so it keeps its colors (data-busy).
              <button type="button" aria-disabled="true" data-busy="true">
                {STARTING_TEXT}
              </button>
            ) : (
              <button type="button" onClick={onStart}>
                {state.view.kind === "start" ? startButtonText(state.view.estimate) : RESUME_BUTTON}
              </button>
            )}
            {onRestart !== null && restartOffered(state.view) && (
              <button className="secondary" type="button" aria-disabled={busy ? "true" : undefined} onClick={busy ? undefined : onRestart}>
                {RESTART_BUTTON}
              </button>
            )}
            {cancel}
          </div>
        </>
      )}
    </section>
  );
}

/** R197, R312, R315, R319: what pressing the button will do: the calls, the time, what it replaces and leaves out, the login. */
function WhatItDoes({ view, previousFlows }: { view: ConfirmView; previousFlows: number | null }) {
  const time = timeText(view);
  return (
    <>
      <p>{view.kind === "start" ? estimateText(view) : resumeText(view.resume)}</p>
      {time !== null && <p>{time}</p>}
      {previousFlows !== null && <p>{replaceText(previousFlows)}</p>}
      {view.kind === "start" && view.estimate.requiresConfirmation && <Warning>{overThresholdText(view.estimate)}</Warning>}
      {saysKept(view) && <p>{KEPT_TEXT}</p>}
      {view.kind === "resume" && <LeftOut resume={view.resume} />}
      {time !== null && <Login login={view.login} />}
    </>
  );
}

/** R319: the later activities a resume leaves out, and the files that changed under the flows it takes over. */
function LeftOut({ resume }: { resume: ResumePreview }) {
  const { names, more } = changedFileNames(resume.changedFiles);
  return (
    <>
      {resume.newActivities > 0 && <Warning>{newActivitiesText(resume.newActivities)}</Warning>}
      {names.length > 0 && (
        <>
          <Warning>{changedFilesText(resume.changedFiles.length)}</Warning>
          <ul className="changed-files">
            {names.map((name) => (
              <li className="mono" key={name}>
                {name}
              </li>
            ))}
            {more !== null && <li>{more}</li>}
          </ul>
        </>
      )}
    </>
  );
}

/** R315: how the analyzer is signed in. Signed out is a warning, never a block. */
function Login({ login }: { login: AnalyzerLogin }) {
  return login.state === "signed_out" ? <Warning>{loginText(login)}</Warning> : <p className="note">{loginText(login)}</p>;
}

function Warning({ children }: { children: string }) {
  return (
    <p className="note-warn">
      <Icon name="warning" />
      {children}
    </p>
  );
}
