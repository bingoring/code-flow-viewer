// The progress of an analysis (2-6 domain-entities §2.8). Task 9 needs only the short step names; the steps of the
// progress screen come with it (task 10).
import type { AnalysisRunStatus } from "../../shared/api";

/** The statuses of a run that has not ended (2-3), in the order a run goes through them. */
export const RUNNING_STATUSES = ["queued", "reading_session", "preparing_code", "analyzing", "verifying"] as const;
export type RunningStatus = (typeof RUNNING_STATUSES)[number];

export function isRunningStatus(status: AnalysisRunStatus): status is RunningStatus {
  return (RUNNING_STATUSES as readonly string[]).includes(status);
}

/**
 * R192, R194: the short name of the step a running run is at. Only a running run has one, so the ended statuses have no
 * name here (the spec gives none, and nothing draws them).
 */
export const PHASE_SHORT: Record<RunningStatus, string> = {
  queued: "시작 준비",
  reading_session: "세션 읽기",
  preparing_code: "코드 준비",
  analyzing: "코드 분석",
  verifying: "단계 확인",
};
