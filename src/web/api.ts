import { pageHeaders } from "./pageKey";

/** `at`: when the read failed, in milliseconds (R323). */
export type JsonOutcome<T> = { kind: "ok"; value: T } | { kind: "no_session" } | { kind: "not_found" } | { kind: "error"; at: number };

/** R323: when a read failed; null when it did not, is not there yet, or says what it says for good (a lost session, 404). */
export const failedAtOf = (o: JsonOutcome<unknown> | null): number | null => (o?.kind === "error" ? o.at : null);

/** R323: the time to say for reads of which some did not bring what they were to: the first failure's, else now. */
export const triedAt = (...reads: JsonOutcome<unknown>[]): number => reads.map(failedAtOf).find((at) => at !== null) ?? Date.now();

/** GET a JSON API path of this server. A network failure, an aborted request and a bad body are all "error". */
export async function getJson<T>(path: string, signal?: AbortSignal): Promise<JsonOutcome<T>> {
  try {
    const res = await fetch(path, { credentials: "same-origin", headers: pageHeaders(), signal });
    if (res.status === 401) return { kind: "no_session" };
    if (res.status === 404) return { kind: "not_found" };
    if (!res.ok) return { kind: "error", at: Date.now() };
    return { kind: "ok", value: (await res.json()) as T };
  } catch {
    return { kind: "error", at: Date.now() };
  }
}

/** An answer of this server with its status and error body kept: a 404 or 409 says which one it is (R197, R198). */
export type HttpResult<T> =
  | { ok: true; status: number; value: T }
  /** `status` is null when no answer came; `body` is the JSON object of the answer, if it had one. */
  | { ok: false; status: number | null; body: Record<string, unknown> | null };

/**
 * A JSON request to this server (R133, R373: same origin, cookie and page key, no other host). A POST or a DELETE (R210) sends `body` as
 * JSON. A success without a JSON body, a network failure and an aborted request are failures.
 */
export async function requestJson<T>(
  path: string,
  init: { method?: "GET" | "POST" | "DELETE"; body?: unknown; signal?: AbortSignal } = {},
  fetchFn: (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> = (url, i) => fetch(url, i),
): Promise<HttpResult<T>> {
  const withBody = init.body !== undefined;
  let res: Awaited<ReturnType<typeof fetchFn>>;
  try {
    res = await fetchFn(path, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      headers: withBody ? { ...pageHeaders(), "content-type": "application/json" } : pageHeaders(),
      body: withBody ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });
  } catch {
    return { ok: false, status: null, body: null };
  }
  let parsed: unknown = null;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  const body = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  if (res.ok && body !== null) return { ok: true, status: res.status, value: body as T };
  return { ok: false, status: res.status, body };
}

/** R176: the answer of a lost session, as getJson's no_session: the screen says how to open it again. */
export const isNoSession = (res: HttpResult<unknown>): boolean => !res.ok && res.status === 401;
