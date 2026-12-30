// 「멈추기」 of the explanations, in the header of a flow and on the progress screen (2-14 R469, R484, R486).
import { isNoSession, requestJson } from "./api";

/** `asked`: until the job is seen to have ended. */
export type ExplainStop = "none" | "asked" | "failed";
export const STOP_EXPLAIN_FAILED_TEXT = "코드 설명을 멈추지 못했습니다. 다시 누르세요.";

/**
 * Stops the job that explains the steps of a run, and not its analysis. False when it may still go on. 409 and 404: it has
 * ended already. Without a session nothing can be pressed again, and the header of the app says so.
 */
export async function stopExplaining(runId: string, send: typeof requestJson = requestJson): Promise<boolean> {
  const res = await send(`/api/analyses/${encodeURIComponent(runId)}/explanations/cancel`, { method: "POST" });
  return res.ok || res.status === 409 || res.status === 404 || isNoSession(res);
}
