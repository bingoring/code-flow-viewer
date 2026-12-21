// R195-R198: the start confirm inside a session row (and, from task 10, the progress screen). The machine and every
// decision it takes (where the focus goes, what an answer does) are in startConfirmState.ts; this file draws it and does
// its requests.
import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, type FocusEvent, type KeyboardEvent, type Ref } from "react";
import type { AnalysisEstimateResponse, StartAnalysisResponse } from "../../shared/api";
import { requestJson } from "../api";
import { Icon } from "../flow/icons";
import { keptAfterBlur } from "../focusKeeper";
import { focusFell } from "../focusLoss";
import { NO_SESSION_TEXT } from "../format";
import { parseRoute, routeKey } from "../route";
import { useServerEvent } from "../serverEvents";
import type { Blocker } from "./model";
import {
  afterAnswer,
  awaitsEstimate,
  BLOCKED_LEAD,
  blockedText,
  CLOSED,
  confirmFocusLost,
  confirmTitleText,
  ESTIMATE_FAILED_TEXT,
  ESTIMATE_LOADING_TEXT,
  estimateActionOf,
  estimateText,
  escapeAction,
  focusAfter,
  NOT_FOUND_TEXT,
  overThresholdText,
  replaceText,
  SEND_FAILED_TEXT,
  sentActionOf,
  startButtonText,
  startConfirmReducer,
  STARTING_TEXT,
  startRequestOf,
  type StartConfirmAction,
  type StartConfirmState,
} from "./startConfirmState";

export interface StartConfirmProps {
  workspaceId: number;
  session: { id: string; title: string };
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
  /** R198: sending started or its answer came; while it sends, the list keeps this confirm open. */
  onBusy(busy: boolean): void;
  /** The confirm closed. The opener gives the focus back to its button and reads the list again when asked. */
  onClose(how: { returnFocus: boolean; reloadList: boolean }): void;
  /** 409 analysis_running: the screen reads the status and the analyses again (R198). */
  onRunning(): void;
}

/** R173: the screen the address shows now (its route key: another run is another screen). */
const screenNow = (): string => routeKey(parseRoute(location.hash));

/** R195-R198: opens blocked or reading the estimate; the focus goes to its title. */
export function StartConfirm(props: StartConfirmProps) {
  const { workspaceId, session, previousFlows, blockedBy, judgeKey, takeFocus, onOpened, onBusy, onClose, onRunning } = props;
  const [state, dispatch] = useReducer(startConfirmReducer, blockedBy, (blocker) => startConfirmReducer(CLOSED, { type: "open", blocker }));
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const sending = useRef(false);
  const mounted = useRef(false);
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

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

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
    void requestJson<AnalysisEstimateResponse>(`/api/workspaces/${workspaceId}/sessions/${session.id}/estimate`).then((res) => {
      if (live) dispatch(estimateActionOf(res));
    });
    return () => {
      live = false;
    };
  }, [waiting, workspaceId, session.id]);

  // R185, R197: a new model setting: the estimate is read again, what is shown stays meanwhile.
  useServerEvent("settings", () => dispatch({ type: "refresh" }));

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
    if (sending.current || (state.kind !== "ready" && state.kind !== "send_failed")) return;
    sending.current = true;
    onBusy(true);
    dispatch({ type: "start" });
    // The screen it is sent from: an answer that comes after the user left it moves nothing (R198).
    const from = screenNow();
    void requestJson<StartAnalysisResponse>(`/api/workspaces/${workspaceId}/analyses`, { method: "POST", body: startRequestOf(session.id, state.view.estimate) }).then((res) => {
      sending.current = false;
      const action = sentActionOf(res);
      // R198: what the answer does does not wait for this confirm to be there (its row may be filtered away meanwhile).
      const then = afterAnswer(action, mounted.current, screenNow() !== from);
      onBusy(false);
      if (action.type === "sent" && action.outcome.kind === "running") onRunning();
      if (then.navigate !== null) location.hash = then.navigate;
      if (then.close) onClose({ returnFocus: false, reloadList: false });
      else dispatch(action);
    });
  }, [state, workspaceId, session.id, onBusy, onRunning, onClose]);

  return (
    <StartConfirmView
      state={state}
      titleId={titleId}
      titleRef={title}
      title={session.title}
      previousFlows={previousFlows}
      onAction={onAction}
      onStart={onStart}
      onFocus={onFocus}
      onBlur={onBlur}
    />
  );
}

export interface StartConfirmViewProps {
  state: StartConfirmState;
  titleId: string;
  titleRef?: Ref<HTMLHeadingElement>;
  /** The session's title. */
  title: string;
  previousFlows: number | null;
  onAction(action: StartConfirmAction): void;
  onStart(): void;
  /** R228: where the focus is in the confirm (confirmFocusLost). */
  onFocus?(e: FocusEvent<HTMLElement>): void;
  onBlur?(e: FocusEvent<HTMLElement>): void;
}

/** R195-R198: one section whose h4 title is the same in every state, so the focus always has a place. */
export function StartConfirmView({ state, titleId, titleRef, title, previousFlows, onAction, onStart, onFocus, onBlur }: StartConfirmViewProps) {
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
        {confirmTitleText(title)}
      </h4>
      {state.kind === "loading" && (
        <>
          <p>{ESTIMATE_LOADING_TEXT}</p>
          <div className="actions">{cancel}</div>
        </>
      )}
      {state.kind === "blocked" && (
        <>
          <p>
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
      {(state.kind === "ready" || state.kind === "sending" || state.kind === "send_failed" || state.kind === "started") && (
        <>
          <p>{estimateText(state.view)}</p>
          {previousFlows !== null && <p>{replaceText(previousFlows)}</p>}
          {state.view.estimate.requiresConfirmation && (
            <p className="note-warn">
              <Icon name="warning" />
              {overThresholdText(state.view.estimate)}
            </p>
          )}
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
                {startButtonText(state.view.estimate)}
              </button>
            )}
            {cancel}
          </div>
        </>
      )}
    </section>
  );
}
