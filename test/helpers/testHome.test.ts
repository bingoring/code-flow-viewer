import { describe, it, expect } from "vitest";
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { makeTestHome } from "./testHome";

describe("makeTestHome (R40)", () => {
  it("isolates HOME and PATH", () => {
    const t = makeTestHome();
    try {
      expect(t.home.startsWith(realpathSync(tmpdir()))).toBe(true);
      expect(Object.keys(t.env).sort()).toEqual(["HOME", "LANG", "LOGNAME", "PATH", "SHELL", "TMPDIR", "USER"]);
      const dirs = t.env.PATH!.split(":");
      expect(dirs).toEqual([t.fakeBin, join(t.home, "node-bin"), "/usr/bin", "/bin"]);
      expect(realpathSync(join(t.home, "node-bin", "node"))).toBe(realpathSync(process.execPath));
      for (const d of dirs) expect(d.startsWith(homedir() + "/")).toBe(false);
      for (const d of dirs.slice(1)) expect(existsSync(join(d, "claude"))).toBe(false);
    } finally {
      t.cleanup();
    }
    expect(existsSync(t.home)).toBe(false);
  });
});
