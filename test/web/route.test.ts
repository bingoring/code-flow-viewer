import { describe, it, expect } from "vitest";
import { parseRoute } from "../../src/web/route";

describe("R129: parseRoute", () => {
  it("R129: an empty hash and #/ are the first page", () => {
    expect(parseRoute("")).toEqual({ page: "home" });
    expect(parseRoute("#/")).toEqual({ page: "home" });
    expect(parseRoute("#")).toEqual({ page: "home" });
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
