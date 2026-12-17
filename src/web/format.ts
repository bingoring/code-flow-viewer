import type { ProbeResult } from "../shared/api";

export function describeProbe(r: ProbeResult): string {
  if (r.outcome === "ok") return "성공: 분석기가 오너의 로그인으로 실행되었습니다.";
  return `실패(${r.outcome}): ${r.detail ?? ""}`;
}

/** Text for a failed probe request; null means 401 (the whole screen becomes "no session"). */
export function probeRequestErrorText(status: number | null): string | null {
  if (status === 401) return null;
  if (status === 409) return "이미 분석기를 점검하는 중입니다.";
  return "분석기 점검을 요청하지 못했습니다. 잠시 뒤 다시 누르세요.";
}

export const NO_SESSION_TEXT = "화면을 열려면 열기 명령(/code-flow-viewer:open)을 실행하세요.";

export function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}
