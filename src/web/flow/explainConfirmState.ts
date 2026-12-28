// The confirm in front of explaining a flow (2-14 R485) as a state machine, outside React so that it is tested without a
// DOM. As with an analysis, nothing calls the model before the user was told how often it is called.
import type { ExplainEstimate, ExplainEstimateResponse, ExplainSkip, StartExplanationsRequest, StartExplanationsResponse, StatusResponse } from "../../shared/api";
import { isNoSession, type HttpResult } from "../api";
import type { Blocker } from "../sessions/model";
import { activeRunOf, blockedText, BY_PAST_CALLS_TEXT, modelText, tookText, WAIT_OR_STOP_TEXT } from "../sessions/startConfirmState";

/** Why a start that was pressed here was not begun, said until it is pressed again. */
type Refusal = "grown" | "running";

export type ExplainConfirmState =
  /** The estimate is on its way. */
  | { kind: "loading"; refused?: Refusal }
  | { kind: "blocked"; blocker: Blocker; refused?: Refusal }
  | { kind: "ready"; plan: ExplainEstimateResponse; refused?: Refusal }
  /** No step is left that could be explained. */
  | { kind: "nothing"; plan: ExplainEstimateResponse }
  | { kind: "failed" }
  | { kind: "not_found" }
  | { kind: "no_session" }
  | { kind: "sending"; plan: ExplainEstimateResponse }
  | { kind: "send_failed"; plan: ExplainEstimateResponse; error: "server_stopping" | "other" };

export type ExplainConfirmAction =
  /** What blocks a start by the status (undefined: that could not be read), and the estimate. */
  | { type: "read"; activeRun: StatusResponse["activeRun"] | undefined; estimate: HttpResult<ExplainEstimateResponse> }
  | { type: "retry" }
  | { type: "send" }
  | { type: "refused"; res: Extract<HttpResult<StartExplanationsResponse>, { ok: false }> };

export const OPENED: ExplainConfirmState = { kind: "loading" };

const refusalOf = (state: ExplainConfirmState): { refused?: Refusal } => ("refused" in state && state.refused ? { refused: state.refused } : {});

export function explainConfirmReducer(state: ExplainConfirmState, action: ExplainConfirmAction): ExplainConfirmState {
  switch (action.type) {
    case "read":
      return afterRead(state, action);
    case "retry":
      return state.kind === "failed" ? OPENED : state;
    case "send":
      return state.kind === "ready" || state.kind === "send_failed" ? { kind: "sending", plan: state.plan } : state;
    case "refused":
      return state.kind === "sending" ? afterRefusal(state.plan, action.res) : state;
  }
}

function afterRead(state: ExplainConfirmState, { activeRun, estimate }: Extract<ExplainConfirmAction, { type: "read" }>): ExplainConfirmState {
  // While it is sent the shown numbers stay: they are the ones that were agreed to.
  if (state.kind === "sending") return state;
  if (isNoSession(estimate)) return { kind: "no_session" };
  if (activeRun) return { kind: "blocked", blocker: { runId: activeRun.runId, title: null, kind: activeRun.kind }, ...refusalOf(state) };
  if (!estimate.ok) {
    if (estimate.status === 404) return { kind: "not_found" };
    // What is shown stays when it could not be read again.
    return state.kind === "ready" || state.kind === "send_failed" || state.kind === "nothing" ? state : { kind: "failed" };
  }
  const plan = estimate.value;
  if (plan.estimate.steps === 0) return { kind: "nothing", plan };
  return state.kind === "send_failed" ? { ...state, plan } : { kind: "ready", plan, ...refusalOf(state) };
}

function afterRefusal(plan: ExplainEstimateResponse, res: Extract<HttpResult<unknown>, { ok: false }>): ExplainConfirmState {
  if (isNoSession(res)) return { kind: "no_session" };
  const error = res.body?.error;
  if (res.status === 404) return { kind: "not_found" };
  if (res.status === 409 && error === "analysis_running") {
    const { activeRunId, activeKind } = activeRunOf(res.body);
    return { kind: "blocked", blocker: { runId: activeRunId, title: null, kind: activeKind }, refused: "running" };
  }
  if (res.status === 409 && error === "confirmation_required" && typeof res.body?.estimate === "object" && res.body.estimate !== null) {
    return { kind: "ready", plan: { ...plan, estimate: res.body.estimate as ExplainEstimate }, refused: "grown" };
  }
  // Every step that was left is explained or was changed: a new estimate says which.
  if (res.status === 409 && error === "nothing_to_explain") return OPENED;
  return { kind: "send_failed", plan, error: res.status === 503 && error === "server_stopping" ? "server_stopping" : "other" };
}

/** The calls it was agreed to (R476). */
export const explainRequestOf = ({ estimate }: ExplainEstimateResponse): StartExplanationsRequest => ({ expectedCalls: estimate.calls });

// ---- the words ----

export const EXPLAIN_TITLE = "이 흐름의 코드 설명을 만들까요?";
export const COUNTING_TEXT = "설명할 단계를 세는 중입니다.";
export const EXPLAIN_BLOCKED_LEAD = "지금은 코드 설명을 만들 수 없습니다.";
export const EXPLAIN_BUTTON = "설명 만들기";
export const EXPLAIN_REFUSED_TEXT: Record<Refusal, string> = {
  grown: "필요한 호출이 늘었습니다. 내용을 확인하고 다시 누르세요.",
  running: "그때 다른 작업을 하고 있어 시작하지 않았습니다. 내용을 확인하고 다시 누르세요.",
};
export const EXPLAIN_SEND_FAILED_TEXT: Record<"server_stopping" | "other", string> = {
  server_stopping: "서버가 멈추는 중이라 시작하지 못했습니다.",
  other: "설명을 시작하지 못했습니다. 잠시 뒤 다시 누르세요.",
};

/**
 * `runId`: of the analysis this flow is from. Its other flows may be explained one at a time. An analysis that goes on may be
 * one of the same session, so none is called another one here.
 */
export function explainBlockedText(blocker: Blocker, runId: string): string {
  if (blocker.kind === "analysis") return "분석을 하고 있습니다. 한 번에 하나만 실행합니다.";
  return blocker.kind === "explain" && blocker.runId === runId ? `같은 분석의 다른 흐름에 코드 설명을 쓰고 있습니다. ${WAIT_OR_STOP_TEXT}` : blockedText(blocker);
}

export const planText = ({ steps, calls, model }: ExplainEstimate): string => `단계 ${steps}개의 설명을 씁니다. 모델을 ${calls}번 부릅니다. ${modelText(model)}`;

export function planTimeText({ durationMs, fromBatches }: ExplainEstimate): string {
  if (durationMs === null) return "이 모델로 쓴 기록이 없어 걸리는 시간은 어림하지 못했습니다.";
  return `${tookText(durationMs)} ${fromBatches ? "코드 설명을 쓴 기록이 없어 분석에 걸린 시간으로 어림했습니다. 더 걸릴 수 있습니다." : BY_PAST_CALLS_TEXT}`;
}

const SKIP_REASONS: Record<ExplainSkip, string> = {
  file_changed: "분석한 뒤에 파일이 바뀌어",
  commit_gone: "분석한 커밋이 레포에 없어",
  repo_missing: "레포가 등록되어 있지 않거나 폴더가 없어",
};
/** One sentence for each reason that leaves steps out. */
export const skipTexts = ({ skipped }: ExplainEstimate): string[] =>
  (Object.keys(SKIP_REASONS) as ExplainSkip[]).flatMap((why) => (skipped[why] > 0 ? [`단계 ${skipped[why]}개는 ${SKIP_REASONS[why]} 뺍니다.`] : []));

export const NOTHING_TEXT = "설명할 수 있는 단계가 없습니다.";
export const ANALYZE_AGAIN_TEXT = "다시 분석하면 지금 코드로 흐름을 찾고 설명도 만듭니다.";
