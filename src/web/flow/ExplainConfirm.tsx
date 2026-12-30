// The confirm in front of explaining a flow (2-14 R485), below the header that has the button for it. Its states and words are in explainConfirmState.ts.
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, type FocusEvent, type KeyboardEvent, type Ref } from "react";
import type { ExplainEstimateResponse, StartExplanationsResponse } from "../../shared/api";
import { getJson, requestJson } from "../api";
import { NO_SESSION_TEXT } from "../format";
import { isComposingKey } from "../keys";
import { useReread, useServerEvent } from "../serverEvents";
import { readActiveRun } from "../sessions/data";
import { Login, Warning } from "../sessions/StartConfirm";
import { ESTIMATE_FAILED_TEXT, STARTING_TEXT } from "../sessions/startConfirmState";
import {
  ANALYZE_AGAIN_TEXT,
  COUNTING_TEXT,
  EXPLAIN_BLOCKED_LEAD,
  EXPLAIN_BUTTON,
  EXPLAIN_REFUSED_TEXT,
  EXPLAIN_SEND_FAILED_TEXT,
  EXPLAIN_TITLE,
  explainBlockedText,
  explainConfirmReducer,
  explainRequestOf,
  NOTHING_TEXT,
  OPENED,
  planText,
  planTimeText,
  skipTexts,
  type ExplainConfirmState,
} from "./explainConfirmState";

export interface ExplainConfirmProps {
  flowId: number;
  /** The analysis the flow is from. */
  runId: string;
  /** It is sent, or the answer is there. */
  onBusy(busy: boolean): void;
  onClose(): void;
  /** The server has begun. */
  onStarted(): void;
  /** Where the focus is, for the one that gives it to something else when this goes. */
  onFocus(e: FocusEvent<HTMLElement>): void;
  onBlur(e: FocusEvent<HTMLElement>): void;
  onDrawn(): void;
}

export function ExplainConfirm({ flowId, runId, onBusy, onClose, onStarted, onFocus, onBlur, onDrawn }: ExplainConfirmProps) {
  const [state, dispatch] = useReducer(explainConfirmReducer, OPENED);
  const title = useRef<HTMLHeadingElement>(null);
  const isThere = useRef(true);
  const isSending = useRef(false);
  const lastRead = useRef(0);

  useLayoutEffect(() => title.current?.focus(), []);
  useLayoutEffect(onDrawn);
  useEffect(() => {
    isThere.current = true;
    return () => {
      isThere.current = false;
    };
  }, []);

  const path = `/api/flows/${flowId}/explanations`;
  /** Of several reads only the newest counts. */
  const read = useCallback((): void => {
    const mine = ++lastRead.current;
    void Promise.all([readActiveRun(getJson), requestJson<ExplainEstimateResponse>(`${path}/estimate`)]).then(([activeRun, estimate]) => {
      if (isThere.current && mine === lastRead.current) dispatch({ type: "read", activeRun, estimate });
    });
  }, [path]);
  const isLoading = state.kind === "loading";
  useEffect(() => {
    if (isLoading) read();
  }, [isLoading, read]);
  // What blocks it may have ended or begun; the model, or a file, may be another one.
  useServerEvent("status", read);
  useServerEvent("settings", read);
  useReread(read);

  const onStart = (): void => {
    if (isSending.current || (state.kind !== "ready" && state.kind !== "send_failed")) return;
    isSending.current = true;
    dispatch({ type: "send" });
    onBusy(true);
    void requestJson<StartExplanationsResponse>(path, { method: "POST", body: explainRequestOf(state.plan) }).then((res) => {
      isSending.current = false;
      if (!isThere.current) return;
      onBusy(false);
      if (res.ok) return onStarted();
      dispatch({ type: "refused", res });
      // A read that began before the answer may bring what was true before it.
      read();
    });
  };

  return <ExplainConfirmView state={state} runId={runId} titleRef={title} onStart={onStart} onRetry={() => dispatch({ type: "retry" })} onClose={onClose} onFocus={onFocus} onBlur={onBlur} />;
}

export interface ExplainConfirmViewProps {
  state: ExplainConfirmState;
  runId: string;
  titleRef?: Ref<HTMLHeadingElement>;
  onStart(): void;
  onRetry(): void;
  onClose(): void;
  onFocus?(e: FocusEvent<HTMLElement>): void;
  onBlur?(e: FocusEvent<HTMLElement>): void;
}

/** The title is the same in every state, so the focus always has a place. No hooks, so that a test can call it. */
export function ExplainConfirmView({ state, runId, titleRef, onStart, onRetry, onClose, onFocus, onBlur }: ExplainConfirmViewProps) {
  const busy = state.kind === "sending";
  const canStart = state.kind === "ready" || state.kind === "send_failed" || busy;
  const isAlert = hasAlert(state);
  const close = (): void => {
    if (!busy) onClose();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key !== "Escape" || isComposingKey({ isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode })) return;
    // Esc closes one thing at a time: the panel stays (R164).
    e.stopPropagation();
    close();
  };
  return (
    <section className="confirm" aria-labelledby="explain-title" onKeyDown={onKeyDown} onFocus={onFocus} onBlur={onBlur}>
      <h2 id="explain-title" tabIndex={-1} ref={titleRef}>{EXPLAIN_TITLE}</h2>
      {/* Always there, so that what comes into it is announced. An alert is announced by itself. */}
      <div role="status">{!isAlert && <What state={state} runId={runId} />}</div>
      {isAlert && <What state={state} runId={runId} />}
      <div className="actions">
        {canStart && (
          // While it is sent the button keeps the focus, and its words say so.
          <button key="start" type="button" className="button" aria-disabled={busy ? "true" : undefined} data-busy={busy ? "true" : undefined} onClick={busy ? undefined : onStart}>
            {busy ? STARTING_TEXT : EXPLAIN_BUTTON}
          </button>
        )}
        {state.kind === "failed" && <button key="retry" type="button" className="button secondary" onClick={onRetry}>예상 다시 계산</button>}
        {state.kind === "blocked" && state.blocker.runId !== null && <a key="progress" className="button secondary" href={`#/analyses/${state.blocker.runId}`}>진행 보기</a>}
        <button key="close" type="button" className="button secondary" aria-disabled={busy ? "true" : undefined} onClick={close}>
          {canStart || state.kind === "loading" || state.kind === "failed" ? "취소" : "닫기"}
        </button>
      </div>
    </section>
  );
}

/** Whether one of its sentences is an alert. */
const hasAlert = (state: ExplainConfirmState): boolean =>
  state.kind === "failed" || state.kind === "not_found" || state.kind === "no_session" || state.kind === "send_failed" || ((state.kind === "blocked" || state.kind === "ready") && state.refused !== undefined);

function What({ state, runId }: Pick<ExplainConfirmViewProps, "state" | "runId">) {
  switch (state.kind) {
    case "loading":
      return <p>{COUNTING_TEXT}</p>;
    case "blocked":
      return <p role={state.refused ? "alert" : undefined}><strong>{EXPLAIN_BLOCKED_LEAD}</strong> {explainBlockedText(state.blocker, runId)}</p>;
    case "failed":
      return <p role="alert">{ESTIMATE_FAILED_TEXT}</p>;
    case "not_found":
      return <p role="alert">흐름을 찾을 수 없습니다.</p>;
    case "no_session":
      return <p role="alert">{NO_SESSION_TEXT}</p>;
    case "nothing": {
      const why = skipTexts(state.plan.estimate);
      return (
        <>
          <p>{NOTHING_TEXT}</p>
          {why.map((text) => <p key={text}>{text}</p>)}
          {why.length > 0 && <p>{ANALYZE_AGAIN_TEXT}</p>}
        </>
      );
    }
    case "ready":
    case "sending":
    case "send_failed": {
      const { estimate, login } = state.plan;
      return (
        <>
          {state.kind === "ready" && state.refused && <p role="alert">{EXPLAIN_REFUSED_TEXT[state.refused]}</p>}
          <p>{planText(estimate)}</p>
          <p>{planTimeText(estimate)}</p>
          {skipTexts(estimate).map((text) => <Warning key={text}>{text}</Warning>)}
          <Login login={login} />
          {state.kind === "send_failed" && <p role="alert">{EXPLAIN_SEND_FAILED_TEXT[state.error]}</p>}
        </>
      );
    }
  }
}
