import type { ProbeResult } from "../shared/api";
import { FAILURE_TEXT } from "../shared/labels";

/**
 * R220: what a probe says: its head sentence and the items of the meta row under it (R190). A probe that passed has the
 * version (left out when unknown), when it ran and how long it took; one that failed has the short text of its failure
 * (R204), which the screen draws with what to do.
 */
export function describeProbe(r: ProbeResult, timeZone?: string): { text: string; meta: string[] } {
  if (r.outcome !== "ok") return { text: FAILURE_TEXT[r.outcome].short, meta: [] };
  const meta = [r.claudeVersion !== null ? `Claude Code ${r.claudeVersion}` : null, `${formatDateTime(r.finishedAt, timeZone)}에 점검`, `${(Math.round(Math.max(0, r.durationMs) / 100) / 10).toFixed(1)}초 걸림`];
  return { text: "점검을 통과했습니다.", meta: meta.filter((m): m is string => m !== null) };
}

/** R220: text for a failed probe request; null means 401 (the whole screen becomes "no session"). */
export function probeRequestErrorText(status: number | null): string | null {
  if (status === 401) return null;
  if (status === 409) return "이미 점검하고 있습니다.";
  return "분석기 점검을 요청하지 못했습니다. 잠시 뒤 다시 누르세요.";
}

export const NO_SESSION_TEXT = "화면을 열려면 열기 명령(/code-flow-viewer:open)을 실행하세요.";

export function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

/** Formats a valid time with the options; a value that is no time is shown as it came (Intl throws on an invalid date). */
function formatWith(iso: string, options: Intl.DateTimeFormatOptions, timeZone: string | undefined): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("ko-KR", { ...options, timeZone }).format(d);
}

/** R177: 「12월 17일 16:05」 in the browser's time zone (or the one given). */
export function formatDateTime(iso: string, timeZone?: string): string {
  return formatWith(iso, { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, timeZone);
}

/** R177, R190: the clock alone, 「16:05」. */
export function formatClock(iso: string, timeZone?: string): string {
  return formatWith(iso, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }, timeZone);
}

/** R177: how long something took, 「{분}분 {초}초」 or 「{초}초」 under a minute. */
export function formatDuration(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  if (seconds < 60) return `${seconds}초`;
  return `${Math.floor(seconds / 60)}분 ${seconds % 60}초`;
}

/** R208, R230: how often a screen computes the time gone by again (outside any live region). */
export const ELAPSED_TICK_MS = 30_000;

/** R177: the time gone by while something runs, 「{분}분째」 or 「1분 안」 under a minute. */
export function formatElapsed(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  return minutes < 1 ? "1분 안" : `${minutes}분째`;
}
