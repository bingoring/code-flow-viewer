// What the progress screen says of the explanations that are written once an analysis is complete (2-14 R486). Pure.
import type { AnalysisRunDetail } from "../../shared/api";
import { EXPLAIN_FAILURE_TEXT } from "../../shared/labels";

export interface ExplainLine {
  text: string;
  /** They are written now, and that can be stopped. */
  canStop: boolean;
}

const GO_ON = "흐름을 열어 나머지를 만들 수 있습니다.";

/** Null when there is nothing to say: none are written, or all of them are there. */
export function explainLineOf({ status: run, explain }: Pick<AnalysisRunDetail, "status" | "explain">): ExplainLine | null {
  if (run !== "completed" || explain === null || explain.status === "done") return null;
  const { status, done, total, failureCode } = explain;
  if (status === "running") return { text: `코드 설명을 쓰는 중입니다. 단계 ${total}개 가운데 ${done}개를 마쳤습니다. 흐름은 지금 열어 볼 수 있습니다.`, canStop: true };
  if (done >= total) return null;
  if (status === "failed") return { text: `코드 설명을 마치지 못했습니다${failureCode === null ? "" : `: ${EXPLAIN_FAILURE_TEXT[failureCode]}`}. ${GO_ON}`, canStop: false };
  return { text: `${failureCode === "server_restart" ? "서버가 다시 시작되어 코드 설명을 멈췄습니다." : "코드 설명을 도중에 멈췄습니다."} ${GO_ON}`, canStop: false };
}

/** `asked`: until the run says that it has ended. */
export type ExplainStop = "none" | "asked" | "failed";
export const STOP_EXPLAIN_BUTTON = "설명 멈추기";
export const STOP_EXPLAIN_FAILED_TEXT = "코드 설명을 멈추지 못했습니다. 다시 누르세요.";
