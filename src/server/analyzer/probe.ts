import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AnalyzerLogin, ProbeResult, ServerEvent } from "../../shared/api";
import { allowlistedEnv } from "../env";
import { claudeVersion, findClaude, isVersionAtLeast, MIN_CLAUDE_VERSION } from "./claudeBinary";
import { runClaude } from "./runClaude";

export const PROBE_PROMPT = "Reply via StructuredOutput with ok=true. Do not use any other tool.";
export const PROBE_SCHEMA = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };

export class ProbeBusyError extends Error {
  constructor() {
    super("probe_running");
    this.name = "ProbeBusyError";
  }
}

export interface ProbeDeps {
  runsDir: string;
  env: NodeJS.ProcessEnv;
  claudeFallbacks?: string[];
  timeoutMs?: number;
  /** R181: told when a probe starts and when it ends (the status response changes). */
  notify?: (e: ServerEvent) => void;
  /** R316: never rejects. */
  login?: () => Promise<AnalyzerLogin>;
}

export class ProbeRunner {
  private controller: AbortController | null = null;
  private lastResult: ProbeResult | null = null;
  private stopped = false;

  constructor(private readonly deps: ProbeDeps) {}

  get running(): boolean {
    return this.controller !== null;
  }

  get last(): ProbeResult | null {
    return this.lastResult;
  }

  cancel(): void {
    this.controller?.abort();
  }

  /** R181: fire-and-forget; a failing listener never breaks the probe. */
  private emitStatus(): void {
    try {
      this.deps.notify?.({ kind: "status", data: {} });
    } catch (e) {
      console.error(`probe notify failed: ${(e as Error | null)?.name ?? "unknown"}`);
    }
  }

  /** R11: the server began to stop. Cancels the running probe and answers every later one with cancelled. */
  shutdown(): void {
    this.stopped = true;
    this.cancel();
  }

  async run(): Promise<ProbeResult> {
    if (this.stopped) {
      // R11: no process is started once stop began.
      const at = new Date().toISOString();
      const r: ProbeResult = {
        startedAt: at, finishedAt: at, claudePath: null, claudeVersion: null, outcome: "cancelled", detail: "시작 전에 취소됨", durationMs: 0, toolCalls: 0, login: null,
      };
      this.lastResult = r;
      this.emitStatus(); // R181: no probe ran, but the stored result changed
      return r;
    }
    if (this.controller !== null) throw new ProbeBusyError();
    // Set before the first await so a second call and an early cancel() are both seen.
    const controller = new AbortController();
    this.controller = controller;
    this.emitStatus(); // R181: probeRunning is now true
    const startedAt = new Date();
    const finish = (p: Pick<ProbeResult, "claudePath" | "claudeVersion" | "outcome" | "detail" | "toolCalls"> & { login?: AnalyzerLogin | null }): ProbeResult => {
      const now = new Date();
      const detail = p.detail === null ? null : p.detail.slice(0, 500); // callers keep the latest stderr within 500 chars (withTail)
      const r: ProbeResult = { startedAt: startedAt.toISOString(), finishedAt: now.toISOString(), ...p, login: p.login ?? null, detail, durationMs: now.getTime() - startedAt.getTime() };
      this.lastResult = r;
      return r;
    };
    let dir: string | null = null;
    try {
      const claudePath = findClaude(this.deps.env, this.deps.claudeFallbacks);
      if (claudePath === null) {
        return finish({ claudePath: null, claudeVersion: null, outcome: "start_check_failed", detail: "claude 실행 파일을 찾지 못했습니다.", toolCalls: 0 });
      }
      const env = allowlistedEnv(this.deps.env);
      const version = await claudeVersion(claudePath, env, controller.signal);
      if (controller.signal.aborted) {
        return finish({ claudePath, claudeVersion: version, outcome: "cancelled", detail: "취소됨", toolCalls: 0 });
      }
      if (version === null || !isVersionAtLeast(version, MIN_CLAUDE_VERSION)) {
        return finish({
          claudePath, claudeVersion: version, outcome: "start_check_failed",
          detail: `Claude Code ${MIN_CLAUDE_VERSION} 이상이 필요합니다(지금: ${version ?? "알 수 없음"}).`, toolCalls: 0,
        });
      }
      const asked = this.deps.login?.() ?? Promise.resolve(null);
      dir = join(this.deps.runsDir, `probe-${randomUUID()}`);
      mkdirSync(dir, { recursive: true });
      const out = await runClaude(
        { prompt: PROBE_PROMPT, jsonSchema: PROBE_SCHEMA, cwd: dir, maxTurns: 3, timeoutMs: this.deps.timeoutMs ?? 120_000, signal: controller.signal },
        { claudePath, env: this.deps.env },
      );
      // A cancelled probe ends at once.
      const login = !out.ok && out.failure === "cancelled" ? null : await asked;
      return out.ok
        ? finish({ claudePath, claudeVersion: version, outcome: "ok", detail: null, toolCalls: out.toolCalls, login })
        : finish({ claudePath, claudeVersion: version, outcome: out.failure, detail: out.detail, toolCalls: out.toolCalls, login });
    } finally {
      this.controller = null;
      this.emitStatus(); // R181: after the result is stored and probeRunning is false
      if (dir !== null) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch (e) {
          console.error(`probe cleanup failed: ${(e as NodeJS.ErrnoException).code ?? e}`);
        }
      }
    }
  }
}
