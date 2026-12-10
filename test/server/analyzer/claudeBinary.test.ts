import { describe, it, expect, afterEach } from "vitest";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { installFakeClaude } from "../../helpers/fakeClaude";
import { findClaude, claudeVersion, isVersionAtLeast, DEFAULT_CLAUDE_FALLBACKS } from "../../../src/server/analyzer/claudeBinary";

let t: TestHome; afterEach(() => t?.cleanup());

describe("claudeBinary", () => {
  it("finds claude on PATH first, then <HOME>/.local/bin (R24)", () => {
    t = makeTestHome(); const fake = installFakeClaude(t);
    expect(findClaude({ PATH: t.env.PATH, HOME: t.home }, [])).toBe(fake);
    expect(findClaude({ PATH: "/usr/bin:/bin", HOME: t.home }, [])).toBeNull();
    mkdirSync(join(t.home, ".local/bin"), { recursive: true });
    copyFileSync(fake, join(t.home, ".local/bin/claude"));
    expect(findClaude({ PATH: "/usr/bin:/bin", HOME: t.home }, [])).toBe(join(t.home, ".local/bin/claude"));
    expect(DEFAULT_CLAUDE_FALLBACKS).toEqual(["/opt/homebrew/bin/claude", "/usr/local/bin/claude"]);
  });

  it("reads the version and compares it (R25)", async () => {
    t = makeTestHome(); const fake = installFakeClaude(t, { name: "success", version: "2.1.100" });
    expect(await claudeVersion(fake, t.env as Record<string, string>)).toBe("2.1.100");
    expect(isVersionAtLeast("2.1.248", "2.1.248")).toBe(true);
    expect(isVersionAtLeast("2.1.247", "2.1.248")).toBe(false);
    expect(isVersionAtLeast("2.2.0", "2.1.248")).toBe(true);
    expect(isVersionAtLeast("10.0.0", "2.1.248")).toBe(true);
  });
});
