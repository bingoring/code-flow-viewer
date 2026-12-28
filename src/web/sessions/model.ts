// R186-R194: the session list as data. Pure functions outside React (R232), so that they are tested without a DOM.
import type { AnalysisRunSummary, JobKind, SessionListResponse, SessionSummary, StatusResponse, WorkspaceListItem } from "../../shared/api";
import { FAILURE_TEXT } from "../../shared/labels";
import type { AroundTable } from "../focusKeeper";
import { formatDateTime, formatElapsed } from "../format";
import type { MarkKind } from "../Mark";
import { isRunningStatus, NO_FLOWS_NOTE, PHASE_SHORT, UNVERIFIED_NOTE } from "../progress/model";

export interface SessionItem extends Omit<SessionSummary, "file"> {
  workspace: { id: number; name: string; root: string };
  /** This session's runs, newest first. */
  runs: AnalysisRunSummary[];
}

export type RowState =
  | { kind: "none" }
  | { kind: "running"; run: AnalysisRunSummary }
  | { kind: "flows"; run: AnalysisRunSummary } // completed, verified, flowCount > 0
  | { kind: "no_flows"; run: AnalysisRunSummary } // completed, verified, flowCount = 0
  | { kind: "unverified"; run: AnalysisRunSummary } // completed, verified = false
  | { kind: "failed"; run: AnalysisRunSummary }
  | { kind: "cancelled"; run: AnalysisRunSummary };

/** R188: sessions shown at first, and added by each 「세션 더 보기」. */
export const PAGE_SIZE = 50;

/** A time to sort by; a value that is no time sorts last. Compared as times, as the digits of a fraction may differ. */
const timeOf = (iso: string | null): number => {
  const ms = iso === null ? NaN : Date.parse(iso);
  return Number.isNaN(ms) ? -Infinity : ms;
};
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const newestFirst = (a: number, b: number): number => (a === b ? 0 : a < b ? 1 : -1);

/** R192: runs newest first; the same start is ordered by id so that the order never depends on the server's. */
const newestRunFirst = (a: AnalysisRunSummary, b: AnalysisRunSummary): number => newestFirst(timeOf(a.startedAt), timeOf(b.startedAt)) || byText(a.id, b.id);

/**
 * R186, R190: when a session was last active, or started when it has no such time. The one time the list goes by: its
 * order, its days and the clock of a row. Two of them that went by different times would part the sessions of a day.
 */
export const lastActivityOf = (item: Pick<SessionItem, "startedAt" | "endedAt">): string | null => item.endedAt ?? item.startedAt;

/** R195: a row (rowKeyOf) held under the last activity it had, however the session is used on. */
export interface HeldRow {
  row: string;
  at: string | null;
}

/**
 * R186: the sessions of every workspace in one list, last active first and the same time by id, each with its runs
 * (newest first). A session belongs to one workspace (2-2 R63). The server lists only sessions with a start time (R63);
 * one without has no time at all, so it has no day to be shown under and is left out here as well.
 *
 * `held`: the row with the open confirm (R195) stays where it was when that opened. In another day it would be drawn anew,
 * and with it a confirm that sends or says what went wrong (R198).
 */
export function mergeSessions(
  parts: { workspace: WorkspaceListItem; sessions: SessionListResponse; analyses: AnalysisRunSummary[] }[],
  held: HeldRow | null = null,
): { items: SessionItem[]; skippedFiles: number } {
  const items: SessionItem[] = [];
  let skippedFiles = 0;
  for (const { workspace, sessions, analyses } of parts) {
    skippedFiles += sessions.skippedFiles;
    const runs = new Map<string, AnalysisRunSummary[]>();
    for (const run of analyses) {
      const list = runs.get(run.sessionId);
      if (list) list.push(run);
      else runs.set(run.sessionId, [run]);
    }
    const ws = { id: workspace.id, name: workspace.name, root: workspace.root };
    for (const s of sessions.sessions) {
      if (s.startedAt === null) continue;
      const item: SessionItem = { ...s, workspace: ws, runs: (runs.get(s.id) ?? []).slice().sort(newestRunFirst) };
      items.push(held !== null && held.row === rowKeyOf(item) ? { ...item, endedAt: held.at } : item);
    }
  }
  items.sort((a, b) => newestFirst(timeOf(lastActivityOf(a)), timeOf(lastActivityOf(b))) || byText(a.id, b.id) || a.workspace.id - b.workspace.id);
  return { items, skippedFiles };
}

/** R192: the state of a session is that of its run that started last. */
export function rowStateOf(item: SessionItem): RowState {
  const run = item.runs[0];
  return run ? runStateOf(run) : { kind: "none" };
}

/** R192, R203: the state of one run, as its session's row and the progress screen (its mark) show it. */
export function runStateOf(run: AnalysisRunSummary): Exclude<RowState, { kind: "none" }> {
  if (isRunningStatus(run.status)) return { kind: "running", run };
  if (run.status === "failed") return { kind: "failed", run };
  if (run.status === "cancelled") return { kind: "cancelled", run };
  if (!run.verified) return { kind: "unverified", run };
  return run.flowCount > 0 ? { kind: "flows", run } : { kind: "no_flows", run };
}

/**
 * R192, R197: the newest completed and verified run, when it saved flows. Its flows are still the latest: 2-4 replaces
 * them only when a verified run is saved (saveVerifiedRun), whatever that run's flow count, so a later failed, cancelled,
 * running or unverified run leaves them as they are.
 */
export function latestVerifiedFlows(item: SessionItem): { run: AnalysisRunSummary; count: number } | null {
  const verified = item.runs.find((r) => r.status === "completed" && r.verified);
  return verified && verified.flowCount > 0 ? { run: verified, count: verified.flowCount } : null;
}

const fold = (text: string): string => text.normalize("NFC").toLocaleLowerCase("ko-KR");

/** R187: words that can be a session id, whole or in part. Shorter ones (「404」, 「add」) would match by chance, and the row does not show its id. */
const ID_WORDS = /^[0-9a-f-]{8,}$/;

/** R187: the workspace, then the words in the title, the first prompt or the session id (any case, NFC, spaces around ignored). */
export function filterSessions(items: SessionItem[], f: { workspaceId: number | null; query: string }): SessionItem[] {
  const q = fold(f.query.normalize("NFC").trim());
  const matches = (item: SessionItem): boolean => fold(`${item.title}\n${item.firstPrompt}`).includes(q) || (ID_WORDS.test(q) && item.id.toLowerCase().includes(q));
  return items.filter((item) => (f.workspaceId === null || item.workspace.id === f.workspaceId) && (q === "" || matches(item)));
}

/** R187: the choices of the workspace filter. A name two workspaces share is followed by the root. */
export function workspaceOptionsOf(workspaces: WorkspaceListItem[]): { value: string; label: string }[] {
  const uses = new Map<string, number>();
  for (const w of workspaces) uses.set(w.name, (uses.get(w.name) ?? 0) + 1);
  return [
    { value: "", label: "모든 작업 폴더" },
    ...workspaces.map((w) => ({ value: String(w.id), label: (uses.get(w.name) ?? 0) > 1 ? `${w.name}(${w.root})` : w.name })),
  ];
}

// Paths are the server's absolute paths with "/" separators. The screen cannot use node:path.
const trimEnd = (path: string): string => (path.length > 1 ? path.replace(/\/+$/, "") : path);
const isInsideOrEqual = (path: string, root: string): boolean => path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);
const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1) || path;

/** R190: the folder a session started in, by its workspace: 「shop」, 「shop/api」, 「shop-web-fix(작업 폴더 밖 사본)」. */
export function startFolderLabel(path: string, workspace: { name: string; root: string }): string {
  const p = trimEnd(path);
  const root = trimEnd(workspace.root);
  if (p === root) return workspace.name;
  if (isInsideOrEqual(p, root)) return `${workspace.name}/${p.slice(root.endsWith("/") ? root.length : root.length + 1)}`;
  return `${baseName(p)}(작업 폴더 밖 사본)`;
}

/**
 * R215, R216 (business-logic-model §2.2): the name of a copy: 「shop/web」 inside the workspace, its folder name alone
 * (「shop-api-coupon」) outside it, without the mark of R190.
 */
export function copyNameOf(path: string, workspace: { name: string; root: string }): string {
  const p = trimEnd(path);
  return isInsideOrEqual(p, trimEnd(workspace.root)) ? startFolderLabel(p, workspace) : baseName(p);
}

/** R215 (business-logic-model §2.2): a choice of the default copy, the copy's name and its branch in one pair of parentheses. */
export function copyOptionLabel(copy: { path: string; branch: string | null }, workspace: { name: string; root: string }): string {
  return `${copyNameOf(copy.path, workspace)}(${copy.branch ?? "브랜치 없음"})`;
}

/** key: the local date yyyy-mm-dd (or the value as it came when it is no time). */
export interface DayGroup {
  key: string;
  label: string;
  total: number;
  items: SessionItem[];
}

/**
 * R190: groups the visible items by the local date of their last activity, keeping their order (it is already newest
 * first). `total` counts that date in the filtered list, so showing more does not change it. A day of another year than
 * `now` has its year.
 */
export function dayGroupsOf(visible: SessionItem[], filtered: SessionItem[], opts: { now: Date; timeZone?: string }): DayGroup[] {
  const { timeZone } = opts;
  const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone });
  const dayOf = (iso: string): { key: string; year: string | null } => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return { key: iso, year: null };
    const found = parts.formatToParts(d);
    const get = (type: Intl.DateTimeFormatPartTypes) => found.find((p) => p.type === type)?.value ?? "";
    return { key: `${get("year")}-${get("month")}-${get("day")}`, year: get("year") };
  };
  const thisYear = dayOf(opts.now.toISOString()).year;
  const sameYear = new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", weekday: "long", timeZone });
  const otherYear = new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "long", timeZone });

  const totals = new Map<string, number>();
  for (const item of filtered) {
    const { key } = dayOf(lastActivityOf(item) ?? "");
    totals.set(key, (totals.get(key) ?? 0) + 1);
  }
  const groups: DayGroup[] = [];
  for (const item of visible) {
    const iso = lastActivityOf(item) ?? "";
    const { key, year } = dayOf(iso);
    const last = groups.at(-1);
    if (last?.key === key) {
      last.items.push(item);
      continue;
    }
    const label = year === null ? iso : (year === thisYear ? sameYear : otherYear).format(new Date(iso));
    groups.push({ key, label, total: totals.get(key) ?? 0, items: [item] });
  }
  return groups;
}

/** R194: a running run and the title of its session. */
export interface RunningSession {
  run: AnalysisRunSummary;
  title: string;
}

/** R194, R196: the run in progress among all sessions (the filter may hide its session). The server runs one at a time. */
export function runningRun(items: SessionItem[]): RunningSession | null {
  for (const item of items) {
    const run = item.runs.find((r) => isRunningStatus(r.status));
    if (run) return { run, title: item.title };
  }
  return null;
}

/**
 * R196: what blocks a start. `runId` and `kind` are null when the server named no run (a start in progress); `title` when the
 * list has no such session. `kind` is what the run does: an analysis, or its explanations are written (2-14 R487).
 */
export interface Blocker {
  runId: string | null;
  title: string | null;
  kind: JobKind | null;
}

/**
 * R196: a start is blocked by the running run of the merged list or by the status's active run (business-logic-model
 * W6). The status is the server's own word, so its run comes first; its title is that of its session in the list.
 */
export function blockerOf(items: SessionItem[], activeRun: StatusResponse["activeRun"]): Blocker | null {
  if (activeRun) {
    const session = items.find((i) => i.id === activeRun.sessionId && i.workspace.id === activeRun.workspaceId) ?? items.find((i) => i.id === activeRun.sessionId);
    return { runId: activeRun.runId, title: session?.title ?? null, kind: activeRun.kind };
  }
  const running = runningRun(items);
  return running ? { runId: running.run.id, title: running.title, kind: "analysis" } : null;
}

/** A session's place in the screen: its workspace and its id. */
export const rowKeyOf = (item: SessionItem): string => `${item.workspace.id}:${item.id}`;

/**
 * R228, WCAG 2.4.3: the containers of the session list that a control can be in, innermost first, each with its heading
 * (the keeper's table, ../focusKeeper.ts): a row's start confirm (StartConfirmView), the row (SessionRow), its day
 * (SessionDay). A control outside them all (the band's 「진행 보기」, a 「세션 다시 읽기」) falls back to the h1.
 */
export const SESSION_AROUND: AroundTable = [
  [".confirm", "h4"],
  [".session", "h3"],
  [".day", "h2"],
];

/**
 * R317: the run a session's 「이어서 분석」 resumes: the one of its runs that kept results (at most one, R303; not always
 * the newest: a new analysis may have stopped before it had any), while the newest run is a failed or cancelled one.
 */
export function resumableOf(runs: AnalysisRunSummary[]): AnalysisRunSummary | null {
  const newest = runs[0];
  if (newest === undefined || (newest.status !== "failed" && newest.status !== "cancelled")) return null;
  return runs.find((r) => r.resume !== null) ?? null;
}

/**
 * R317: the run that the progress screen of a stopped run offers to resume: resumableOf the session's runs, or of the run itself
 * while they are unknown.
 */
export const resumeOfferedFor = (run: AnalysisRunSummary, runs: AnalysisRunSummary[] | null): string | null =>
  run.status === "failed" || run.status === "cancelled" ? (resumableOf(runs ?? [run])?.id ?? null) : null;

/** R233: the mark of each state. */
export function markKindOf(state: RowState): MarkKind {
  switch (state.kind) {
    case "none":
      return "none";
    case "running":
      return "run";
    case "flows":
      return "done";
    case "no_flows":
      return "empty";
    case "unverified":
      return "legacy";
    case "failed":
      return "fail";
    case "cancelled":
      return "cancel";
  }
}

/**
 * R192, R194: the calls of a run, 「모델 호출 7번 중 3번」; null until they are counted (a run writes 0 calls until it
 * analyzes). The row and the band both use this, so they say the calls at the same time.
 */
export const callsText = (run: AnalysisRunSummary): string | null => (run.totalCalls > 0 ? `모델 호출 ${run.totalCalls}번 중 ${run.completedCalls}번` : null);

/** R192: the step a running run is at; while analyzing, with its calls once they are counted. */
export function runningPhaseText(run: AnalysisRunSummary): string {
  if (!isRunningStatus(run.status)) return "";
  const calls = run.status === "analyzing" ? callsText(run) : null;
  return calls === null ? PHASE_SHORT[run.status] : `${PHASE_SHORT[run.status]}: ${calls}`;
}

export interface StatusLines {
  head: string;
  /** The look of the head: muted, the accent of a running run, or the problem color. */
  tone: "quiet" | "run" | "problem" | null;
  subs: string[];
}

/**
 * R192: the words of the state column. `previous` is latestVerifiedFlows: when its flows are not the state's own, a
 * running, failed, cancelled or unverified row says they are still there.
 */
export function statusLinesOf(state: RowState, previous: { run: AnalysisRunSummary; count: number } | null, opts: { now: number; timeZone?: string }): StatusLines {
  const at = (iso: string | null, verb: "분석" | "취소"): string[] => (iso === null ? [] : [`${formatDateTime(iso, opts.timeZone)}에 ${verb}`]);
  const earlier = previous && (state.kind === "none" || previous.run.id !== state.run.id) ? [`앞 분석의 흐름 ${previous.count}개`] : [];
  switch (state.kind) {
    case "none":
      return { head: "아직 분석하지 않았습니다", tone: "quiet", subs: [] };
    case "running":
      return { head: "분석 중", tone: "run", subs: [runningPhaseText(state.run), formatElapsed(opts.now - timeOf(state.run.startedAt)), ...earlier] };
    case "flows":
      return { head: `흐름 ${state.run.flowCount}개`, tone: null, subs: at(state.run.finishedAt, "분석") };
    case "no_flows":
      return { head: "흐름을 찾지 못했습니다", tone: null, subs: [...at(state.run.finishedAt, "분석"), NO_FLOWS_NOTE] };
    case "unverified":
      return { head: "단계를 확인하기 전 버전의 분석입니다", tone: null, subs: [...at(state.run.finishedAt, "분석"), UNVERIFIED_NOTE, ...earlier] };
    case "failed": {
      const reason = state.run.failureCode === null ? [] : [FAILURE_TEXT[state.run.failureCode].short];
      return { head: "분석하지 못했습니다", tone: "problem", subs: [...reason, ...at(state.run.finishedAt, "분석"), ...earlier] };
    }
    case "cancelled":
      return { head: "분석을 취소했습니다", tone: "quiet", subs: [...at(state.run.finishedAt, "취소"), ...earlier] };
  }
}

/** R188: the count of the list, and the session files left out. */
export function countText(total: number, shown: number, skippedFiles: number): string {
  const count = `세션 ${total}개 중 ${shown}개를 보입니다.`;
  return skippedFiles > 0 ? `${count} 읽지 못한 세션 파일 ${skippedFiles}개는 뺐습니다.` : count;
}

/** R188 */
export const moreText = (remaining: number): string => `세션 더 보기(${remaining}개 남음)`;

/** R190 */
export const dayCountText = (n: number): string => `세션 ${n}개`;

/** R190 */
export const instructionCountText = (n: number): string => `지시 ${n}개`;

/** R191: the records of the session that could not be read, or null when there are none. */
export function readProblemText(item: SessionItem): string | null {
  const n = item.unknownRecords + item.badLines;
  if (n < 1) return null;
  const versions = item.cliVersions.length > 0 ? `(Claude Code ${item.cliVersions.join(", ")})` : "";
  return `이 세션의 기록 ${n}개를 읽지 못했습니다${versions}. 분석에서 빠집니다.`;
}

/** R186: a workspace whose sessions could not be read. */
export const workspaceFailedText = (name: string): string => `${name}의 세션을 불러오지 못했습니다.`;
export const workspaceRetryText = (name: string): string => `${name} 세션 다시 읽기`;

/** R189: no session in the registered workspaces, or in the one chosen. */
export const noSessionsTitle = (workspaceName: string | null): string =>
  workspaceName === null ? "등록한 작업 폴더에서 시작한 세션이 없습니다" : `${workspaceName} 작업 폴더에서 시작한 세션이 없습니다`;

/** R189: no session matches the words. */
export const noMatchText = (query: string): string => `「${query}」에 맞는 세션이 없습니다.`;

/** R194: the title of the running band. */
export const bandTitleText = (title: string): string => `분석 중: ${title}`;

/** R193: a flow's verified steps. */
export const confirmedStepsText = (flow: { countedSteps: number; confirmedSteps: number }): string => `단계 ${flow.countedSteps}개 중 ${flow.confirmedSteps}개 확인됨`;

/** R193: the replaced flows of earlier analyses. */
export const olderFlowsText = (n: number): string => `이전 분석의 흐름 ${n}개(대체됨)`;

/** R196: what the screen knows of the status: the active run, and a count that makes an open confirm judge its block again. */
export interface StatusKnowledge {
  activeRun: StatusResponse["activeRun"];
  judgeKey: number;
}

/** R196: a read status replaces the active run and judges again; a failed read (undefined) leaves what is known as it is. */
export function afterStatusRead(known: StatusKnowledge, read: StatusResponse["activeRun"] | undefined): StatusKnowledge {
  return read === undefined ? known : { activeRun: read, judgeKey: known.judgeKey + 1 };
}
