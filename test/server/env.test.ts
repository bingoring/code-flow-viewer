import { it, expect } from "vitest";
import { allowlistedEnv } from "../../src/server/env";

it("keeps only the seven allowlisted variables (R4)", () => {
  expect(allowlistedEnv({ HOME: "/h", PATH: "/p", FOO: "x", CLAUDECODE: "1", LANG: "C" })).toEqual({ HOME: "/h", PATH: "/p", LANG: "C" });
});
