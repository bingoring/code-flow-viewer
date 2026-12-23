// R209, R228: the cancel confirm of the progress screen as a state machine, its words and what its answer means. Pure
// functions outside React (R232), so that they are tested without a DOM.
import type { CancelAnalysisResponse } from "../../shared/api";
import type { HttpResult } from "../api";
import { isComposingKey, type ComposingKey } from "../keys";

export const CANCEL_TITLE = "분석을 취소할까요?";
/** R317: what a cancel leaves. The calls that are done are kept (R303), also those taken over from another run (R311). */
export const cancelBody = (completedCalls: number): string =>
  completedCalls > 0 ? "마친 호출의 결과는 남습니다. 나중에 이어서 분석할 수 있습니다." : "아직 마친 호출이 없어 이 분석에서 남는 결과는 없습니다.";
export const CANCEL_FAILED_TEXT = "분석을 취소하지 못했습니다. 다시 누르세요.";

export type CancelState =
  /** `returnFocus`: the user closed it, and the focus goes back to 「분석 취소」. */
  | { kind: "closed"; returnFocus: boolean }
  | { kind: "open" }
  | { kind: "sending" }
  /** The cancel was not taken: 「분석을 취소하지 못했습니다. 다시 누르세요.」 */
  | { kind: "failed" }
  /** 200 or 409: the run has ended and is read again; 「분석 취소」 does not come back meanwhile. */
  | { kind: "answered" };

export type CancelAction =
  | { type: "open" }
  /** 「계속 분석」, Escape, or 「분석 취소」 pressed again. */
  | { type: "close" }
  | { type: "send" }
  | { type: "answer"; outcome: "reread" | "failed" };

export const CANCEL_CLOSED: CancelState = { kind: "closed", returnFocus: false };

/** R209: one step of the cancel confirm. An action a state does not take leaves the state as it is (the same object). */
export function cancelReducer(state: CancelState, action: CancelAction): CancelState {
  switch (action.type) {
    case "open":
      return state.kind === "closed" || state.kind === "answered" ? { kind: "open" } : state;
    case "close":
      // R228: not while sending (the run may already stop).
      return state.kind === "open" || state.kind === "failed" ? { kind: "closed", returnFocus: true } : state;
    case "send":
      return state.kind === "open" || state.kind === "failed" ? { kind: "sending" } : state;
    case "answer":
      if (state.kind !== "sending") return state;
      return action.outcome === "reread" ? { kind: "answered" } : { kind: "failed" };
  }
}

/** The cancel confirm is drawn (while the run runs). */
export const cancelOpen = (state: CancelState): boolean => state.kind === "open" || state.kind === "sending" || state.kind === "failed";

/**
 * R209: the answer of POST /api/analyses/:id/cancel. 200 and 409 analysis_not_running: the run has ended; it is read
 * again. A run that is gone (404) and a lost session (401) are said by reading again too (「이 분석을 찾을 수 없습니다.」,
 * R176), since pressing again could not cancel them. Anything else asks to press again.
 */
export function cancelAnswerOf(res: HttpResult<CancelAnalysisResponse>): Extract<CancelAction, { type: "answer" }> {
  if (res.ok) return { type: "answer", outcome: "reread" };
  const error = res.body?.error;
  const reread = (res.status === 409 && error === "analysis_not_running") || res.status === 404 || res.status === 401;
  return { type: "answer", outcome: reread ? "reread" : "failed" };
}

/** R209, R228: Escape closes the confirm, but not a key of an input method's composition. */
export function cancelEscape(e: { key: string } & ComposingKey): CancelAction | null {
  return e.key === "Escape" && !isComposingKey(e) ? { type: "close" } : null;
}
