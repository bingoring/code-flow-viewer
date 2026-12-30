import { describe, expect, it } from "vitest";
import type { requestJson } from "../../src/web/api";
import { stopExplaining } from "../../src/web/stopExplaining";

type Answer = Awaited<ReturnType<typeof requestJson>>;

describe("R477, R484, R486: stopping the explanations", () => {
  const stop = async (answer: Answer): Promise<[boolean, unknown[]]> => {
    const sent: unknown[] = [];
    const send = (async (path: string, init: { method?: string }) => {
      sent.push([init.method, path]);
      return answer;
    }) as typeof requestJson;
    return [await stopExplaining("run/a", send), sent];
  };
  const refused = (status: number | null): Answer => ({ ok: false, status, body: null }) as Answer;

  it("R477: the job is stopped, not the analysis", async () => {
    expect(await stop({ ok: true, status: 200, value: {} })).toEqual([true, [["POST", "/api/analyses/run%2Fa/explanations/cancel"]]]);
  });

  it("R484: one that has ended already is no failure; without a session the app says so itself", async () => {
    for (const status of [409, 404, 401]) expect((await stop(refused(status)))[0]).toBe(true);
  });

  it("R484: it may still go on when the server did not answer or could not do it", async () => {
    for (const status of [null, 500, 503]) expect((await stop(refused(status)))[0]).toBe(false);
  });
});
