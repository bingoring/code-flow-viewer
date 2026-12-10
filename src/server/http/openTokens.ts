import { randomBytes } from "node:crypto";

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

  create(): string {
    const id = randomBytes(32).toString("base64url");
    this.ids.add(id);
    return id;
  }

  has(id: string | null): boolean {
    return id !== null && this.ids.has(id);
  }
}
