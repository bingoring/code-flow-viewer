import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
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
  /** Passed as CLAUDE_CODE_MAX_OUTPUT_TOKENS, the only addition to the env allowlist (R83). */
  maxOutputTokens?: number;
  /** A stdout line over this many bytes is dropped up to the next newline (R82, default 64 MiB). */
  maxLineBytes?: number;
  timeoutMs: number;
  /** How long the process may still run after its result (R30, default 5 s). */
  resultGraceMs?: number;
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
const RESULT_GRACE_MS = 5000;

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** SIGTERM the process group, SIGKILL after 3 seconds if it is still alive (R31, R82). Ignores pids that are not a real child group. */
export function killProcessGroup(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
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

const DEFAULT_MAX_LINE_BYTES = 64 * 1024 * 1024;
const AUTH_ERRORS = new Set(["authentication_failed", "oauth_org_not_allowed", "account_on_hold", "verification_required", "cloud_credential_error"]);
const AUTH_STARTUP = new Set([
  "org_signin_ended", "gateway_signin_required", "gateway_access_denied", "consumer_terms_review_in_terminal", "consumer_terms_accept_on_web",
]);
const AUTH_PHRASES = ["not logged in", "please run /login", "invalid api key"];
const USAGE_ERRORS = new Set(["rate_limit", "billing_error"]);
const USAGE_TERMINAL = new Set(["blocking_limit", "rapid_refill_breaker", "budget_exhausted"]);
const USAGE_PHRASES = ["rate limit", "usage limit", "quota exceeded"];
/** R328: the API turned down this request (too long, not valid): the next one may still be answered. */
const REQUEST_STATUS = new Set([400, 413, 422]);
const REQUEST_PHRASES = /^API Error: (?:400|413|422)\b|output token maximum|prompt is too long/i;

const hasPhrase = (text: string, phrases: string[]): boolean => {
  const t = text.toLowerCase();
  return phrases.some((p) => t.includes(p));
};

// R82: splits a byte stream at 0x0a only (not U+2028/U+2029), drops lines over maxLineBytes, flushes the unterminated tail on end.
class LineSplitter {
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private skipping = false;
  constructor(private readonly maxBytes: number, private readonly onLine: (line: string) => void) {}

  push(chunk: Buffer): void {
    let start = 0;
    while (start < chunk.length) {
      const nl = chunk.indexOf(0x0a, start);
      const end = nl === -1 ? chunk.length : nl;
      if (!this.skipping) {
        if (this.pendingBytes + (end - start) > this.maxBytes) {
          this.skipping = true;
          this.pending = [];
          this.pendingBytes = 0;
        } else if (end > start) {
          this.pending.push(chunk.subarray(start, end));
          this.pendingBytes += end - start;
        }
      }
      if (nl === -1) return;
      if (this.skipping) this.skipping = false;
      else this.emit();
      start = nl + 1;
    }
  }

  end(): void {
    if (!this.skipping && this.pendingBytes > 0) this.emit();
    this.skipping = false;
  }

  private emit(): void {
    const line = Buffer.concat(this.pending, this.pendingBytes).toString("utf8");
    this.pending = [];
    this.pendingBytes = 0;
    this.onLine(line);
  }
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
    let lastAssistantError: string | null = null;
    let lastRetryError: string | null = null;
    let lastApiStatus: number | null = null;
    let rateLimitRejected = false;
    let timer: NodeJS.Timeout | undefined;
    let grace: NodeJS.Timeout | undefined;

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(deps.claudePath, buildClaudeArgs(call), {
        cwd: call.cwd,
        env: {
          ...allowlistedEnv(deps.env),
          ...(call.maxOutputTokens !== undefined ? { CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(call.maxOutputTokens) } : {}),
        },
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
      clearTimeout(timer);
      clearTimeout(grace);
      call.signal?.removeEventListener("abort", onAbort);
      if (child.pid !== undefined && groupAlive(child.pid)) killProcessGroup(child.pid);
      resolve(outcome);
    }

    child.on("error", (e) => finish(fail("process_exit", `실행 오류(${errCode(e)})`)));
    child.stderr?.on("data", (d: Buffer) => {
      stderrTail = Buffer.concat([stderrTail, d]).subarray(-STDERR_TAIL_BYTES);
    });
    timer = setTimeout(() => (result !== null ? settle(null, null) : finish(fail("timeout", `시간 초과(${call.timeoutMs}ms)`))), call.timeoutMs);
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

    const handleLine = (line: string): void => {
      if (finished) return;
      const msg = parseStreamLine(line);
      if (msg === null) return;
      if (msg.type === "system" && msg.subtype === "init" && !sawInit) {
        sawInit = true;
        const c = checkInit(msg);
        if (!c.ok) finish(fail("start_check_failed", c.detail));
      } else if (msg.type === "system" && msg.subtype === "api_retry") {
        if (typeof msg.error === "string") lastRetryError = msg.error;
        if (typeof msg.error_status === "number") lastApiStatus = msg.error_status;
      } else if (msg.type === "assistant") {
        const n = countToolUses(msg);
        if (n > 0) {
          toolCalls += n;
          try {
            call.onProgress?.({ toolCalls });
          } catch {
            // a progress callback must not break the run (R82)
          }
        }
        if (typeof msg.error === "string") {
          lastAssistantError = msg.error;
        } else {
          // R83: a turn that came back without an error clears the earlier retry and error signals.
          lastAssistantError = null;
          lastRetryError = null;
          lastApiStatus = null;
        }
        if (typeof msg.api_error_status === "number") lastApiStatus = msg.api_error_status;
      } else if (msg.type === "rate_limit_event") {
        const info = msg.rate_limit_info !== null && typeof msg.rate_limit_info === "object" ? (msg.rate_limit_info as Record<string, unknown>) : msg;
        // overageStatus is about use beyond the plan's limit: "rejected" with status "allowed" is an account without extra usage, not a limit.
        if (info.status === "allowed" || info.status === "allowed_warning") rateLimitRejected = false;
        else if (info.status === "rejected" || info.overageStatus === "rejected") rateLimitRejected = true;
      } else if (msg.type === "result") {
        result = msg;
        // R30: the answer is here. A process that does not end, or a descendant that holds its stdout, must not cost it.
        clearTimeout(grace);
        grace = setTimeout(() => settle(null, null), call.resultGraceMs ?? RESULT_GRACE_MS);
      }
    };
    const splitter = new LineSplitter(call.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES, handleLine);
    child.stdout.on("data", (d: Buffer) => splitter.push(d));
    child.stdout.on("end", () => splitter.end());

    // R83 step 3/4/7: which kind of failure the stream showed, auth first.
    const classify = (r: Record<string, unknown> | null): "auth_failed" | "usage_limit" | null => {
      const isErr = r?.is_error === true;
      const status = typeof r?.api_error_status === "number" ? r.api_error_status : lastApiStatus;
      const text = typeof r?.result === "string" ? r.result : "";
      const startup = typeof r?.startup_failure_reason === "string" ? r.startup_failure_reason : "";
      if (
        (lastAssistantError !== null && AUTH_ERRORS.has(lastAssistantError)) ||
        (lastRetryError !== null && AUTH_ERRORS.has(lastRetryError)) ||
        AUTH_STARTUP.has(startup) ||
        (r === null && lastApiStatus === 401) ||
        (isErr && (status === 401 || hasPhrase(text, AUTH_PHRASES)))
      ) return "auth_failed";
      const terminal = typeof r?.terminal_reason === "string" ? r.terminal_reason : "";
      if (
        (lastAssistantError !== null && USAGE_ERRORS.has(lastAssistantError)) ||
        (lastRetryError !== null && USAGE_ERRORS.has(lastRetryError)) ||
        rateLimitRejected ||
        (r === null && lastApiStatus === 429) ||
        (isErr && (status === 429 || USAGE_TERMINAL.has(terminal) || hasPhrase(text, USAGE_PHRASES)))
      ) return "usage_limit";
      return null;
    };

    /** R328: the API could not answer anyone: not an answer of a wrong shape. null also when it only refused this request. */
    const apiError = (r: Record<string, unknown>): string | null => {
      if (r.is_error !== true) return null;
      const own = typeof r.api_error_status === "number" ? r.api_error_status : null;
      const text = typeof r.result === "string" ? r.result.slice(0, 200) : "";
      if (own === null && lastApiStatus === null && r.terminal_reason !== "api_error" && !text.startsWith("API Error")) return null;
      // The status of an earlier try says nothing about how the last one ended.
      if ((own !== null && REQUEST_STATUS.has(own)) || REQUEST_PHRASES.test(text)) return null;
      const status = own !== null ? `(${own})` : lastApiStatus !== null ? `(앞선 시도 ${lastApiStatus})` : "";
      return `API 오류${status}${text === "" ? "" : `: ${text}`}`;
    };

    const settle = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (finished) return;
      const r = result;
      const succeeded = r !== null && r.subtype === "success" && r.is_error !== true && "structured_output" in r;
      if (succeeded && !sawInit) {
        finish(fail("start_check_failed", "시작 메시지(system/init)를 받지 못했습니다.")); // 2-1 R28
        return;
      }
      if (r !== null && succeeded) {
        const numTurns = typeof r.num_turns === "number" ? r.num_turns : null;
        finish({ ok: true, structuredOutput: r.structured_output, numTurns, durationMs: Date.now() - started, toolCalls });
        return;
      }
      const kind = classify(r);
      const text = typeof r?.result === "string" ? r.result.slice(0, 200) : "";
      if (kind !== null) {
        finish(fail(kind, r !== null ? `${String(r.subtype)} ${text}`.trim() : withTail(kind === "auth_failed" ? "인증 실패 신호 후 종료" : "사용량 한도 신호 후 종료", stderrTail.toString("utf8").trim())));
      } else if (r !== null && !sawInit) {
        finish(fail("start_check_failed", "시작 메시지(system/init)를 받지 못했습니다."));
      } else if (r !== null) {
        const api = apiError(r);
        finish(api !== null ? fail("process_exit", api) : fail("schema_mismatch", `${String(r.subtype)} ${text}`.trim()));
      } else {
        const how = code !== null ? `끝 코드 ${code}` : `신호 ${signal}`;
        finish(fail("process_exit", withTail(how, stderrTail.toString("utf8").trim())));
      }
    };
    child.on("close", settle);
  });
}
