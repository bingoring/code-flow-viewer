import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { FailureCode } from "../../shared/api";
import { allowlistedEnv } from "../env";
import { checkInit, countToolUses, parseStreamLine } from "./streamJson";

export interface AnalyzerCall {
  prompt: string;
  jsonSchema: object;
  cwd: string;
  addDirs?: string[];
  model?: string;
  maxTurns?: number;
  timeoutMs: number;
  signal?: AbortSignal;
  onProgress?: (p: { toolCalls: number }) => void;
  /** Called right after spawn; the pid equals the process group id (R27). */
  onSpawn?: (pid: number) => void;
}

export type AnalyzerOutcome =
  | { ok: true; structuredOutput: unknown; numTurns: number | null; durationMs: number; toolCalls: number }
  | { ok: false; failure: FailureCode; detail: string; durationMs: number; toolCalls: number };

/** Fixed argument list (R26). */
export function buildClaudeArgs(call: AnalyzerCall): string[] {
  const args = [
    "-p", "--restricted", "--safe-mode", "--strict-mcp-config", "--tools", "Read,Grep,Glob",
    "--no-session-persistence", "--output-format", "stream-json", "--verbose",
    "--json-schema", JSON.stringify(call.jsonSchema),
  ];
  for (const d of call.addDirs ?? []) args.push("--add-dir", d);
  if (call.model !== undefined) args.push("--model", call.model);
  if (call.maxTurns !== undefined) args.push("--max-turns", String(call.maxTurns));
  return args;
}

const STDERR_TAIL_BYTES = 4096;
const KILL_GRACE_MS = 3000;

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

// SIGTERM the process group, SIGKILL after 3 seconds if it is still alive (R31).
function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    return;
  }
  setTimeout(() => {
    if (!groupAlive(pid)) return;
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // already gone
    }
  }, KILL_GRACE_MS).unref();
}

export function runClaude(call: AnalyzerCall, deps: { claudePath: string; env: NodeJS.ProcessEnv }): Promise<AnalyzerOutcome> {
  const started = Date.now();
  let toolCalls = 0;
  const fail = (failure: FailureCode, detail: string): AnalyzerOutcome => ({
    ok: false, failure, detail, durationMs: Date.now() - started, toolCalls,
  });
  if (call.signal?.aborted) return Promise.resolve(fail("cancelled", "cancelled before start"));

  return new Promise((resolve) => {
    let finished = false;
    let sawInit = false;
    let result: Record<string, unknown> | null = null;
    let stderrTail = Buffer.alloc(0);
    let timer: NodeJS.Timeout | undefined;

    const child = spawn(deps.claudePath, buildClaudeArgs(call), {
      cwd: call.cwd,
      env: allowlistedEnv(deps.env),
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const onAbort = (): void => finish(fail("cancelled", "cancelled"));
    function finish(outcome: AnalyzerOutcome): void {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      call.signal?.removeEventListener("abort", onAbort);
      if (child.pid !== undefined && groupAlive(child.pid)) killGroup(child.pid);
      resolve(outcome);
    }

    const errDetail = (e: Error): string => (e as NodeJS.ErrnoException).code ?? e.message;
    child.on("error", (e) => finish(fail("process_exit", errDetail(e))));
    child.stdin.on("error", (e) => finish(fail("process_exit", errDetail(e))));
    child.stderr.on("data", (d: Buffer) => {
      stderrTail = Buffer.concat([stderrTail, d]).subarray(-STDERR_TAIL_BYTES);
    });
    if (child.pid !== undefined) call.onSpawn?.(child.pid);
    child.stdin.end(call.prompt);

    timer = setTimeout(() => finish(fail("timeout", `timed out after ${call.timeoutMs}ms`)), call.timeoutMs);
    call.signal?.addEventListener("abort", onAbort, { once: true });

    createInterface({ input: child.stdout }).on("line", (line) => {
      if (finished) return;
      const msg = parseStreamLine(line);
      if (msg === null) return;
      if (msg.type === "system" && msg.subtype === "init" && !sawInit) {
        sawInit = true;
        const c = checkInit(msg);
        if (!c.ok) finish(fail("start_check_failed", c.detail));
      } else if (msg.type === "assistant") {
        const n = countToolUses(msg);
        if (n > 0) {
          toolCalls += n;
          call.onProgress?.({ toolCalls });
        }
      } else if (msg.type === "result") {
        result = msg;
      }
    });

    child.on("close", (code, signal) => {
      if (finished) return;
      if (result !== null && !sawInit) {
        finish(fail("start_check_failed", "시작 메시지(system/init)를 받지 못했습니다."));
      } else if (result !== null) {
        const r = result;
        if (r.subtype === "success" && r.is_error !== true && "structured_output" in r) {
          const numTurns = typeof r.num_turns === "number" ? r.num_turns : null;
          finish({ ok: true, structuredOutput: r.structured_output, numTurns, durationMs: Date.now() - started, toolCalls });
        } else {
          const text = typeof r.result === "string" ? r.result.slice(0, 200) : "";
          finish(fail("schema_mismatch", `${String(r.subtype)} ${text}`.trim()));
        }
      } else {
        const tail = stderrTail.toString("utf8").slice(-500);
        finish(fail("process_exit", `${code !== null ? `exit code ${code}` : `signal ${signal}`} ${tail}`.trim()));
      }
    });
  });
}
