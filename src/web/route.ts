export type Route = { page: "home" } | { page: "flow"; flowId: number } | { page: "unknown" };

const FLOW = /^#\/flows\/([1-9][0-9]*)$/;

/** R129: the hash decides the screen; the server's paths and 404 rule stay as they are. */
export function parseRoute(hash: string): Route {
  if (hash === "" || hash === "#" || hash === "#/") return { page: "home" };
  const m = FLOW.exec(hash);
  if (!m) return { page: "unknown" };
  const flowId = Number(m[1]);
  return Number.isSafeInteger(flowId) ? { page: "flow", flowId } : { page: "unknown" };
}
