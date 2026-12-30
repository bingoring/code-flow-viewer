// What the header says of the explanations of a flow (2-14 R484). Pure.
import type { FlowExplanationsResponse } from "../../shared/api";
import { EXPLAIN_FAILURE_TEXT } from "../../shared/labels";

export type ExplainView =
  | { kind: "running"; text: string }
  /** Steps are left. `text`: why the last job did not get to them. */
  | { kind: "offer"; text: string | null; button: string }
  | { kind: "done"; text: string | null };

/** Nothing is said before the answer comes. */
export const NOTHING_TO_SAY: ExplainView = { kind: "done", text: null };

export function explainViewOf({ steps: { total, done, skipped }, job }: FlowExplanationsResponse): ExplainView {
  if (total - done - skipped <= 0) {
    return { kind: "done", text: skipped > 0 ? `단계 ${skipped}개는 코드를 찾을 수 없거나 분석한 뒤에 바뀌어 설명하지 않음` : null };
  }
  // A job on another flow of the run changes nothing here.
  const last = job?.covers ? job : null;
  if (last?.status === "running") return { kind: "running", text: `코드 설명을 쓰는 중: 단계 ${total - skipped}개 가운데 ${done}개` };
  const why = last?.status === "failed" && last.failureCode !== null ? `: ${EXPLAIN_FAILURE_TEXT[last.failureCode]}` : "";
  return { kind: "offer", text: last?.status === "failed" ? `코드 설명을 마치지 못함${why}` : null, button: done > 0 ? "나머지 설명 만들기" : "코드 설명 만들기" };
}
