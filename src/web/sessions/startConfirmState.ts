// R195-R198, R318-R320: the start confirm as a state machine (business-logic-model §3.2), outside React so that it is
// tested without a DOM. A new analysis and the resume of a stopped one are the same machine: only what it reads and sends,
// and the words, differ. Decision 1: no path starts an analysis without the estimate shown first.
import type {
  AnalysisEstimate,
  AnalysisEstimateResponse,
  AnalyzerLogin,
  ChangedFile,
  JobKind,
  ResumeAnalysisRequest,
  ResumePreview,
  ResumePreviewResponse,
  StartAnalysisRequest,
  StartAnalysisResponse,
} from "../../shared/api";
import { isNoSession, type HttpResult } from "../api";
import { isComposingKey, type ComposingKey } from "../keys";
import { PAGE_SIZE, rowKeyOf, type Blocker, type HeldRow, type SessionItem } from "./model";

export interface EstimateView {
  kind: "start";
  estimate: AnalysisEstimate;
  /** The stored model the start will use; null is the account's default (R200). */
  model: string | null;
  login: AnalyzerLogin;
}

/** R319: what a resume would do. */
export interface ResumeView {
  kind: "resume";
  resume: ResumePreview;
  login: AnalyzerLogin;
}

export type ConfirmView = EstimateView | ResumeView;

export type NotFound = "session_not_found" | "workspace_not_found";

/**
 * R320, R391: why a start that was pressed here was not begun, said until it is pressed again: the files of the resume
 * changed (`files`), the session grew (`grown`), another analysis ran (`running`).
 */
export type Refusal = "files" | "grown" | "running";

export type StartConfirmState =
  /** `returnFocus`: give the focus back to the button that opened it. `reloadList`: read the session list again (R197). */
  | { kind: "closed"; returnFocus: boolean; reloadList: boolean }
  | { kind: "blocked"; blocker: Blocker; refused?: "running" }
  | { kind: "loading"; refused?: "running" }
  /** `refreshing`: a settings event reads the estimate again; what is shown stays meanwhile (R185). */
  | { kind: "ready"; view: ConfirmView; refreshing: boolean; refused?: Refusal }
  | { kind: "estimate_failed"; refused?: "running" }
  | { kind: "not_found"; error: NotFound }
  /** R320: the run cannot be resumed (any more). */
  | { kind: "unavailable" }
  /** `refreshing`: the estimate is read again once the answer leaves this confirm open. */
  | { kind: "sending"; view: ConfirmView; refreshing?: true }
  /** `refreshing`: as in `ready`. The start can be pressed here too, so the model it shows has to be the stored one. */
  | { kind: "send_failed"; view: ConfirmView; error: "server_stopping" | "other"; refreshing?: boolean }
  /** 202: the screen goes to the progress of the run. */
  | { kind: "started"; runId: string; view: ConfirmView }
  /** R176: 401, the screen's session is gone; only the open command opens it again. */
  | { kind: "no_session" };

export type StartOutcome =
  | { kind: "started"; runId: string }
  | { kind: "running"; activeRunId: string | null; activeKind: JobKind | null }
  | { kind: "confirm"; estimate: AnalysisEstimate }
  | { kind: "resume_changed"; resume: ResumePreview }
  | { kind: "unavailable" }
  | { kind: "not_found"; error: NotFound }
  | { kind: "failed"; error: "server_stopping" | "other" }
  | { kind: "no_session" };

export type StartConfirmAction =
  | { type: "open"; blocker: Blocker | null }
  /** R196: what blocks a start, judged again after the screen read the status or the analyses. */
  | { type: "judge"; blocker: Blocker | null }
  /** `of`: the state it was read for. Another state may wait for the estimate by now (`refresh`): then it is dropped. */
  | { type: "estimate_loaded"; view: ConfirmView; of?: StartConfirmState }
  | { type: "estimate_failed"; error: NotFound | "other" | "no_session" | "unavailable"; of?: StartConfirmState }
  /** A settings event: the model of the estimate may have changed. */
  | { type: "refresh" }
  | { type: "retry_estimate" }
  | { type: "start" }
  | { type: "sent"; outcome: StartOutcome }
  /** Escape, 「취소」, 「닫기」. */
  | { type: "cancel" }
  | { type: "reload_list" };

/** What comes of reading the estimate or the preview. */
type ReadAction = Extract<StartConfirmAction, { type: "estimate_loaded" | "estimate_failed" }>;

export const CLOSED: StartConfirmState = { kind: "closed", returnFocus: false, reloadList: false };

/** R195-R198: one step of the start confirm. An action a state does not take leaves the state as it is. */
export function startConfirmReducer(state: StartConfirmState, action: StartConfirmAction): StartConfirmState {
  switch (action.type) {
    case "open":
      if (state.kind !== "closed") return state;
      return action.blocker ? { kind: "blocked", blocker: action.blocker } : { kind: "loading" };
    case "judge":
      if (state.kind !== "blocked") return state;
      return action.blocker ? { ...state, blocker: action.blocker } : { kind: "loading", ...refusalOf(state) };
    case "estimate_loaded":
      if (!awaitsEstimate(state) || (action.of ?? state) !== state) return state;
      return state.kind === "send_failed" ? { ...state, view: action.view, refreshing: false } : { kind: "ready", view: action.view, refreshing: false, ...refusalOf(state) };
    case "estimate_failed":
      if (!awaitsEstimate(state) || (action.of ?? state) !== state) return state;
      if (action.error === "no_session" || action.error === "unavailable") return { kind: action.error };
      if (action.error !== "other") return { kind: "not_found", error: action.error };
      // A failed refresh keeps the estimate that is shown; a missing session or workspace is said.
      return state.kind === "loading" ? { kind: "estimate_failed", ...refusalOf(state) } : { ...state, refreshing: false };
    case "refresh":
      // One that is read already is read anew, for the new state: the answer on its way may have the model from before.
      if (state.kind === "loading") return { ...state };
      return state.kind === "ready" || state.kind === "send_failed" || state.kind === "sending" ? { ...state, refreshing: true } : state;
    case "retry_estimate":
      return state.kind === "estimate_failed" ? { kind: "loading", ...refusalOf(state) } : state;
    case "start":
      return state.kind === "ready" || state.kind === "send_failed" ? { kind: "sending", view: state.view, ...refreshOf(state) } : state;
    case "sent":
      return state.kind === "sending" ? afterSend(state, action.outcome) : state;
    case "cancel":
      // R195: from every state; not while sending (the run may already start) nor after it started.
      if (state.kind === "closed" || state.kind === "sending" || state.kind === "started") return state;
      return { kind: "closed", returnFocus: true, reloadList: false };
    case "reload_list":
      return state.kind === "not_found" ? { kind: "closed", returnFocus: true, reloadList: true } : state;
  }
}

const refusalOf = <R extends Refusal>({ refused }: { refused?: R }): { refused?: R } => (refused === undefined ? {} : { refused });

const refreshOf = ({ refreshing }: { refreshing?: boolean }): { refreshing?: true } => (refreshing ? { refreshing } : {});

function afterSend(state: Extract<StartConfirmState, { kind: "sending" }>, outcome: StartOutcome): StartConfirmState {
  const { view, refreshing = false } = state;
  const failed = (error: "server_stopping" | "other"): StartConfirmState => ({ kind: "send_failed", view, error, ...refreshOf(state) });
  switch (outcome.kind) {
    case "started":
      return { kind: "started", runId: outcome.runId, view };
    case "running":
      return { kind: "blocked", blocker: { runId: outcome.activeRunId, title: null, kind: outcome.activeKind }, refused: "running" };
    case "confirm":
      // The session grew after the confirm opened (R198): the new estimate is shown.
      return view.kind === "start" ? { kind: "ready", view: { ...view, estimate: outcome.estimate }, refreshing, refused: "grown" } : failed("other");
    case "resume_changed":
      return view.kind === "resume" ? { kind: "ready", view: { ...view, resume: outcome.resume }, refreshing, refused: "files" } : failed("other");
    case "unavailable":
      return { kind: "unavailable" };
    case "not_found":
      return { kind: "not_found", error: outcome.error };
    case "failed":
      return failed(outcome.error);
    case "no_session":
      return { kind: "no_session" };
  }
}

/**
 * The controls a state draws, as StartConfirmView lays them out: two states with the same key keep the same buttons in
 * the same places (the start button stays one control from ready through sending to a failed send).
 */
function controlsOf(state: StartConfirmState): string {
  switch (state.kind) {
    case "blocked":
      return state.blocker.runId === null ? "blocked" : "blocked-link";
    case "ready":
    case "sending":
    case "send_failed":
    case "started":
      return restartOffered(state.view) ? "estimate-restart" : "estimate";
    default:
      return state.kind;
  }
}

/**
 * R195, R228 (WCAG 2.4.3): where the focus goes after a step. The title when it opens; the button that opened it when it
 * closes; and the title again when a step took away the control that had the focus (`focusLost`, confirmFocusLost: the
 * confirm's own control went and the focus fell to the page), so that it never falls out of the confirm.
 */
export function focusAfter(before: StartConfirmState, after: StartConfirmState, focusLost: boolean): "title" | "trigger" | null {
  if (after.kind === "closed") return before.kind !== "closed" && after.returnFocus ? "trigger" : null;
  if (before.kind === "closed") return "title";
  return focusLost && controlsOf(before) !== controlsOf(after) ? "title" : null;
}

/**
 * R195, R228: focusAfter's `focusLost`. The focus counts as lost only when the element of the confirm that had it
 * (`last`, kept by keptAfterBlur; null when none has: the focus was elsewhere, on the page itself included) is gone and
 * the focus fell to the page. A focus that was on the page before, for another reason, is not pulled to the title.
 */
export const confirmFocusLost = (last: { readonly isConnected: boolean } | null, fell: boolean): boolean => last !== null && !last.isConnected && fell;

/**
 * R198: what the answer of a start does besides its step. A 202 goes to the progress of the run even when the confirm is
 * gone meanwhile (its row filtered away), but not when the user has left the screen it was sent from (`left`): the answer
 * then moves nothing and closes a place nobody sees. Any other answer to a confirm that is gone waits for it (R391).
 */
export function afterAnswer(action: StartConfirmAction, mounted: boolean, left = false): AfterAnswer {
  const navigate = !left && action.type === "sent" && action.outcome.kind === "started" ? `#/analyses/${action.outcome.runId}` : null;
  const unseen = !mounted && navigate === null;
  return { navigate, close: unseen && left, waits: unseen && !left };
}

export interface AfterAnswer {
  navigate: string | null;
  close: boolean;
  /** The confirm is not drawn now: it says the answer when it is drawn again. */
  waits: boolean;
}

/** R197: the model may have changed while the confirm was not drawn, so its estimate is read again. A resume keeps the model of its run. */
const drawnAnew = (view: ConfirmView): StartConfirmState => ({ kind: "sending", view, ...refreshOf({ refreshing: view.kind === "start" }) });

/**
 * R391: the start a screen has on its way. The screen keeps it, not the confirm that sent it: the row of the confirm may go
 * meanwhile (filtered away) and come back, and the confirm drawn then says that it sends and how that ended. `of` tells the
 * confirms of a screen apart (readPathOf).
 */
export class StartOnItsWay {
  private sent: { of: string; view: ConfirmView } | null = null;
  /**
   * How it ended while the confirm that sent it was not there to say so. Every confirm drawn for it says so, as its row may
   * come and go with each letter of a search: until the user opens another one, or this one anew, or sends again.
   */
  private ended: { of: string; state: StartConfirmState; answer: StartConfirmAction } | null = null;
  /** The screen went: what the user sees now, even the same list drawn again, is not where it was sent from (R198). */
  left = false;
  private drawn: ((answer: StartConfirmAction) => void) | null = null;

  get sending(): boolean {
    return this.sent !== null;
  }

  /** `view` is what the confirm showed that is sent. */
  begin(of: string, view: ConfirmView): void {
    this.sent = { of, view };
    this.ended = null;
  }

  /** What the confirm `of` is to draw first when it was sent before; null for one that opens anew. */
  stateOf(of: string): StartConfirmState | null {
    if (this.sent?.of === of) return drawnAnew(this.sent.view);
    return this.ended?.of === of ? this.ended.state : null;
  }

  /**
   * The confirm `of` drawn now takes the answer. One that came since its first drawing is given to it; a confirm that says
   * it already takes none. `isOpened`: the user opened it, so that what was before is over. What this returns ends that.
   */
  show(of: string, take: (answer: StartConfirmAction) => void, isOpened = false): () => void {
    this.drawn = take;
    if (isOpened) this.ended = null;
    else if (this.ended?.of === of) take(this.ended.answer);
    return () => {
      if (this.drawn === take) this.drawn = null;
    };
  }

  /** The answer came: the confirm drawn now gets it. Returns what else it does. `left`: the address is another by now. */
  end(answer: StartConfirmAction, left: boolean): AfterAnswer {
    const { sent } = this;
    this.sent = null;
    const then = afterAnswer(answer, this.drawn !== null, left || this.left);
    if (then.waits && sent !== null) this.ended = { of: sent.of, state: startConfirmReducer(drawnAnew(sent.view), answer), answer };
    this.drawn?.(answer);
    return then;
  }
}

/** R196, R391: how a confirm opens: blocked, reading what it shows, or where its start is when it is drawn anew and not opened by the user. */
export const openingState = (blocker: Blocker | null, start: StartOnItsWay, of: string, isOpened = false): StartConfirmState =>
  (isOpened ? null : start.stateOf(of)) ?? startConfirmReducer(CLOSED, { type: "open", blocker });

/** R319: a resume leaves something out (later activities) or rests on code that changed: starting over is offered too. */
export const restartOffered = (view: ConfirmView): boolean => view.kind === "resume" && (view.resume.changedFiles.length > 0 || view.resume.newActivities > 0);

/**
 * R318: the key of a confirm in its slot. A place that can open one (`base`: a row, the progress screen) has two, for a new
 * analysis and for the resume of a run. The run is in the key, so that a reread that takes the run's 「이어서 분석」 away
 * leaves the open confirm (which may be sending) as it is.
 */
export const confirmKeyOf = (base: string, resume: string | null): string => (resume === null ? base : `${base}#${resume}`);

/** A confirm that is open: its key in the slot, and the run it resumes (null: a new analysis). */
export interface OpenConfirm {
  key: string;
  resume: string | null;
}

/** What a place has open, from the key of the slot, or nothing (null). What the confirm says goes back under the same key. */
export function openConfirmOf(slotKey: string | null, base: string): OpenConfirm | null {
  if (slotKey === base) return { key: base, resume: null };
  return slotKey !== null && slotKey.startsWith(`${base}#`) ? { key: slotKey, resume: slotKey.slice(base.length + 1) } : null;
}

/** R195, R198: the one open confirm of the list: whose row, whether it sends, and whether it is still to take the focus. */
export interface ConfirmSlot {
  key: string | null;
  sending: boolean;
  /** Its answer came while it was not drawn: it is said whenever its row is there, until the user closes the confirm (R391). */
  unseen: boolean;
  /** Opened by its button and not focused yet; a confirm that mounts again later (its row came back) leaves the focus. */
  takeFocus: boolean;
  /** Where the row stood when the confirm opened: it is held there while it is open (mergeSessions). Null on the progress screen, which has no rows. */
  held: HeldRow | null;
}

export const NO_CONFIRM: ConfirmSlot = { key: null, sending: false, unseen: false, takeFocus: false, held: null };

export type ConfirmSlotAction =
  /** The 「분석」, 「다시 분석」 or 「이어서 분석」 button of a row, 「처음부터 분석」 of a resume, or the confirm closing itself. */
  | { type: "toggle"; key: string; open: boolean; held: HeldRow | null }
  /** The confirm took the focus. */
  | { type: "opened"; key: string }
  /** The confirm started or stopped sending; `unseen`: it was not drawn when its answer came. */
  | { type: "busy"; key: string; busy: boolean; unseen: boolean }
  /** The filters changed (R187). */
  | { type: "filter" };

/**
 * R195, R198: one confirm at a time. While it sends, nothing takes it away: not its own button, not another row's, not a
 * change of the filters (its answer still has to reach it, and a 202 still goes to the progress). An answer that came while
 * it was not drawn keeps it through a change of the filters too, but not when another one is opened.
 */
export function confirmSlotReducer(slot: ConfirmSlot, action: ConfirmSlotAction): ConfirmSlot {
  switch (action.type) {
    case "toggle":
      if (slot.sending) return slot;
      if (action.open) return { key: action.key, sending: false, unseen: false, takeFocus: true, held: action.held };
      return slot.key === action.key ? NO_CONFIRM : slot;
    case "opened":
      return slot.key === action.key && slot.takeFocus ? { ...slot, takeFocus: false } : slot;
    case "busy":
      return slot.key === action.key && (slot.sending !== action.busy || slot.unseen !== action.unseen) ? { ...slot, sending: action.busy, unseen: action.unseen } : slot;
    case "filter":
      return slot.sending || slot.unseen ? (slot.takeFocus ? { ...slot, takeFocus: false } : slot) : slot.key === null ? slot : NO_CONFIRM;
  }
}

/**
 * R188, R430: how many pages a change of the filters shows: the first one again. While the open confirm sends or has an answer
 * to say, all of them up to its row: on a later page it would not come back with the filters. `filtered`: what they leave.
 */
export function pagesAfterFilter(slot: ConfirmSlot, filtered: SessionItem[]): number {
  if (!slot.sending && !slot.unseen) return 1;
  const at = filtered.findIndex((item) => rowKeyOf(item) === slot.held?.row);
  return Math.max(1, Math.ceil((at + 1) / PAGE_SIZE));
}

/** R197: the estimate is to be read (on opening, after a block, on 「예상 다시 계산」, on a settings event), once for each such state. */
export const awaitsEstimate = (state: StartConfirmState): state is Extract<StartConfirmState, { kind: "loading" | "ready" | "send_failed" }> =>
  state.kind === "loading" || ((state.kind === "ready" || state.kind === "send_failed") && state.refreshing === true);

/** R195, R228: Escape closes the confirm, but not a key of an input method's composition. */
export function escapeAction(e: { key: string } & ComposingKey): StartConfirmAction | null {
  return e.key === "Escape" && !isComposingKey(e) ? { type: "cancel" } : null;
}

/** R198: the start sends the confirmation and the calls the confirm showed; never a model (R200). */
export function startRequestOf(sessionId: string, estimate: AnalysisEstimate): StartAnalysisRequest {
  return { sessionId, confirm: estimate.requiresConfirmation, expectedCalls: estimate.estimatedCalls };
}

/** R310: the resume sends back which changed files the confirm showed. */
export const resumeRequestOf = (resume: ResumePreview): ResumeAnalysisRequest => ({ codeVersion: resume.codeVersion });

/** R197, R308: where a confirm reads what it shows. */
export const readPathOf = (workspaceId: number, sessionId: string, resume: string | null): string =>
  resume === null ? `/api/workspaces/${workspaceId}/sessions/${sessionId}/estimate` : `/api/analyses/${resume}/resume`;

/** R198, R310: what 「분석 시작」 or 「이어서 분석」 sends: that of the view it shows, whatever else the screen knows. */
export const sendRequestOf = (workspaceId: number, sessionId: string, view: ConfirmView): { path: string; body: StartAnalysisRequest | ResumeAnalysisRequest } =>
  view.kind === "start"
    ? { path: `/api/workspaces/${workspaceId}/analyses`, body: startRequestOf(sessionId, view.estimate) }
    : { path: `/api/analyses/${view.resume.runId}/resume`, body: resumeRequestOf(view.resume) };

const errorOf = (res: HttpResult<unknown>): unknown => (res.ok ? null : res.body?.error);
const notFoundOf = (res: HttpResult<unknown>): NotFound | null => {
  const error = errorOf(res);
  return !res.ok && res.status === 404 && (error === "session_not_found" || error === "workspace_not_found") ? error : null;
};

/** R197: the answer of GET …/estimate as a step of the confirm. */
export function estimateActionOf(res: HttpResult<AnalysisEstimateResponse>): ReadAction {
  if (res.ok) return { type: "estimate_loaded", view: { kind: "start", estimate: res.value.estimate, model: res.value.model, login: res.value.login } };
  if (isNoSession(res)) return { type: "estimate_failed", error: "no_session" };
  return { type: "estimate_failed", error: notFoundOf(res) ?? "other" };
}

/** R320: the run cannot be resumed: its results are gone, or the run is. */
const isUnavailable = (res: HttpResult<unknown>): boolean =>
  !res.ok && ((res.status === 409 && errorOf(res) === "resume_unavailable") || (res.status === 404 && errorOf(res) === "analysis_not_found"));

/** R308: the answer of GET /api/analyses/:id/resume as a step of the confirm. */
export function previewActionOf(res: HttpResult<ResumePreviewResponse>): ReadAction {
  if (res.ok) return { type: "estimate_loaded", view: { kind: "resume", resume: res.value.resume, login: res.value.login } };
  if (isNoSession(res)) return { type: "estimate_failed", error: "no_session" };
  return { type: "estimate_failed", error: isUnavailable(res) ? "unavailable" : "other" };
}

/** R198: the run that a refused start names, and what it does. */
export function activeRunOf(body: Record<string, unknown> | null): { activeRunId: string | null; activeKind: JobKind | null } {
  const { activeRunId: id, activeKind: kind } = body ?? {};
  return { activeRunId: typeof id === "string" ? id : null, activeKind: kind === "analysis" || kind === "explain" ? kind : null };
}

/** R198, R310: the answer of POST …/analyses or POST /api/analyses/:id/resume as a step of the confirm. */
export function sentActionOf(res: HttpResult<StartAnalysisResponse>): StartConfirmAction {
  const outcome = ((): StartOutcome => {
    if (res.ok) return typeof res.value.analysis?.id === "string" ? { kind: "started", runId: res.value.analysis.id } : { kind: "failed", error: "other" };
    if (isNoSession(res)) return { kind: "no_session" };
    const error = errorOf(res);
    if (res.status === 409 && error === "analysis_running") return { kind: "running", ...activeRunOf(res.body) };
    if (res.status === 409 && error === "confirmation_required" && typeof res.body?.estimate === "object" && res.body.estimate !== null) {
      return { kind: "confirm", estimate: res.body.estimate as AnalysisEstimate };
    }
    if (res.status === 409 && error === "resume_changed" && typeof res.body?.resume === "object" && res.body.resume !== null) {
      return { kind: "resume_changed", resume: res.body.resume as ResumePreview };
    }
    if (isUnavailable(res)) return { kind: "unavailable" };
    const missing = notFoundOf(res);
    if (missing) return { kind: "not_found", error: missing };
    if (res.status === 503 && error === "server_stopping") return { kind: "failed", error: "server_stopping" };
    return { kind: "failed", error: "other" };
  })();
  return { type: "sent", outcome };
}

// ---- the words (R195-R198), one function for each sentence with a value ----

export const confirmTitleText = (title: string): string => `「${title}」 분석을 시작할까요?`;
/** R319. Without the title (the session's file is gone; the run kept what it read of it) it names no session. */
export const resumeTitleText = (title: string | null): string => (title === null ? "분석을 이어서 할까요?" : `「${title}」 분석을 이어서 할까요?`);
export const ESTIMATE_LOADING_TEXT = "예상을 계산하는 중입니다.";
export const ESTIMATE_FAILED_TEXT = "예상을 계산하지 못했습니다.";
export const BLOCKED_LEAD = "지금은 분석을 시작할 수 없습니다.";
export const STARTING_TEXT = "시작하는 중입니다";

export const WAIT_OR_STOP_TEXT = "기다리거나 설명을 멈추면 시작할 수 있습니다.";
/** R196, R487. Without the title (a run the list does not have yet) the sentence names no session. */
export function blockedText({ title, kind }: Pick<Blocker, "title" | "kind">): string {
  if (kind === null) return "다른 작업을 시작하는 중입니다. 한 번에 하나만 실행합니다.";
  if (kind === "explain") return `${title === null ? "다른 분석의" : `「${title}」의`} 코드 설명을 쓰고 있습니다. ${WAIT_OR_STOP_TEXT}`;
  return title === null ? "다른 세션을 분석하고 있습니다. 분석은 한 번에 하나만 합니다." : `다른 세션을 분석하고 있습니다: 「${title}」. 분석은 한 번에 하나만 합니다.`;
}

export const modelText = (model: string | null): string => `모델: ${model ?? "계정 기본 모델"}.`;

/** R197 */
export const estimateText = (view: EstimateView): string =>
  `작업 ${view.estimate.activityCount}개를 ${view.estimate.batchSize}개씩 나눠 모델을 ${view.estimate.estimatedCalls}번 부릅니다. ${modelText(view.model)}`;

/** R319: the calls the earlier run made, and the ones that are left. */
export function resumeText({ doneCalls, remainingCalls, model }: ResumePreview): string {
  const total = doneCalls + remainingCalls;
  if (remainingCalls === 0) return `모델 호출 ${total}번을 모두 마쳤습니다. 모델을 더 부르지 않고 결과를 합치고 확인합니다.`;
  return `모델 호출 ${total}번 가운데 ${doneCalls}번을 마쳤습니다. 남은 ${remainingCalls}번만 부릅니다. ${modelText(model)}`;
}

/** R312, R319: how long the calls will take; null when no call is left to make. */
export function timeText(view: ConfirmView): string | null {
  if (view.kind === "resume" && view.resume.remainingCalls === 0) return null;
  const ms = view.kind === "start" ? view.estimate.estimatedMs : view.resume.estimatedMs;
  if (ms === null) return "이 모델로 분석한 기록이 없어 걸리는 시간은 어림하지 못했습니다.";
  return `${tookText(ms)} ${BY_PAST_CALLS_TEXT}`;
}
export const tookText = (ms: number): string => (ms < 60_000 ? "1분 안에 끝날 것으로 보입니다." : `약 ${Math.round(ms / 60_000)}분 걸릴 것으로 보입니다.`);
export const BY_PAST_CALLS_TEXT = "이 모델의 지난 호출 시간으로 어림했습니다.";

/** 2-14 R485: the calls of the confirm are not all there will be. */
export const EXPLAINS_TOO_TEXT = "분석이 끝나면 단계마다 코드 설명도 씁니다. 모델을 더 부르고, 그 횟수는 흐름을 찾은 뒤에 정해집니다.";

const LONG_MS = 10 * 60_000;
/**
 * R319: an analysis over 10 minutes, or over the threshold of calls, says that a stop on the way loses nothing. A resume
 * has no threshold, so with no time to go by it says so whenever a call is left.
 */
export const saysKept = (view: ConfirmView): boolean =>
  view.kind === "start"
    ? view.estimate.requiresConfirmation || (view.estimate.estimatedMs ?? 0) > LONG_MS
    : view.resume.remainingCalls > 0 && (view.resume.estimatedMs === null || view.resume.estimatedMs > LONG_MS);
export const KEPT_TEXT = "도중에 사용 한도에 걸려도 마친 결과는 남습니다. 나중에 이어서 분석할 수 있습니다.";

/** R319 */
export const newActivitiesText = (n: number): string => `앞 분석 뒤에 이어진 작업 ${n}개는 들어가지 않습니다. 함께 분석하려면 처음부터 분석하세요.`;
/** R319 */
export const changedFilesText = (n: number): string =>
  `앞 분석 뒤에 바뀐 파일이 ${n}개 있습니다. 흐름은 바뀌기 전 코드에서 찾은 것이라, 이어서 하면 이 파일의 단계와 연결은 「확인 안 됨」이 됩니다.`;
const CHANGED_SHOWN = 5;
/** R319: the first five changed files by name, and how many more there are. */
export function changedFileNames(files: ChangedFile[]): { names: string[]; more: string | null } {
  const names = files.slice(0, CHANGED_SHOWN).map((f) => `${f.displayName}/${f.path}${f.state === "missing" ? " (지금 없거나 읽을 수 없음)" : ""}`);
  return { names, more: files.length > CHANGED_SHOWN ? `그 밖에 ${files.length - CHANGED_SHOWN}개` : null };
}
/** R320: also when a changed file was put back, and none is left to list. */
export const REFUSED_TEXT: Record<Refusal, string> = {
  files: "그사이 파일이 달라져 시작하지 않았습니다. 내용을 확인하고 다시 누르세요.",
  grown: "그사이 세션이 길어져 시작하지 않았습니다. 예상을 확인하고 다시 누르세요.",
  running: "그때 다른 작업을 하고 있어 시작하지 않았습니다. 내용을 확인하고 다시 누르세요.",
};
/** R320: `canRestart`: 「처음부터 분석」 is beside it; without the session it is not. */
export const unavailableText = (canRestart: boolean): string =>
  canRestart ? "이 분석은 이어서 할 수 없습니다. 처음부터 분석하세요." : "이 분석은 이어서 할 수 없고, 세션 기록을 찾지 못해 처음부터 분석할 수도 없습니다.";
export const RESUME_BUTTON = "이어서 분석";
export const RESTART_BUTTON = "처음부터 분석";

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
