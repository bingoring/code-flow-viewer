// R185: what a screen reads again, and when. Outside React, so that it is tested without a DOM.
import type { ServerEvent } from "../shared/api";

/** R185: one read at a time per screen; requests during a read are merged and run once after it. */
export class ReloadQueue<Scope> {
  #pending: Scope | null = null;
  #busy = false;

  constructor(
    private readonly run: (scope: Scope) => Promise<void>,
    private readonly merge: (a: Scope, b: Scope) => Scope,
  ) {}

  get busy(): boolean {
    return this.#busy;
  }

  request(scope: Scope): void {
    if (this.#busy) {
      this.#pending = this.#pending === null ? scope : this.merge(this.#pending, scope);
      return;
    }
    this.#start(scope);
  }

  #start(scope: Scope): void {
    this.#busy = true;
    // A read reports its own failure on the screen; the queue only goes on to the next one.
    let read: Promise<void>;
    try {
      read = this.run(scope);
    } catch {
      read = Promise.resolve();
    }
    void read.catch(() => {}).then(() => this.#next());
  }

  #next(): void {
    const next = this.#pending;
    this.#pending = null;
    if (next === null) this.#busy = false;
    else this.#start(next);
  }
}

export type SessionListScope = { all: true } | { all: false; analysesOf: ReadonlySet<number> };
export type SettingsScope = { workspaces: boolean; reposOf: ReadonlySet<number>; server: boolean; model: boolean };
/**
 * R185: what one read of the progress screen covers. The run (and the flows of a completed run) is always read; `context`
 * adds its workspace (the session's title, its runs) and the status.
 */
export type ProgressScope = { context: boolean };

/** R185: everything when one request asks for it, otherwise the analyses of every workspace asked. */
export function mergeSessionListScopes(a: SessionListScope, b: SessionListScope): SessionListScope {
  if (a.all || b.all) return { all: true };
  return { all: false, analysesOf: new Set([...a.analysesOf, ...b.analysesOf]) };
}

/** R185: every part any request asked for. */
export function mergeSettingsScopes(a: SettingsScope, b: SettingsScope): SettingsScope {
  return { workspaces: a.workspaces || b.workspaces, reposOf: new Set([...a.reposOf, ...b.reposOf]), server: a.server || b.server, model: a.model || b.model };
}

/** R185: the workspace and the status when any request asked for them. */
export function mergeProgressScopes(a: ProgressScope, b: ProgressScope): ProgressScope {
  return { context: a.context || b.context };
}

/**
 * R185: what a screen reads again for an event; null when the event changes nothing it reads. The session list's start
 * confirm listens to `status` and `settings` itself (R196, R197), so they read nothing of the list.
 */
export function reloadPlanOf(screen: "sessions", e: ServerEvent, ctx?: { runId?: string }): SessionListScope | null;
export function reloadPlanOf(screen: "analysis", e: ServerEvent, ctx: { runId?: string }): ProgressScope | null;
export function reloadPlanOf(screen: "settings", e: ServerEvent, ctx?: { runId?: string }): SettingsScope | null;
export function reloadPlanOf(screen: "sessions" | "analysis" | "settings", e: ServerEvent, ctx?: { runId?: string }): SessionListScope | SettingsScope | ProgressScope | null;
export function reloadPlanOf(screen: "sessions" | "analysis" | "settings", e: ServerEvent, ctx: { runId?: string } = {}): SessionListScope | SettingsScope | ProgressScope | null {
  switch (screen) {
    case "sessions":
      if (e.kind === "analysis") return { all: false, analysesOf: new Set([e.data.workspaceId]) };
      if (e.kind === "workspace") return { all: true };
      return null;
    case "analysis":
      // Its own run's events read the run; a run starting or ending (status) reads the workspace list, the workspace's
      // sessions and runs, and the status too: the names in the head, and what the start confirm of 「다시 분석」 judges
      // its block by (R196).
      if (e.kind === "analysis" && ctx.runId !== undefined && e.data.runId.toLowerCase() === ctx.runId) return { context: false };
      if (e.kind === "status") return { context: true };
      return null;
    case "settings":
      if (e.kind === "workspace") return { workspaces: true, reposOf: new Set([e.data.workspaceId]), server: false, model: false };
      if (e.kind === "status") return { workspaces: true, reposOf: new Set(), server: true, model: false };
      if (e.kind === "settings") return { workspaces: false, reposOf: new Set(), server: false, model: true };
      return null;
  }
}

/**
 * R178: the event as its kind and data came in the stream, or null when the data is not of that kind's shape (the data
 * comes as parsed JSON, unchecked). The ids are what a screen reads again by.
 */
export function serverEventOf(kind: ServerEvent["kind"], data: unknown): ServerEvent | null {
  const d = (typeof data === "object" && data !== null ? data : null) as Record<string, unknown> | null;
  if (d === null) return null;
  const isId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
  switch (kind) {
    case "analysis":
      return typeof d.runId === "string" && isId(d.workspaceId) && typeof d.sessionId === "string"
        ? { kind, data: { runId: d.runId, workspaceId: d.workspaceId, sessionId: d.sessionId } }
        : null;
    case "workspace":
      return isId(d.workspaceId) ? { kind, data: { workspaceId: d.workspaceId } } : null;
    case "status":
    case "settings":
      return { kind, data: {} };
  }
}
