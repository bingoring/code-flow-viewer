// R210, R218, R228: the delete confirm of a workspace card as a state machine, its words and what its answer means. Pure
// functions outside React (R232), so that they are tested without a DOM.
import type { DeleteWorkspaceRequest, DeleteWorkspaceResponse } from "../../shared/api";
import type { HttpResult } from "../api";
import { isComposingKey, type ComposingKey } from "../keys";

export type Counts = { analyses: number; flows: number };

export const deleteTitleText = (name: string): string => `「${name}」 작업 폴더를 지울까요?`;

/** R218: what goes with the workspace: its analyses and flows, or only its registration. */
export function deleteBodyText(counts: Counts): string {
  return counts.analyses > 0
    ? `이 작업 폴더의 분석 ${counts.analyses}개와 흐름 ${counts.flows}개를 함께 지웁니다. 지운 뒤에는 되돌릴 수 없습니다. 레포와 세션 기록 파일은 그대로 남습니다.`
    : "작업 폴더 등록만 지웁니다. 레포와 세션 기록 파일은 그대로 남고, 다시 등록할 수 있습니다.";
}

/** R218: the label of the name input; the name follows it as one piece (`.keep`). */
export const NAME_PROMPT = "지우려면 작업 폴더 이름을 그대로 적으세요: ";
export const NAME_MISMATCH_TEXT = "이름이 다릅니다. 위의 이름을 그대로 적으세요.";
export const deleteButtonText = (name: string): string => `${name} 지우기`;
export const DELETE_BLOCKED_TEXT = "이 작업 폴더의 세션을 분석하거나 코드 설명을 쓰고 있어 지금은 지울 수 없습니다.";
/**
 * R218: 409 analysis_running, said in the confirm until the next send, or until the confirm is drawn blocked by that run
 * (R324). It tells what happened to this press, so it stays true if the run ends first (DELETE_BLOCKED_TEXT, 「지금은」,
 * would not).
 */
export const DELETE_RUNNING_TEXT = "이 작업 폴더의 세션을 분석하거나 코드 설명을 쓰고 있어 지우지 못했습니다.";
export const COUNTS_CHANGED_TEXT = "그사이 분석 수가 바뀌었습니다. 개수를 확인하고 다시 누르세요.";
export const deletedText = (name: string): string => `「${name}」 작업 폴더를 지웠습니다.`;
const DELETE_FAILED_TEXT = "작업 폴더를 지우지 못했습니다. 잠시 뒤 다시 시도하세요.";

/** R218: a workspace with analyses asks for its name before it goes. */
export const needsName = (counts: Counts): boolean => counts.analyses > 0;

/** R218: the name typed is the workspace's: spaces around it are not part of it, and both are compared as NFC. */
export const nameMatches = (typed: string, name: string): boolean => typed.normalize("NFC").trim() === name.normalize("NFC").trim();

/** R210: the server deletes only with the analysis count the confirm shows (decision 3). */
export const deleteRequestOf = (shown: Counts): DeleteWorkspaceRequest => ({ expectedAnalyses: shown.analyses });

export type DeleteAnswer =
  | { kind: "deleted" }
  /** 409 analyses_changed: the counts now. */
  | { kind: "changed"; analyses: number; flows: number }
  /**
   * 409 analysis_running: a run of this workspace is in progress. The confirm says so (DELETE_RUNNING_TEXT), and the
   * status is read again so that it is drawn blocked by the run (DELETE_BLOCKED_TEXT), which takes the place of that
   * sentence. The sentence stays while the shape does: the status read failed, the run is still starting (the runner
   * refuses already, the status names no run yet), or the status named the run before this answer came.
   */
  | { kind: "running" }
  | { kind: "failed"; text: string }
  | { kind: "no_session" };

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** R210, R218: the answer of DELETE /api/workspaces/:id. */
export function deleteAnswerOf(res: HttpResult<DeleteWorkspaceResponse>): DeleteAnswer {
  if (res.ok) return { kind: "deleted" };
  if (res.status === 401) return { kind: "no_session" };
  const body = res.body;
  const failed = (text: string): DeleteAnswer => ({ kind: "failed", text });
  switch (body?.error) {
    case "analyses_changed":
      return isCount(body.analyses) && isCount(body.flows) ? { kind: "changed", analyses: body.analyses, flows: body.flows } : failed(DELETE_FAILED_TEXT);
    case "analysis_running":
      return { kind: "running" };
    case "scan_running":
      return failed("레포를 찾는 중이라 지우지 못했습니다.");
    case "server_stopping":
      return failed("서버가 멈추는 중이라 지우지 못했습니다.");
  }
  return failed(DELETE_FAILED_TEXT);
}

/** The counts of a 409 analyses_changed, and the list's counts when it came (`seen`). */
export type ChangedCounts = Counts & { seen: Counts };

export type DeleteState =
  /** `returnFocus`: the user closed it, and the focus goes back to 「작업 폴더 지우기」. */
  | { kind: "closed"; returnFocus: boolean }
  | { kind: "open"; typed: string; nameError: boolean; changed: ChangedCounts | null; failure: string | null }
  | { kind: "sending"; typed: string; changed: ChangedCounts | null }
  /** Deleted: the card stays, its buttons inert, until the list read without it removes it. */
  | { kind: "deleted" };

export type DeleteAction =
  | { type: "open" }
  /** 「취소」, Escape, or 「작업 폴더 지우기」 pressed again. */
  | { type: "close" }
  | { type: "type"; text: string }
  /** The name typed is not the workspace's (R218). */
  | { type: "mismatch" }
  | { type: "send" }
  /** `seen`: the counts the list had when the answer came. */
  | { type: "answer"; answer: DeleteAnswer; seen: Counts }
  /** R324: a run of the workspace started or ended: the confirm is drawn blocked by it, or no longer. */
  | { type: "block_changed" };

export const DELETE_CLOSED: DeleteState = { kind: "closed", returnFocus: false };

/** R218: one step of the delete confirm. An action a state does not take leaves the state as it is (the same object). */
export function deleteConfirmReducer(state: DeleteState, action: DeleteAction): DeleteState {
  switch (action.type) {
    case "open":
      return state.kind === "closed" ? { kind: "open", typed: "", nameError: false, changed: null, failure: null } : state;
    case "close":
      // R228: not while it sends (the workspace may already be gone).
      return state.kind === "open" ? { kind: "closed", returnFocus: true } : state;
    case "type":
      return state.kind === "open" ? { ...state, typed: action.text } : state;
    case "mismatch":
      return state.kind === "open" ? { ...state, nameError: true, failure: null } : state;
    case "send":
      return state.kind === "open" ? { kind: "sending", typed: state.typed, changed: state.changed } : state;
    case "block_changed":
      // R324: the refusal was read when it came. The other shape would draw it anew, and it would be read again.
      return state.kind === "open" && state.failure !== null ? { ...state, failure: null } : state;
    case "answer": {
      if (state.kind !== "sending") return state;
      const { answer } = action;
      const open = { kind: "open" as const, typed: state.typed, nameError: false };
      switch (answer.kind) {
        case "deleted":
          return { kind: "deleted" };
        case "changed":
          return { ...open, changed: { analyses: answer.analyses, flows: answer.flows, seen: action.seen }, failure: null };
        case "failed":
          return { ...open, changed: state.changed, failure: answer.text };
        case "running":
          return { ...open, changed: state.changed, failure: DELETE_RUNNING_TEXT };
        case "no_session":
          // The whole screen says how to open it again (R176).
          return { ...open, changed: state.changed, failure: null };
      }
    }
  }
}

/**
 * R218: the counts the confirm shows: those of a 409 analyses_changed while the list still has the counts it had when
 * that came (the answer is newer), otherwise the list's.
 */
export function shownCounts(list: Counts, state: DeleteState): Counts {
  const changed = state.kind === "open" || state.kind === "sending" ? state.changed : null;
  if (changed !== null && changed.seen.analyses === list.analyses && changed.seen.flows === list.flows) return { analyses: changed.analyses, flows: changed.flows };
  return list;
}

/** R218, R228: Escape closes the confirm, but not a key of an input method's composition. */
export function deleteEscape(e: { key: string } & ComposingKey): DeleteAction | null {
  return e.key === "Escape" && !isComposingKey(e) ? { type: "close" } : null;
}

/** R218, R228: Enter in the name input sends, but not the Enter that ends a composition (a Korean name). */
export const isSendKey = (e: { key: string } & ComposingKey): boolean => e.key === "Enter" && !isComposingKey(e);
