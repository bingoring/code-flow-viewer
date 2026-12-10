import { it, expect } from "vitest";
import { makeBuildId } from "../../scripts/build.mjs";

it("makes the build id from the UTC time (R12)", () => {
  expect(makeBuildId(new Date("2026-12-10T01:02:03Z"))).toBe("20261210010203");
});
