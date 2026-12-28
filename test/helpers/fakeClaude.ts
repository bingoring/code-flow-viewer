import { chmodSync, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestHome } from "./testHome";

export type FakeScenario = {
  name: "success" | "bad-init" | "no-init" | "hang" | "stubborn" | "exit1" | "no-structured" | "error-result" | "script" | "analyzer";
  version?: string;
  /** Delays the --version answer, to stop the server while that stage runs. */
  versionDelayMs?: number;
  /** The --version run ignores SIGTERM, so only SIGKILL ends it (R82). */
  versionStubborn?: boolean;
  /** With name "script": the exact stdout bytes and exit code. */
  stdout?: string;
  exitCode?: number;
  /** With name "script": after stdout, the process does not end, or leaves a process in another group that holds stdout for 6 s. */
  after?: "hang" | "holder";
  /** With name "analyzer": what each call does by key ("flow", "batch-<k>", "explain-<k>") and attempt number (default "ok"). */
  steps?: Record<string, ("ok" | "mismatch" | "hang" | "auth" | "usage" | "overloaded" | "bad" | "exit")[]>;
  /** With name "analyzer": the flow call's `flows` answer (default []). */
  flows?: unknown[];
  /** With name "analyzer": files (absolute path to new text) that are written while the flow call runs. */
  editsDuringFlow?: Record<string, string>;
  /** With name "analyzer": each batch call waits this long before answering. */
  batchDelayMs?: number;
  /** With name "analyzer": what an explaining call says of a step by its name (default: nothing). */
  explanations?: Record<string, Record<string, unknown>>;
  /** With name "analyzer": the whole answer of an explaining call by key. */
  explainRaw?: Record<string, unknown>;
  /** With name "analyzer": files (absolute path to new text) that are written while an explaining call runs. */
  editsDuringExplain?: Record<string, string>;
  /** With name "analyzer": each explaining call waits this long before answering. */
  explainDelayMs?: number;
  /** With name "analyzer": fields that replace the default batch answer item of a seq (e.g. kind "edit" with targets). */
  batchActivities?: Record<number, Record<string, unknown>>;
  /** What `auth status` prints (default: signed in with a Max subscription, with PRIVATE_MARKER in every private field). */
  auth?: { stdout?: string; exitCode?: number; delayMs?: number };
};

/** In every field of the fake `auth status` answer that must never leave the server (2-10 R314). */
export const PRIVATE_MARKER = "PRIVATE-MARKER";

/** The `claude auth` runs, in order. */
export function readFakeClaudeAuthRuns(t: TestHome): { argv: string[]; pid: number; envKeys: string[] }[] {
  const f = join(t.home, ".fake-claude-auth.jsonl");
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as { argv: string[]; pid: number; envKeys: string[] });
}

export interface FakeAnalyzerCall {
  key: string;
  attempt: number;
  pid: number;
  event: "start" | "end";
  at: number;
}

/** The start/end lines of every analyzer-scenario call, in the order they were written. */
export function readFakeAnalyzerCalls(t: TestHome): FakeAnalyzerCall[] {
  const f = join(t.home, ".fake-claude-calls.jsonl");
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as FakeAnalyzerCall);
}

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
