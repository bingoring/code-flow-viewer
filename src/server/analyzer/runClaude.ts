import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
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

function errCode(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  return err?.code ?? err?.message ?? String(e);
}

// `<prefix> <tail>` of at most `max` chars; the tail is cut from the front so the latest stderr survives.
export function withTail(prefix: string, tail: string, max = 500): string {
  const room = max - prefix.length - 1;
  const t = room > 0 ? tail.slice(-room) : "";
  return t === "" ? prefix.slice(0, max) : `${prefix} ${t}`;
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
  }, KILL_GRACE_MS); // not unref'd: the process must stay alive until SIGKILL escalation fires (R31)
}

export function runClaude(call: AnalyzerCall, deps: { claudePath: string; env: NodeJS.ProcessEnv }): Promise<AnalyzerOutcome> {
  const started = Date.now();
  let toolCalls = 0;
  const fail = (failure: FailureCode, detail: string): AnalyzerOutcome => ({
    ok: false, failure, detail, durationMs: Date.now() - started, toolCalls,
  });
  if (call.signal?.aborted) return Promise.resolve(fail("cancelled", "시작 전에 취소됨"));

  return new Promise((resolve) => {
    let finished = false;
    let sawInit = false;
    let result: Record<string, unknown> | null = null;
    let stderrTail = Buffer.alloc(0);
    let timer: NodeJS.Timeout | undefined;

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(deps.claudePath, buildClaudeArgs(call), {
        cwd: call.cwd,
        env: allowlistedEnv(deps.env),
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (e) {
      resolve(fail("process_exit", `실행 오류(${errCode(e)})`));
      return;
    }

    const onAbort = (): void => finish(fail("cancelled", "취소됨"));
    function finish(outcome: AnalyzerOutcome): void {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      call.signal?.removeEventListener("abort", onAbort);
      if (child.pid !== undefined && groupAlive(child.pid)) killGroup(child.pid);
      resolve(outcome);
    }

    child.on("error", (e) => finish(fail("process_exit", `실행 오류(${errCode(e)})`)));
    child.stderr?.on("data", (d: Buffer) => {
      stderrTail = Buffer.concat([stderrTail, d]).subarray(-STDERR_TAIL_BYTES);
    });
    timer = setTimeout(() => finish(fail("timeout", `시간 초과(${call.timeoutMs}ms)`)), call.timeoutMs);
    call.signal?.addEventListener("abort", onAbort, { once: true });

    if (!child.stdin || !child.stdout) {
      finish(fail("process_exit", "표준 입출력 파이프 없음"));
      return;
    }
    child.stdin.on("error", (e) => finish(fail("process_exit", `표준 입력 쓰기 오류(${errCode(e)})`)));
    try {
      if (child.pid !== undefined) call.onSpawn?.(child.pid);
    } catch (e) {
      finish(fail("process_exit", `onSpawn 오류(${errCode(e)})`));
      return;
    }
    child.stdin.end(call.prompt);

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
        const how = code !== null ? `끝 코드 ${code}` : `신호 ${signal}`;
        finish(fail("process_exit", withTail(how, stderrTail.toString("utf8").trim())));
      }
    });
  });
}
