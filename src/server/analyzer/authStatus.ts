import type { AnalyzerLogin } from "../../shared/api";
import { allowlistedEnv } from "../env";
import { captureClaude, findClaude } from "./claudeBinary";

// R314-R316: whether the analyzer's claude is signed in, as `claude auth status --json` says. The answer also names the
// account's email and organization: only the three fields below are taken from it, and its text goes nowhere, not even
// into an error.

const TIMEOUT_MS = 5000;
const MAX_CHARS = 64 * 1024;
const PLANS = ["pro", "max", "team", "enterprise"] as const;
const UNKNOWN: AnalyzerLogin = { state: "unknown" };

/** R315: a value that is not known is not passed on. */
export function loginOf(stdout: string): AnalyzerLogin {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout);
  } catch {
    return UNKNOWN;
  }
  if (typeof raw !== "object" || raw === null) return UNKNOWN;
  const { loggedIn, authMethod, subscriptionType } = raw as Record<string, unknown>;
  if (loggedIn === false) return { state: "signed_out" };
  if (loggedIn !== true || typeof authMethod !== "string") return UNKNOWN;
  if (authMethod !== "claude.ai") return { state: "signed_in", subscription: false, plan: null };
  return { state: "signed_in", subscription: true, plan: PLANS.find((p) => p === subscriptionType) ?? null };
}

export interface LoginReaderDeps {
  env: NodeJS.ProcessEnv;
  claudeFallbacks?: string[];
  timeoutMs?: number;
}

export class LoginReader {
  private pending: Promise<AnalyzerLogin> | null = null;
  private readonly stop = new AbortController();

  constructor(private readonly deps: LoginReaderDeps) {}

  /** R316: one claude at a time; calls that overlap share its answer. Never rejects. */
  read(): Promise<AnalyzerLogin> {
    this.pending ??= this.ask().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  /** The server stops: ends the claude that runs, and starts no more. */
  shutdown(): void {
    this.stop.abort();
  }

  private async ask(): Promise<AnalyzerLogin> {
    try {
      const path = findClaude(this.deps.env, this.deps.claudeFallbacks);
      if (path === null) return UNKNOWN;
      const r = await captureClaude(path, ["auth", "status", "--json"], allowlistedEnv(this.deps.env), {
        timeoutMs: this.deps.timeoutMs ?? TIMEOUT_MS,
        maxChars: MAX_CHARS,
        signal: this.stop.signal,
      });
      // Signed out, it answers with an exit code that is not 0.
      return r === null ? UNKNOWN : loginOf(r.stdout);
    } catch {
      return UNKNOWN;
    }
  }
}
