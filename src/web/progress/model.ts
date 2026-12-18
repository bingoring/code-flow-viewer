// The progress of an analysis (2-6 domain-entities §2.8): the steps, the status sentence, the facts, the copy warning, the
// cancel confirm and where the focus goes. Pure functions outside React (R232), so that they are tested without a DOM.
// Every sentence with a value in it is made by one function here (global constraints).
import type { AnalysisRunDetail, AnalysisRunStatus, AnalysisRunSummary, CancelAnalysisResponse } from "../../shared/api";
import type { HttpResult } from "../api";
import { formatDateTime, formatDuration, formatElapsed } from "../format";
import { isComposingKey, type ComposingKey } from "../keys";

/** The statuses of a run that has not ended (2-3), in the order a run goes through them. */
export const RUNNING_STATUSES = ["queued", "reading_session", "preparing_code", "analyzing", "verifying"] as const;
export type RunningStatus = (typeof RUNNING_STATUSES)[number];

export function isRunningStatus(status: AnalysisRunStatus): status is RunningStatus {
  return (RUNNING_STATUSES as readonly string[]).includes(status);
}

/**
 * R192, R194: the short name of the step a running run is at. Only a running run has one, so the ended statuses have no
 * name here (the spec gives none, and nothing draws them; the progress screen says an ended run by STATUS_TEXT).
 */
export const PHASE_SHORT: Record<RunningStatus, string> = {
  queued: "시작 준비",
  reading_session: "세션 읽기",
  preparing_code: "코드 준비",
  analyzing: "코드 분석",
  verifying: "단계 확인",
};

// ---- the steps (R205, R206) ----

export type StepName = "read" | "prepare" | "analyze" | "verify";
const STEP_ORDER: readonly StepName[] = ["read", "prepare", "analyze", "verify"];
export const STEP_LABELS: Record<StepName, string> = { read: "세션 읽기", prepare: "코드 준비", analyze: "코드 분석", verify: "단계 확인" };
export type StepState = "done" | "current" | "waiting" | "stopped";
export interface StepView {
  name: StepName;
  state: StepState;
  detail: string | null;
  /** The calls of the current 「코드 분석」 (R206), drawn as a progress bar. */
  progress: { value: number; max: number } | null;
}

type Phase = NonNullable<AnalysisRunDetail["stoppedPhase"]>;

/** R205: the step a running status is at; queued is at none yet. */
const CURRENT_STEP: Record<RunningStatus, StepName | null> = { queued: null, reading_session: "read", preparing_code: "prepare", analyzing: "analyze", verifying: "verify" };
/** R205: the step a recorded phase stopped at; queued stops at 「세션 읽기」. */
const STOPPED_STEP: Record<Phase, StepName> = { queued: "read", reading_session: "read", preparing_code: "prepare", analyzing: "analyze", verifying: "verify" };

/**
 * R205: the step a failed or cancelled run stopped at, from the phase recorded when it ended (R222). It is never guessed:
 * a run that ended before migration 6 has no phase, and no stopped step.
 */
export function stoppedStepOf(run: AnalysisRunDetail): StepName | null {
  if (run.status !== "failed" && run.status !== "cancelled") return null;
  return run.stoppedPhase === null ? null : (STOPPED_STEP[run.stoppedPhase] ?? null);
}

/** R205: the states of the four steps, or null when a run ended without a recorded phase (no step list then). */
function stepStatesOf(run: AnalysisRunDetail): StepState[] | null {
  const around = (at: StepName, here: StepState): StepState[] => {
    const i = STEP_ORDER.indexOf(at);
    return STEP_ORDER.map((_, k) => (k < i ? "done" : k === i ? here : "waiting"));
  };
  if (isRunningStatus(run.status)) {
    const at = CURRENT_STEP[run.status];
    return at === null ? STEP_ORDER.map(() => "waiting") : around(at, "current");
  }
  if (run.status === "completed") return STEP_ORDER.map(() => "done");
  const stopped = stoppedStepOf(run);
  return stopped === null ? null : around(stopped, "stopped");
}

/**
 * R205, R206: the four steps of a run with what each says. Empty when a failed or cancelled run has no recorded phase:
 * the screen then says so instead of drawing the list.
 */
export function stepsOf(run: AnalysisRunDetail): StepView[] {
  const states = stepStatesOf(run);
  if (states === null) return [];
  return STEP_ORDER.map((name, i) => {
    const state = states[i]!;
    return { name, state, detail: stepDetailOf(run, name, state), progress: name === "analyze" && state === "current" ? callsProgressOf(run) : null };
  });
}

function stepDetailOf(run: AnalysisRunDetail, name: StepName, state: StepState): string | null {
  switch (name) {
    case "read":
      return state === "done" && run.status === "completed" && run.summary !== null ? readText(run.summary) : null;
    case "prepare":
      return state === "done" ? codeBasisText(run) : null;
    case "analyze":
      if (run.totalCalls <= 0) return null;
      return state === "current" ? analyzingText(run) : state === "stopped" ? stoppedCallsText(run) : null;
    case "verify":
      return null;
  }
}

/** R206: the calls as a progress bar; none before they are counted (a progress bar needs a maximum above 0). */
const callsProgressOf = (run: AnalysisRunSummary): StepView["progress"] => (run.totalCalls > 0 ? { value: run.completedCalls, max: run.totalCalls } : null);

/** R206 */
const readText = (summary: NonNullable<AnalysisRunDetail["summary"]>): string => `작업 ${summary.activityCount}개, 수정한 파일 ${summary.fileEditCount}개`;
/** R206 */
const analyzingText = (run: AnalysisRunSummary): string => `모델 호출 ${run.totalCalls}번 중 ${run.completedCalls}번, 도구 호출 ${run.toolCalls}번`;
/** R206 */
const stoppedCallsText = (run: AnalysisRunSummary): string => `모델 호출 ${run.totalCalls}번 중 ${run.completedCalls}번에서 멈춤`;

/**
 * R206: the copy the run analyzed. A temporary worktree is made detached (its branch is always null), so it is named by
 * the target branch of the first repo that used one, or else by 7 characters of its commit. Null when nothing names it.
 */
export function codeBasisText(run: AnalysisRunDetail): string | null {
  switch (run.codeBasis) {
    case "session_copy":
      return "세션 때의 사본";
    case "current_fallback":
      return "지금 코드";
    case "temp_worktree": {
      const repo = run.codeState?.repos.find((r) => r.usedTempWorktree);
      return repo ? `임시 worktree(${repo.targetBranch ?? repo.commit.slice(0, 7)})` : null;
    }
    case null:
      return null;
  }
}

/** R205: the visible word of the stopped step. */
export const stoppedWordOf = (run: AnalysisRunSummary): string => (run.status === "cancelled" ? "취소됨" : "멈춤");

/** R205: the word, off the screen, after the name of every other step. */
export const STEP_STATE_WORDS: Record<Exclude<StepState, "stopped">, string> = { done: "끝남", current: "진행 중", waiting: "기다림" };

/** R205 */
export const NO_STOPPED_PHASE_TEXT = "멈춘 단계를 기록하기 전의 분석입니다.";

// ---- the status sentence (R203) ----

/**
 * R203: the sentence of each status. A completed run has none of its own: its sentence is built from the flows it saved
 * (statusTextOf), so this table leaves it out.
 */
export const STATUS_TEXT: Record<Exclude<AnalysisRunStatus, "completed">, string> = {
  queued: "분석을 준비하고 있습니다.",
  reading_session: "세션 기록을 읽고 있습니다.",
  preparing_code: "분석할 코드를 준비하고 있습니다.",
  analyzing: "코드를 분석하고 있습니다.",
  verifying: "분석 결과를 코드와 대조하고 있습니다.",
  failed: "분석하지 못했습니다.",
  cancelled: "분석을 취소했습니다.",
};

/**
 * R203: the status sentence of a run. It is read from the status alone (and, once completed, from the flows it saved), so
 * a detail where only the calls changed says the same sentence and the live region stays quiet.
 */
export function statusTextOf(run: AnalysisRunSummary): string {
  if (run.status !== "completed") return STATUS_TEXT[run.status];
  // The same order as the session list's rowStateOf: not verified first, then the flows it saved (not the summary's count).
  if (!run.verified) return "분석을 마쳤습니다. 단계를 확인하기 전 버전이라 흐름이 없습니다.";
  return run.flowCount > 0 ? `분석을 마쳤습니다. 흐름 ${run.flowCount}개를 찾았습니다.` : "분석을 마쳤지만 흐름을 찾지 못했습니다.";
}

// ---- the head and the facts (R202, R208) ----

/** R202: the h1, with the session's title once it is known. */
export const headingText = (title: string | null): string => (title ? `분석: ${title}` : "분석");

/** R202: where and when the session started; null without its start. */
export const leadText = (workspaceName: string, sessionStartedAt: string | null, timeZone?: string): string | null =>
  sessionStartedAt === null ? null : `${workspaceName} 작업 폴더에서 ${formatDateTime(sessionStartedAt, timeZone)}에 시작한 세션`;

export interface Fact {
  term: string;
  value: string;
  /** A machine string (the model), in the monospaced face (R234). */
  mono: boolean;
}

/**
 * R208: the facts of the run. While it runs, the time gone by (computed again every ELAPSED_TICK_MS, outside the live
 * region, R230); once it ended, the time it took, when it has one (a run stopped by a restart has none).
 */
export function factsOf(run: AnalysisRunDetail, opts: { now: number; timeZone?: string }): Fact[] {
  const facts: Fact[] = [
    run.model === null ? { term: "모델", value: "계정 기본 모델", mono: false } : { term: "모델", value: run.model, mono: true },
    { term: "시작", value: formatDateTime(run.startedAt, opts.timeZone), mono: false },
  ];
  const started = Date.parse(run.startedAt);
  if (isRunningStatus(run.status)) {
    if (!Number.isNaN(started)) facts.push({ term: "지난 시간", value: formatElapsed(opts.now - started), mono: false });
  } else if (run.durationMs !== null) {
    facts.push({ term: "걸린 시간", value: formatDuration(run.durationMs), mono: false });
  }
  if (run.status === "completed" && run.summary !== null) facts.push({ term: "분석한 작업", value: `${run.summary.activityCount}개`, mono: false });
  if (run.claudeVersion !== null) facts.push({ term: "Claude Code", value: run.claudeVersion, mono: false });
  return facts;
}

// ---- the copy warning (R207) ----

export interface WarningBand {
  /** The current code was analyzed: said first, as the flow header says it (2-5). */
  lead: { strong: string; text: string } | null;
  /** The server's warnings, as it wrote them. */
  items: string[];
}

/** R207: the warning band, or null when the run has no warning and analyzes a copy of the session. */
export function warningBandOf(run: AnalysisRunSummary): WarningBand | null {
  const fallback = run.codeBasis === "current_fallback";
  if (!fallback && run.warnings.length === 0) return null;
  const lead = fallback ? { strong: "세션의 수정이 이 코드에 없습니다.", text: isRunningStatus(run.status) ? "지금 코드로 분석합니다." : "지금 코드로 분석했습니다." } : null;
  return { lead, items: run.warnings };
}

// ---- the screen's words (R202, R209) ----

export const LOADING_TEXT = "분석 정보를 불러오는 중입니다.";
export const NOT_FOUND_TEXT = "이 분석을 찾을 수 없습니다.";
export const LOAD_FAILED_TEXT = "분석 정보를 불러오지 못했습니다.";
export const RETRY_TEXT = "분석 정보 다시 읽기";
export const CANCEL_TITLE = "분석을 취소할까요?";
export const CANCEL_BODY = "지금까지 받은 결과는 저장하지 않습니다. 다시 분석하면 처음부터 합니다.";
export const CANCEL_FAILED_TEXT = "분석을 취소하지 못했습니다. 다시 누르세요.";

// ---- the cancel confirm (R209) ----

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

// ---- the focus (R173, R209, R228, WCAG 2.4.3) ----

/** What the screen shows, as far as the focus cares: which controls are there. */
export interface FocusView {
  load: "loading" | "ok" | "not_found" | "failed" | "no_session";
  /** The run runs: 「분석 취소」 and its confirm can be there. */
  running: boolean;
  cancel: CancelState;
  /** The flows of a completed run could not be read: 「분석 정보 다시 읽기」 is in their place. */
  flowsFailed: boolean;
  /** 「다시 분석」 (and the start confirm it opens) is there: a failed run whose session is known. */
  again: boolean;
}

export type FocusTarget = "heading" | "status" | "cancel_title" | "cancel_trigger";

/**
 * R209, R228: where the focus goes after a change of the screen. Opening the cancel confirm moves it to the confirm's
 * title; the user closing it gives it back to 「분석 취소」. Otherwise it moves only when the change took away the control
 * that had it (`focusLost`, WCAG 2.4.3): to the h1 when what the screen shows is not a run (or was not one: 「분석 정보 다시
 * 읽기」 went), and to the status sentence when the run's own controls went (it ended, or the cancel was answered, R209).
 */
export function focusAfter(before: FocusView, after: FocusView, focusLost: boolean): FocusTarget | null {
  const confirmShown = (v: FocusView): boolean => v.load === "ok" && v.running && cancelOpen(v.cancel);
  if (confirmShown(after) && !confirmShown(before) && after.cancel.kind === "open") return "cancel_title";
  if (after.load === "ok" && after.running && after.cancel.kind === "closed" && after.cancel.returnFocus && cancelOpen(before.cancel)) return "cancel_trigger";
  if (!focusLost) return null;
  return before.load !== "ok" || after.load !== "ok" ? "heading" : "status";
}
