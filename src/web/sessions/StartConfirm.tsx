// R195-R198: the start confirm inside a session row (and, from task 10, the progress screen). The machine is in
// startConfirm.ts; this file only draws it and does its requests.
import { useCallback, useEffect, useId, useReducer, useRef, type KeyboardEvent, type Ref } from "react";
import type { AnalysisEstimateResponse, StartAnalysisResponse } from "../../shared/api";
import { requestJson } from "../api";
import { Icon } from "../flow/icons";
import { useServerEvent } from "../serverEvents";
import type { Blocker } from "./model";
import {
  awaitsEstimate,
  BLOCKED_LEAD,
  blockedText,
  CLOSED,
  confirmTitleText,
  ESTIMATE_FAILED_TEXT,
  ESTIMATE_LOADING_TEXT,
  estimateActionOf,
  estimateText,
  escapeAction,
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
  /** The confirm closed. The opener gives the focus back to its button and reads the list again when asked. */
  onClose(how: { returnFocus: boolean; reloadList: boolean }): void;
  /** 409 analysis_running: the screen reads the status and the analyses again (R198). */
  onRunning(): void;
}

/** R195-R198: opens blocked or reading the estimate; the focus goes to its title. */
export function StartConfirm({ workspaceId, session, previousFlows, blockedBy, judgeKey, onClose, onRunning }: StartConfirmProps) {
  const [state, dispatch] = useReducer(startConfirmReducer, blockedBy, (blocker) => startConfirmReducer(CLOSED, { type: "open", blocker }));
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const sending = useRef(false);

  // R195, R228: opened, the focus goes to the title (it is there in every state).
  useEffect(() => title.current?.focus(), []);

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

  // R198: 202 goes to the progress of the new run (its h1 takes the focus, R173).
  useEffect(() => {
    if (state.kind === "started") location.hash = `#/analyses/${state.runId}`;
  }, [state]);

  const onAction = useCallback(
    (action: StartConfirmAction) => {
      const next = startConfirmReducer(state, action);
      // Closing: the opener moves the focus to its button before this section goes (R195).
      if (next.kind === "closed") onClose({ returnFocus: next.returnFocus, reloadList: next.reloadList });
      else dispatch(action);
    },
    [state, onClose],
  );

  // Decision 1, R198: only a shown estimate starts, and a second press while sending sends nothing.
  const onStart = useCallback(() => {
    if (sending.current || (state.kind !== "ready" && state.kind !== "send_failed")) return;
    sending.current = true;
    dispatch({ type: "start" });
    void requestJson<StartAnalysisResponse>(`/api/workspaces/${workspaceId}/analyses`, { method: "POST", body: startRequestOf(session.id, state.view.estimate) }).then((res) => {
      sending.current = false;
      const action = sentActionOf(res);
      if (action.type === "sent" && action.outcome.kind === "running") onRunning();
      dispatch(action);
    });
  }, [state, workspaceId, session.id, onRunning]);

  return <StartConfirmView state={state} titleId={titleId} titleRef={title} title={session.title} previousFlows={previousFlows} onAction={onAction} onStart={onStart} />;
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
}

/** R195-R198: one section whose h4 title is the same in every state, so the focus always has a place. */
export function StartConfirmView({ state, titleId, titleRef, title, previousFlows, onAction, onStart }: StartConfirmViewProps) {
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
    <section className="confirm" aria-labelledby={titleId} onKeyDown={onKeyDown}>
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
              // R198, R228: the button keeps the focus while sending; a press does nothing.
              <button type="button" aria-disabled="true">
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
