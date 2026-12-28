// R219-R221: the analyzer and the server of the settings as words and decisions: the analysis model, the analyzer probe
// and the server's facts. Pure functions outside React (R232), so that they are tested without a DOM.
import type { ProbeResult, StatusResponse } from "../../shared/api";
import { MODEL_PATTERN, MODEL_PRESETS } from "../../shared/labels";
import type { HttpResult } from "../api";
import { formatDateTime, probeRequestErrorText } from "../format";
import type { Part } from "./data";

// ---- R219: the analysis model ----

export const MODEL_LABEL = "분석에 쓸 모델";
export const MODEL_HINT = "claude --model에 넘기는 값입니다. 다음 분석부터 씁니다.";
export const CUSTOM_MODEL_LABEL = "모델 이름";
export const SAVE_MODEL_BUTTON = "모델 저장";
export const MODEL_LOADING_TEXT = "불러오는 중";
export const MODEL_FAILED_TEXT = "분석 모델 설정을 불러오지 못했습니다.";
export const MODEL_RETRY_TEXT = "분석 모델 다시 읽기";
export const MODEL_INVALID_TEXT = "영문, 숫자와 . _ : / -만 쓸 수 있습니다.";

/** The select's value of 「직접 입력」. A stored model of that name is no preset either, so it is shown there too. */
export const CUSTOM_MODEL = "custom";

/** R219: the account's default (null, the empty value), the presets, then 「직접 입력」. */
export const MODEL_CHOICES: readonly { value: string; label: string }[] = [
  { value: "", label: "계정 기본 모델" },
  ...MODEL_PRESETS.map((m) => ({ value: m, label: m })),
  { value: CUSTOM_MODEL, label: "직접 입력" },
];

const isPreset = (model: string): boolean => (MODEL_PRESETS as readonly string[]).includes(model);

/** R219: the select's value for a model: a stored value that is no preset is shown in 「직접 입력」. */
export const selectValueOf = (model: string | null): string => (model === null ? "" : isPreset(model) ? model : CUSTOM_MODEL);

/**
 * `draft`: the text of the 「직접 입력」 input while the user has it (null when it shows the stored value).
 * `filled`: the text is the stored name that the input was opened with, and the user did not change it.
 * `pending`: the model being saved, shown until the stored value is read again; `typed` when it comes from 「직접 입력」.
 */
export interface ModelLocal {
  draft: string | null;
  filled?: true | undefined;
  pending: { model: string | null; typed?: boolean } | null;
}

/**
 * R219, R393: a refusal and where it is said: under the input for a typed name, under the select for a preset. `alert`: the
 * focus does not move to the input to say it, as it is there already or the user went elsewhere.
 */
export interface ModelError {
  at: "select" | "input";
  alert?: true;
  text: string;
}

/** R219: what the select shows, and the text of the 「직접 입력」 input (null: no input). */
export function modelViewOf(saved: string | null, local: ModelLocal): { select: string; custom: string | null } {
  if (local.pending !== null) {
    // R228: a name typed and being saved keeps its input (and the focus at its button), even a preset's name.
    const select = local.pending.typed === true ? CUSTOM_MODEL : selectValueOf(local.pending.model);
    return { select, custom: select === CUSTOM_MODEL ? (local.draft ?? local.pending.model) : null };
  }
  if (local.draft !== null) return { select: CUSTOM_MODEL, custom: local.draft };
  const select = selectValueOf(saved);
  return { select, custom: select === CUSTOM_MODEL ? saved : null };
}

/**
 * R185, R219: after the setting's part changed: what was saved gives way to what was read. Only a read that came brings a
 * new value (data.ts: a read that failed and a retry pressed keep it), so neither ends the save shown; nor does anything
 * while a save is on its way.
 */
export function modelLocalAfterRead<L extends ModelLocal & { sending: boolean }>(local: L, before: Part<unknown>, after: Part<unknown>): L {
  return after.value === before.value || local.sending || local.pending === null ? local : { ...local, pending: null };
}

/**
 * R393: 「직접 입력」 chosen: its input opens, empty unless a name is stored. A preset that is being saved, or was saved and is
 * not read back yet, does not keep it closed; until it is saved, the name it replaces is still the stored one.
 */
export function modelLocalAfterCustom<L extends ModelLocal & { sending: boolean; error: ModelError | null }>(local: L, saved: string | null): L {
  const stored = local.pending === null || local.sending ? modelViewOf(saved, { draft: null, pending: null }).custom : null;
  const shown = modelViewOf(saved, local).custom;
  return { ...local, draft: shown ?? stored ?? "", filled: shown === null && stored !== null ? true : undefined, pending: local.pending?.typed === true ? local.pending : null, error: null };
}

/** R393: the text of the 「직접 입력」 input changed: it is the user's own from now on, also when it is the stored name again. */
export const modelLocalAfterTyping = <L extends ModelLocal>(local: L, text: string): L => ({ ...local, draft: text, filled: undefined });

/**
 * R219, R393: after a save that was done. What the user typed meanwhile (「직접 입력」 chosen while a preset was being saved, or
 * the name changed after it was sent) stays in its input; what was saved is said beside it. The name that was replaced does
 * not stay there as if it were the stored one: the input is open and empty.
 */
export function modelLocalAfterSave<L extends ModelLocal & { sending: boolean; error: ModelError | null; saved: string | null }>(local: L, model: string | null, typed: boolean): L {
  const typing = local.draft !== null && !(typed && local.draft.trim() === model);
  return { ...local, draft: typing ? (local.filled ? "" : local.draft) : null, filled: undefined, pending: typing ? null : { model, typed }, sending: false, error: null, saved: modelSavedText(model) };
}

/**
 * R219, R393: whether the refusal of a typed name gives the focus to its input: from its own controls (the button that saved
 * it) or when it fell out of everything, not when it is in the input already or the user went elsewhere meanwhile.
 */
export const refusalMovesFocus = (typed: boolean, focus: "input" | "controls" | "fell" | "elsewhere"): boolean => typed && (focus === "controls" || focus === "fell");

/**
 * R219, R393: after a save that was refused. The select goes back to the saved model; a typed name stays in its input. The
 * refusal of a preset is said under the select, also when 「직접 입력」 was opened meanwhile: nothing typed was refused. A stored
 * name that filled it and was not changed is no text of the user's: the input shows the stored model again, whatever that is.
 * `focusStays`: the focus is in the input by now (the user went on typing), or elsewhere: moving it there would say nothing or
 * take it from the user.
 */
export function modelLocalAfterRefusal<L extends ModelLocal & { sending: boolean; error: ModelError | null; saved: string | null }>(local: L, model: string | null, typed: boolean, text: string, focusStays = false): L {
  return { ...local, draft: local.filled ? null : (local.draft ?? (typed ? model : null)), filled: undefined, pending: null, sending: false, error: { at: typed ? "input" : "select", text, ...(typed && focusStays && { alert: true }) }, saved: null };
}

/** R219: the model a choice of the select saves at once; null for 「직접 입력」, which waits for its name. */
export const presetOf = (value: string): { model: string | null } | null => (value === CUSTOM_MODEL ? null : { model: value === "" ? null : value });

export const modelSavedText = (model: string | null): string => (model === null ? "분석 모델을 계정 기본 모델로 바꿨습니다." : `분석 모델을 바꿨습니다: ${model}. 다음 분석부터 씁니다.`);

/** R219: a typed name, checked when sent with the pattern the server takes (spaces around it are not part of it). */
export const modelInputError = (text: string): string | null => (MODEL_PATTERN.test(text.trim()) ? null : MODEL_INVALID_TEXT);

/** R219: a refused save. 400 is the server's own check of the name. */
export const modelSaveErrorText = (res: HttpResult<unknown>): string => (!res.ok && res.status === 400 ? MODEL_INVALID_TEXT : "분석 모델을 바꾸지 못했습니다. 잠시 뒤 다시 시도하세요.");

// ---- R220: the analyzer probe ----

export const PROBE_TITLE = "분석기 점검";
export const PROBE_HINT = "모델을 한 번 불러 claude가 실행되고 로그인되어 있는지 확인합니다.";

const timeOf = (iso: string): number => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? -Infinity : ms;
};

/** R220: the result shown: the later (as a time) of the one this screen received and the status's last; the received one on a tie. */
export function shownProbe(received: ProbeResult | null, last: ProbeResult | null): ProbeResult | null {
  if (received === null) return last;
  if (last === null) return received;
  return timeOf(last.finishedAt) > timeOf(received.finishedAt) ? last : received;
}

/** A request's words in the result: `after` is the finish of the result shown when it came; a later result ends it. */
export interface ProbeNote {
  text: string;
  after: string | null;
}

/** After a result or a note the status is read again: whether a probe still runs, and its last result (R220). */
export type ProbeAnswer =
  | { kind: "result"; result: ProbeResult }
  /** 409 probe_running and every other refusal: words in the result region. */
  | { kind: "note"; text: string }
  | { kind: "no_session" };

/** R220: the answer of POST /api/analyzer/probe. */
export function probeAnswerOf(res: HttpResult<ProbeResult>): ProbeAnswer {
  if (res.ok) return { kind: "result", result: res.value };
  const text = probeRequestErrorText(res.status);
  return text === null ? { kind: "no_session" } : { kind: "note", text };
}

export interface ProbeView {
  /** R220, R228: the button keeps its place and the focus; a press does nothing. */
  busy: boolean;
  buttonText: string;
  /** None while it probes: the result to come replaces it. */
  result: ProbeResult | null;
  note: string | null;
}

/** R220: the button and the result region. `running`: the status says a probe runs (started here or elsewhere). */
export function probeViewOf(p: { requesting: boolean; running: boolean; received: ProbeResult | null; last: ProbeResult | null; note: ProbeNote | null }): ProbeView {
  const busy = p.requesting || p.running;
  const shown = shownProbe(p.received, p.last);
  const noteOver = p.note !== null && shown !== null && (p.note.after === null || timeOf(shown.finishedAt) > timeOf(p.note.after));
  return { busy, buttonText: busy ? "점검하는 중입니다" : "분석기 점검", result: busy ? null : shown, note: p.note !== null && !noteOver ? p.note.text : null };
}

// ---- R221: the server ----

export const SERVER_LOADING_TEXT = "서버 상태를 불러오는 중입니다.";
export const SERVER_FAILED_TEXT = "서버 상태를 불러오지 못했습니다.";
export const SERVER_RETRY_TEXT = "서버 상태 다시 읽기";

export interface ServerRow {
  term: string;
  value: string;
  mono?: boolean;
  /** The value is a link. */
  href?: string;
}

/** R221: the facts of GET /api/status; the run in progress is a link to its progress. */
export function serverRowsOf(status: StatusResponse, timeZone?: string): ServerRow[] {
  const run = status.activeRun;
  return [
    { term: "버전", value: status.version },
    { term: "시작 시각", value: formatDateTime(status.startedAt, timeZone) },
    { term: "데이터 폴더", value: status.dataDir, mono: true },
    { term: "데이터 형식 버전", value: String(status.schemaVersion) },
    { term: "훅이 남긴 세션 시작 기록", value: `${status.sessionStartEvents}개` },
    // R487: while its explanations are written, the analysis itself has ended.
    run === null ? { term: "지금 분석", value: "없음" } : { term: "지금 분석", value: run.kind === "explain" ? "코드 설명 쓰는 중, 진행 보기" : "진행 보기", href: `#/analyses/${run.runId}` },
  ];
}
