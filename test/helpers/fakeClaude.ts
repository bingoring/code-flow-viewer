import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestHome } from "./testHome";

export type FakeScenario = {
  name: "success" | "bad-init" | "no-init" | "hang" | "stubborn" | "exit1" | "no-structured" | "error-result" | "script";
  version?: string;
  /** Delays the --version answer, to stop the server while that stage runs. */
  versionDelayMs?: number;
  /** The --version run ignores SIGTERM, so only SIGKILL ends it (R82). */
  versionStubborn?: boolean;
  /** With name "script": the exact stdout bytes and exit code. */
  stdout?: string;
  exitCode?: number;
};

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "../fixtures/fake-claude/claude");

export function setFakeScenario(t: TestHome, scenario: FakeScenario): void {
  writeFileSync(join(t.home, ".fake-claude.json"), JSON.stringify(scenario));
}

/** Copies the fake claude into t.fakeBin and writes its scenario; returns its path. */
export function installFakeClaude(t: TestHome, scenario: FakeScenario = { name: "success" }): string {
  const dest = join(t.fakeBin, "claude");
  copyFileSync(FIXTURE, dest);
  chmodSync(dest, 0o755);
  setFakeScenario(t, scenario);
  return dest;
}

/** The pid of the last `claude --version` run, or null when none ran. */
export function readFakeClaudeVersionPid(t: TestHome): number | null {
  const f = join(t.home, ".fake-claude-version-pid");
  return existsSync(f) ? Number(readFileSync(f, "utf8")) : null;
}

export function readFakeClaudeLast(
  t: TestHome,
): { argv: string[]; envKeys: string[]; maxOutputTokens: string | null; stdin: string; cwd: string; pid: number; childPid?: number } | null {
  const f = join(t.home, ".fake-claude-last.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
}
