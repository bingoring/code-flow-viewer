import { describe, expect, it, vi } from "vitest";
import { isNoSession, requestJson } from "../../src/web/api";

type Answer = { ok: boolean; status: number; json(): Promise<unknown> };
const answer = (status: number, body: unknown): Answer => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => (body === undefined ? Promise.reject(new SyntaxError("no JSON")) : body),
});
const fetchOf = (a: Answer | Error) => vi.fn(async (_url: string, _init: RequestInit): Promise<Answer> => (a instanceof Error ? Promise.reject(a) : a));

describe("R133, R197, R198: requestJson", () => {
  it("R133: a GET goes to this server's path with the cookie, and a JSON object is the value", async () => {
    const f = fetchOf(answer(200, { estimate: { estimatedCalls: 6 }, model: null }));
    expect(await requestJson("/api/workspaces/1/sessions/s/estimate", {}, f)).toEqual({ ok: true, status: 200, value: { estimate: { estimatedCalls: 6 }, model: null } });
    expect(f).toHaveBeenCalledWith("/api/workspaces/1/sessions/s/estimate", { method: "GET", credentials: "same-origin", headers: { "x-cfv-page": "" }, body: undefined, signal: undefined });
  });

  it("R198: a POST sends its body as JSON", async () => {
    const f = fetchOf(answer(202, { analysis: { id: "r" } }));
    const body = { sessionId: "s", confirm: false, expectedCalls: 6 };
    expect(await requestJson("/api/workspaces/1/analyses", { method: "POST", body }, f)).toEqual({ ok: true, status: 202, value: { analysis: { id: "r" } } });
    expect(f.mock.calls[0]![1]).toEqual({ method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-cfv-page": "" }, body: JSON.stringify(body), signal: undefined });
  });

  it("R210: a DELETE sends its body as JSON too", async () => {
    const f = fetchOf(answer(200, { deleted: { analyses: 2, flows: 5 } }));
    expect(await requestJson("/api/workspaces/3", { method: "DELETE", body: { expectedAnalyses: 2 } }, f)).toEqual({ ok: true, status: 200, value: { deleted: { analyses: 2, flows: 5 } } });
    expect(f.mock.calls[0]![1]).toEqual({ method: "DELETE", credentials: "same-origin", headers: { "content-type": "application/json", "x-cfv-page": "" }, body: '{"expectedAnalyses":2}', signal: undefined });
  });

  it("R197, R198: a refusal keeps its status and its error body", async () => {
    expect(await requestJson("/x", {}, fetchOf(answer(409, { error: "analysis_running", activeRunId: null })))).toEqual({
      ok: false,
      status: 409,
      body: { error: "analysis_running", activeRunId: null },
    });
    expect(await requestJson("/x", {}, fetchOf(answer(500, undefined)))).toEqual({ ok: false, status: 500, body: null });
    expect(await requestJson("/x", {}, fetchOf(answer(404, ["not", "an", "object"])))).toEqual({ ok: false, status: 404, body: null });
  });

  it("R133: a success without a JSON object and a network failure are failures", async () => {
    expect(await requestJson("/x", {}, fetchOf(answer(200, undefined)))).toEqual({ ok: false, status: 200, body: null });
    expect(await requestJson("/x", {}, fetchOf(answer(200, "text")))).toEqual({ ok: false, status: 200, body: null });
    expect(await requestJson("/x", {}, fetchOf(new TypeError("network")))).toEqual({ ok: false, status: null, body: null });
  });

  it("R176: 401 is a lost session, as getJson's no_session; nothing else is", async () => {
    const lost = await requestJson("/x", {}, fetchOf(answer(401, { error: "unauthorized" })));
    expect(lost).toEqual({ ok: false, status: 401, body: { error: "unauthorized" } });
    expect(isNoSession(lost)).toBe(true);
    expect(isNoSession(await requestJson("/x", {}, fetchOf(answer(403, null))))).toBe(false);
    expect(isNoSession(await requestJson("/x", {}, fetchOf(new TypeError("network"))))).toBe(false);
    expect(isNoSession({ ok: true, status: 200, value: {} })).toBe(false);
  });
});
