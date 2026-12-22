import { describe, it, expect } from "vitest";
import { documentTitleOf, parseRoute, routeKey, type Route } from "../../src/web/route";

describe("R129: parseRoute", () => {
  it("R129: an empty hash and #/ are the first page", () => {
    expect(parseRoute("")).toEqual({ page: "sessions" });
    expect(parseRoute("#/")).toEqual({ page: "sessions" });
    expect(parseRoute("#")).toEqual({ page: "sessions" });
  });
  it("R129: #/flows/<positive integer> is a flow", () => {
    expect(parseRoute("#/flows/12")).toEqual({ page: "flow", flowId: 12 });
  });
  it("R129: anything else is unknown", () => {
    for (const h of ["#/flows/0", "#/flows/abc", "#/flows/12/x", "#/flows/", "#/flows/-3", "#/flows/1.5", "#/flows/012", "#/flows/99999999999999999999", "#other"]) {
      expect([h, parseRoute(h)]).toEqual([h, { page: "unknown" }]);
    }
  });
});

const RUN = "0f8e2c4a-1b3d-4e5f-8a9b-c0d1e2f3a4b5";

describe("R173: the address of each screen", () => {
  it("R173: the table of addresses", () => {
    const table: [string, Route][] = [
      ["", { page: "sessions" }],
      ["#/", { page: "sessions" }],
      ["#/settings", { page: "settings" }],
      [`#/analyses/${RUN}`, { page: "analysis", runId: RUN }],
      [`#/analyses/${RUN.toUpperCase()}`, { page: "analysis", runId: RUN }],
      [`#/ANALYSES/${RUN}`, { page: "unknown" }], // only the hex of the id is read in either case
      ["#/analyses/abc", { page: "unknown" }],
      ["#/flows/3", { page: "flow", flowId: 3 }],
      ["#/x", { page: "unknown" }],
    ];
    for (const [hash, route] of table) expect([hash, parseRoute(hash)]).toEqual([hash, route]);
  });

  it("R173: a run id that is no UUID, or more than the address, is unknown", () => {
    for (const h of [`#/analyses/${RUN}/x`, `#/analyses/${RUN.slice(0, -1)}`, `#/analyses/${RUN.replaceAll("-", "")}`, "#/analyses/", "#/analyses", "#/settings/", "#/settings/x", `#/analyses/${RUN.replace("0", "g")}`]) {
      expect([h, parseRoute(h)]).toEqual([h, { page: "unknown" }]);
    }
  });

  it("R173: the key of the screen differs for every run and every flow, so another run starts the screen anew", () => {
    const other = "1f8e2c4a-1b3d-4e5f-8a9b-c0d1e2f3a4b5";
    expect(routeKey({ page: "analysis", runId: RUN })).toBe(`analysis:${RUN}`);
    expect(routeKey({ page: "analysis", runId: RUN })).not.toBe(routeKey({ page: "analysis", runId: other }));
    expect(routeKey({ page: "flow", flowId: 3 })).toBe("flow:3");
    expect(routeKey({ page: "flow", flowId: 3 })).not.toBe(routeKey({ page: "flow", flowId: 4 }));
    expect(routeKey({ page: "sessions" })).toBe("sessions");
    expect(routeKey({ page: "settings" })).toBe("settings");
    expect(routeKey({ page: "unknown" })).toBe("unknown");
    // The same run in capitals is the same screen: the title and the state of the screen stay (App keys them so).
    expect(routeKey(parseRoute(`#/analyses/${RUN.toUpperCase()}`))).toBe(routeKey(parseRoute(`#/analyses/${RUN}`)));
  });

  it("R173: the title of the document for each screen", () => {
    const table: [Route, string | undefined, string][] = [
      [{ page: "sessions" }, undefined, "세션 - code-flow-viewer"],
      [{ page: "analysis", runId: RUN }, "장바구니 합계 고치기", "분석: 장바구니 합계 고치기 - code-flow-viewer"],
      [{ page: "analysis", runId: RUN }, undefined, "분석 - code-flow-viewer"],
      [{ page: "analysis", runId: RUN }, "", "분석 - code-flow-viewer"],
      [{ page: "settings" }, undefined, "설정 - code-flow-viewer"],
      // The flow screen names the document after its flow once it is read (2-5).
      [{ page: "flow", flowId: 3 }, undefined, "code-flow-viewer"],
      [{ page: "flow", flowId: 3 }, "주문 결제", "주문 결제 - code-flow-viewer"], // R235
      [{ page: "unknown" }, undefined, "code-flow-viewer"],
    ];
    for (const [route, title, expected] of table) expect([route, title, documentTitleOf(route, title)]).toEqual([route, title, expected]);
  });
});
