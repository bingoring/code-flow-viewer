import { randomBytes } from "node:crypto";
import { keysEqual } from "./security";

export interface OpenTokensOptions {
  ttlMs?: number;
  max?: number;
  now?: () => number;
}

// R17: single-use tokens, 10 minutes, at most 20 alive (oldest dropped first).
export class OpenTokens {
  private readonly tokens = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly now: () => number;

  constructor(opts: OpenTokensOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 600_000;
    this.max = opts.max ?? 20;
    this.now = opts.now ?? Date.now;
  }

  issue(): string {
    const now = this.now();
    for (const [t, expires] of this.tokens) if (expires <= now) this.tokens.delete(t);
    const token = randomBytes(32).toString("base64url");
    this.tokens.set(token, now + this.ttlMs);
    while (this.tokens.size > this.max) {
      const oldest = this.tokens.keys().next().value as string;
      this.tokens.delete(oldest);
    }
    return token;
  }

  consume(token: string | undefined): boolean {
    if (token === undefined) return false;
    const expires = this.tokens.get(token);
    if (expires === undefined) return false;
    this.tokens.delete(token);
    return expires > this.now();
  }
}

export class WebSessions {
  private readonly ids = new Set<string>();
  /**
   * R373: a browser sends the cookie to every port of 127.0.0.1, so whoever serves another port can learn it. This goes
   * only to the page that /open leads to, which stores it where pages of other ports cannot read it.
   */
  readonly pageKey = randomBytes(32).toString("base64url");

  create(): string {
    const id = randomBytes(32).toString("base64url");
    this.ids.add(id);
    return id;
  }

  has(ids: readonly string[]): boolean {
    return ids.some((id) => this.ids.has(id));
  }

  isPageKey(given: unknown): boolean {
    return typeof given === "string" && keysEqual(given, this.pageKey);
  }
}
