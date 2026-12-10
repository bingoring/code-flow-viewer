import { describe, it, expect } from "vitest";
import { APP_NAME, appVersion } from "../../src/shared/version";

describe("version", () => {
  it("is <package version>+dev when not built (R12)", () => {
    expect(APP_NAME).toBe("code-flow-viewer");
    expect(appVersion()).toBe("0.1.0+dev");
  });
});
