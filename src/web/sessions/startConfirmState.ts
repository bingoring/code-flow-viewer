// R195-R198: the start confirm as a state machine (business-logic-model §3.2), outside React so that it is tested without
// a DOM. Decision 1: no path starts an analysis without the estimate shown first.
import type { AnalysisEstimate, AnalysisEstimateResponse, StartAnalysisRequest, StartAnalysisResponse } from "../../shared/api";
import type { HttpResult } from "../api";
import { isComposingKey, type ComposingKey } from "../keys";
import type { Blocker } from "./model";

export interface EstimateView {
  estimate: AnalysisEstimate;
  /** The stored model the start will use; null is the account's default (R200). */
  model: string | null;
}

export type NotFound = "session_not_found" | "workspace_not_found";

export type StartConfirmState =
  /** `returnFocus`: give the focus back to the button that opened it. `reloadList`: read the session list again (R197). */
  | { kind: "closed"; returnFocus: boolean; reloadList: boolean }
  | { kind: "blocked"; blocker: Blocker }
  | { kind: "loading" }
  /** `refreshing`: a settings event reads the estimate again; what is shown stays meanwhile (R185). */
  | { kind: "ready"; view: EstimateView; refreshing: boolean }
  | { kind: "estimate_failed" }
  | { kind: "not_found"; error: NotFound }
  | { kind: "sending"; view: EstimateView }
  | { kind: "send_failed"; view: EstimateView; error: "server_stopping" | "other" }
  /** 202: the screen goes to the progress of the run. */
  | { kind: "started"; runId: string; view: EstimateView };

export type StartOutcome =
  | { kind: "started"; runId: string }
  | { kind: "running"; activeRunId: string | null }
  | { kind: "confirm"; estimate: AnalysisEstimate }
  | { kind: "not_found"; error: NotFound }
  | { kind: "failed"; error: "server_stopping" | "other" };

export type StartConfirmAction =
  | { type: "open"; blocker: Blocker | null }
  /** R196: what blocks a start, judged again after the screen read the status or the analyses. */
  | { type: "judge"; blocker: Blocker | null }
  | { type: "estimate_loaded"; view: EstimateView }
  | { type: "estimate_failed"; error: NotFound | "other" }
  /** A settings event: the model of the estimate may have changed. */
  | { type: "refresh" }
  | { type: "retry_estimate" }
  | { type: "start" }
  | { type: "sent"; outcome: StartOutcome }
  /** Escape, 「취소」, 「닫기」. */
  | { type: "cancel" }
  | { type: "reload_list" };

export const CLOSED: StartConfirmState = { kind: "closed", returnFocus: false, reloadList: false };

/** R195-R198: one step of the start confirm. An action a state does not take leaves the state as it is. */
export function startConfirmReducer(state: StartConfirmState, action: StartConfirmAction): StartConfirmState {
  switch (action.type) {
    case "open":
      if (state.kind !== "closed") return state;
      return action.blocker ? { kind: "blocked", blocker: action.blocker } : { kind: "loading" };
    case "judge":
      if (state.kind !== "blocked") return state;
      return action.blocker ? { kind: "blocked", blocker: action.blocker } : { kind: "loading" };
    case "estimate_loaded":
      if (state.kind === "loading" || (state.kind === "ready" && state.refreshing)) return { kind: "ready", view: action.view, refreshing: false };
      return state;
    case "estimate_failed":
      if (state.kind === "loading") return action.error === "other" ? { kind: "estimate_failed" } : { kind: "not_found", error: action.error };
      // A failed refresh keeps the estimate that is shown; a missing session or workspace is said.
      if (state.kind === "ready" && state.refreshing) return action.error === "other" ? { ...state, refreshing: false } : { kind: "not_found", error: action.error };
      return state;
    case "refresh":
      return state.kind === "ready" && !state.refreshing ? { ...state, refreshing: true } : state;
    case "retry_estimate":
      return state.kind === "estimate_failed" ? { kind: "loading" } : state;
    case "start":
      return state.kind === "ready" || state.kind === "send_failed" ? { kind: "sending", view: state.view } : state;
    case "sent":
      return state.kind === "sending" ? afterSend(state.view, action.outcome) : state;
    case "cancel":
      // R195: from every state; not while sending (the run may already start) nor after it started.
      if (state.kind === "closed" || state.kind === "sending" || state.kind === "started") return state;
      return { kind: "closed", returnFocus: true, reloadList: false };
    case "reload_list":
      return state.kind === "not_found" ? { kind: "closed", returnFocus: true, reloadList: true } : state;
  }
}

function afterSend(view: EstimateView, outcome: StartOutcome): StartConfirmState {
  switch (outcome.kind) {
    case "started":
      return { kind: "started", runId: outcome.runId, view };
    case "running":
      return { kind: "blocked", blocker: { runId: outcome.activeRunId, title: null } };
    case "confirm":
      // The session grew after the confirm opened (R198): the new estimate is shown, with the same model.
      return { kind: "ready", view: { estimate: outcome.estimate, model: view.model }, refreshing: false };
    case "not_found":
      return { kind: "not_found", error: outcome.error };
    case "failed":
      return { kind: "send_failed", view, error: outcome.error };
  }
}

/** R195, R228: where the focus goes after a step: the title when it opens, the button that opened it when it closes. */
export function focusAfter(before: StartConfirmState, after: StartConfirmState): "title" | "trigger" | null {
  if (before.kind === "closed" && after.kind !== "closed") return "title";
  if (before.kind !== "closed" && after.kind === "closed" && after.returnFocus) return "trigger";
  return null;
}

/** R197: the estimate is to be read (on opening, after a block, on 「예상 다시 계산」, on a settings event). */
export const awaitsEstimate = (state: StartConfirmState): boolean => state.kind === "loading" || (state.kind === "ready" && state.refreshing);

/** R195, R228: Escape closes the confirm, but not a key of an input method's composition. */
export function escapeAction(e: { key: string } & ComposingKey): StartConfirmAction | null {
  return e.key === "Escape" && !isComposingKey(e) ? { type: "cancel" } : null;
}

/** R198: the start sends the confirmation and the calls the confirm showed; never a model (R200). */
export function startRequestOf(sessionId: string, estimate: AnalysisEstimate): StartAnalysisRequest {
  return { sessionId, confirm: estimate.requiresConfirmation, expectedCalls: estimate.estimatedCalls };
}

const errorOf = (res: HttpResult<unknown>): unknown => (res.ok ? null : res.body?.error);
const notFoundOf = (res: HttpResult<unknown>): NotFound | null => {
  const error = errorOf(res);
  return !res.ok && res.status === 404 && (error === "session_not_found" || error === "workspace_not_found") ? error : null;
};

/** R197: the answer of GET …/estimate as a step of the confirm. */
export function estimateActionOf(res: HttpResult<AnalysisEstimateResponse>): StartConfirmAction {
  if (res.ok) return { type: "estimate_loaded", view: { estimate: res.value.estimate, model: res.value.model } };
  return { type: "estimate_failed", error: notFoundOf(res) ?? "other" };
}

/** R198: the answer of POST …/analyses as a step of the confirm. */
export function sentActionOf(res: HttpResult<StartAnalysisResponse>): StartConfirmAction {
  const outcome = ((): StartOutcome => {
    if (res.ok) return typeof res.value.analysis?.id === "string" ? { kind: "started", runId: res.value.analysis.id } : { kind: "failed", error: "other" };
    const error = errorOf(res);
    if (res.status === 409 && error === "analysis_running") {
      const id = res.body?.activeRunId;
      return { kind: "running", activeRunId: typeof id === "string" ? id : null };
    }
    if (res.status === 409 && error === "confirmation_required" && typeof res.body?.estimate === "object" && res.body.estimate !== null) {
      return { kind: "confirm", estimate: res.body.estimate as AnalysisEstimate };
    }
    const missing = notFoundOf(res);
    if (missing) return { kind: "not_found", error: missing };
    if (res.status === 503 && error === "server_stopping") return { kind: "failed", error: "server_stopping" };
    return { kind: "failed", error: "other" };
  })();
  return { type: "sent", outcome };
}

// ---- the words (R195-R198), one function for each sentence with a value ----

export const confirmTitleText = (title: string): string => `「${title}」 분석을 시작할까요?`;
export const ESTIMATE_LOADING_TEXT = "예상을 계산하는 중입니다.";
export const ESTIMATE_FAILED_TEXT = "예상을 계산하지 못했습니다.";
export const BLOCKED_LEAD = "지금은 분석을 시작할 수 없습니다.";
export const STARTING_TEXT = "시작하는 중입니다";

/** R196. Without the title (a run the list does not have yet) the sentence names no session. */
export const blockedText = (title: string | null): string =>
  title === null ? "다른 세션을 분석하고 있습니다. 분석은 한 번에 하나만 합니다." : `다른 세션을 분석하고 있습니다: 「${title}」. 분석은 한 번에 하나만 합니다.`;

/** R197 */
export const estimateText = (view: EstimateView): string =>
  `작업 ${view.estimate.activityCount}개를 ${view.estimate.batchSize}개씩 나눠 모델을 ${view.estimate.estimatedCalls}번 부릅니다. 모델: ${view.model ?? "계정 기본 모델"}.`;

/** R197: the latest flows the new analysis will replace. */
export const replaceText = (n: number): string => `분석을 마치면 지금 흐름 ${n}개는 「대체됨」으로 바뀝니다.`;

/** R197 */
export const overThresholdText = (estimate: AnalysisEstimate): string => `평소 기준인 ${estimate.confirmThreshold}번보다 많이 부릅니다. 사용량을 그만큼 더 씁니다.`;

/** R197 */
export const startButtonText = (estimate: AnalysisEstimate): string => (estimate.requiresConfirmation ? `${estimate.estimatedCalls}번 불러 분석 시작` : "분석 시작");

/** R197, R198 */
export const NOT_FOUND_TEXT: Record<NotFound, string> = {
  session_not_found: "세션 파일을 찾을 수 없습니다.",
  workspace_not_found: "작업 폴더가 지워졌습니다.",
};

/** R198 */
export const SEND_FAILED_TEXT: Record<"server_stopping" | "other", string> = {
  server_stopping: "서버가 멈추는 중이라 시작하지 못했습니다.",
  other: "분석을 시작하지 못했습니다. 잠시 뒤 다시 누르세요.",
};
