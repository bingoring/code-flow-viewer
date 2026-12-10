import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export interface TestHome {
  home: string;
  fakeBin: string;
  env: NodeJS.ProcessEnv;
  cleanup(): void;
}

// Isolated HOME and PATH for every test that spawns a process (R40).
export function makeTestHome(): TestHome {
  const home = mkdtempSync(join(realpathSync(tmpdir()), "cfv-test-"));
  const cleanup = (): void => {
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  };
  try {
    const fakeBin = join(home, "fake-bin");
    const nodeBin = join(home, "node-bin");
    mkdirSync(fakeBin);
    mkdirSync(nodeBin);
    symlinkSync(process.execPath, join(nodeBin, "node"));

    const user = process.env.USER || "test";
    const pathDirs = [fakeBin, nodeBin, "/usr/bin", "/bin"];
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      USER: user,
      LOGNAME: user,
      PATH: pathDirs.join(":"),
      LANG: "en_US.UTF-8",
      TMPDIR: tmpdir(),
      SHELL: "/bin/sh",
    };

    if (!home.startsWith(realpathSync(tmpdir()))) throw new Error("test HOME is not under the temp dir");
    const realHome = homedir();
    for (const d of pathDirs) {
      if (d.startsWith(realHome + "/") && !d.startsWith(home + "/")) {
        throw new Error(`PATH entry is under the real home: ${d}`);
      }
    }
    for (const d of pathDirs.slice(1)) {
      if (existsSync(join(d, "claude"))) throw new Error(`a claude binary is reachable via PATH: ${d}`);
    }
    return { home, fakeBin, env, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}
