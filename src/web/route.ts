export type Route =
  | { page: "sessions" }
  | { page: "analysis"; runId: string } // lowercased UUID (R173)
  | { page: "settings" }
  | { page: "flow"; flowId: number } // 2-5
  | { page: "unknown" };

const FLOW = /^#\/flows\/([1-9][0-9]*)$/;
const ANALYSIS = /^#\/analyses\/([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})$/;

/** R129, R173: the hash decides the screen; the server's paths and 404 rule stay as they are. */
export function parseRoute(hash: string): Route {
  if (hash === "" || hash === "#" || hash === "#/") return { page: "sessions" };
  if (hash === "#/settings") return { page: "settings" };
  const run = ANALYSIS.exec(hash);
  if (run) return { page: "analysis", runId: run[1]!.toLowerCase() };
  const m = FLOW.exec(hash);
  if (!m) return { page: "unknown" };
  const flowId = Number(m[1]);
  return Number.isSafeInteger(flowId) ? { page: "flow", flowId } : { page: "unknown" };
}

/** R173: the screen and its id, so that another run or flow draws its screen anew (the key of its ErrorBoundary). */
export function routeKey(route: Route): string {
  if (route.page === "analysis") return `analysis:${route.runId}`;
  if (route.page === "flow") return `flow:${route.flowId}`;
  return route.page;
}

export const APP_TITLE = "code-flow-viewer";

/** R173, R235: the title of the document. The flow screen names it after its flow once it is read, the progress screen after its session. */
export function documentTitleOf(route: Route, title?: string): string {
  if (route.page === "sessions") return `세션 - ${APP_TITLE}`;
  if (route.page === "settings") return `설정 - ${APP_TITLE}`;
  if (route.page === "analysis") return title ? `분석: ${title} - ${APP_TITLE}` : `분석 - ${APP_TITLE}`;
  return route.page === "flow" && title ? `${title} - ${APP_TITLE}` : APP_TITLE;
}
