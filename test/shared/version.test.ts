import { describe, it, expect } from "vitest";
import { APP_NAME, appVersion, isLaterVersion } from "../../src/shared/version";

describe("version", () => {
  it("is <package version>+dev when not built (R12)", () => {
    expect(APP_NAME).toBe("code-flow-viewer");
    expect(appVersion()).toBe("0.1.0+dev");
  });

  it("R383: orders built versions and analyzer versions by their numbers", () => {
    for (const [later, earlier] of [
      ["0.10.0+20261210000001", "0.9.0+20261224000000"],
      ["1.0.0+20261210000001", "0.99.99+20261224000000"],
      ["0.1.0+20261210000002", "0.1.0+20261210000001"],
      ["2.11.0-v2", "2.11.0-v1"],
      ["2.11.0-v10", "2.11.0-v9"],
      ["2.12.0-v1", "2.11.0-v7"],
    ] as const) {
      expect([later, earlier, isLaterVersion(later, earlier)]).toEqual([later, earlier, true]);
      expect([earlier, later, isLaterVersion(earlier, later)]).toEqual([earlier, later, false]);
      expect(isLaterVersion(later, later)).toBe(false);
    }
  });

  it("R383: a version without an order is neither later nor earlier", () => {
    for (const [a, b] of [["0.2.0+dev", "0.1.0+20261210000001"], ["0.2.0+20261210000001", "0.1.0+dev"], ["newer", "2.11.0-v1"], ["", ""]] as const) expect(isLaterVersion(a, b)).toBe(false);
  });
});
