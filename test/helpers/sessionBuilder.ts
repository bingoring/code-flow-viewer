import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { enc } from "../../src/server/sessions/projects";

export { enc };

// Builds invented Claude Code session files inside a test HOME only (R80).
// Layout: <home>/.claude/projects/<enc(cwd)>/<sessionId>.jsonl, subagents under
// <sessionId>/subagents/[<folder>/]agent-<id>.jsonl (+ .meta.json), backups under <home>/.claude/file-history/<sessionId>/.

export interface SessionBuilderOptions {
  home: string;
  cwd: string;
  branch?: string;
  version?: string;
  sessionId?: string;
  /** Project folder name; defaults to enc(cwd). */
  projectDir?: string;
  /** Time of the first line; each line then adds one second. */
  start?: string;
}

export interface ToolUseOptions {
  result?: "ok" | "error" | "missing";
  toolUseResult?: unknown;
  /** Explicit time of the tool_use line. */
  timestamp?: string;
  /** Explicit time of the tool_result line; null writes it without a timestamp. */
  resultTimestamp?: string | null;
  /** Text of the tool_result block (default "done", or an error text for result "error"). */
  resultText?: string;
}

interface Shared {
  home: string;
  cwd: string;
  branch: string;
  version: string;
  sessionId: string;
  clock: { ms: number };
}

export class SessionBuilder {
  private readonly lines: string[] = [];
  private lastUuid: string | null = null;
  private readonly subs: {
    id: string;
    builder: SessionBuilder;
    meta: { agentType: string | null; description: string | null };
    folder: string;
  }[] = [];
  private readonly backups: { name: string; content: string }[] = [];
  private readonly shared: Shared;
  private readonly agentId: string | null;
  readonly sessionId: string;
  readonly projectDir: string;

  constructor(opts: SessionBuilderOptions);
  constructor(opts: SessionBuilderOptions, internal: { shared: Shared; agentId: string });
  constructor(opts: SessionBuilderOptions, internal?: { shared: Shared; agentId: string }) {
    if (internal) {
      this.shared = internal.shared;
      this.agentId = internal.agentId;
    } else {
      this.shared = {
        home: opts.home,
        cwd: opts.cwd,
        branch: opts.branch ?? "main",
        version: opts.version ?? "2.1.334",
        sessionId: opts.sessionId ?? randomUUID(),
        clock: { ms: Date.parse(opts.start ?? "2026-01-01T00:00:00.000Z") },
      };
      this.agentId = null;
    }
    this.sessionId = this.shared.sessionId;
    this.projectDir = opts.projectDir ?? enc(this.shared.cwd);
  }

  private stamp(): string {
    const t = new Date(this.shared.clock.ms).toISOString();
    this.shared.clock.ms += 1000;
    return t;
  }

  private base(timestamp?: string): Record<string, unknown> {
    const uuid = randomUUID();
    const base = {
      uuid,
      parentUuid: this.lastUuid,
      timestamp: timestamp ?? this.stamp(),
      cwd: this.shared.cwd,
      gitBranch: this.shared.branch,
      sessionId: this.shared.sessionId,
      version: this.shared.version,
      isSidechain: this.agentId !== null,
      ...(this.agentId !== null ? { agentId: this.agentId } : {}),
    };
    this.lastUuid = uuid;
    return base;
  }

  /** A raw record; the common fields are filled in unless the record sets them. */
  record(r: Record<string, unknown>): this {
    this.lines.push(JSON.stringify({ ...this.base(), ...r }));
    return this;
  }

  /** A line written as is (for bad-line tests). */
  rawLine(line: string): this {
    this.lines.push(line);
    return this;
  }

  user(text: string): this {
    return this.record({ type: "user", message: { role: "user", content: text } });
  }

  assistant(text: string): this {
    return this.record({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
  }

  queued(prompt: string): this {
    return this.record({ type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", prompt } });
  }

  customTitle(title: string): this {
    return this.record({ type: "custom-title", customTitle: title });
  }

  /** A tool_use line and, unless result is "missing", its tool_result line. Returns the tool_use id. */
  toolUse(name: string, input: Record<string, unknown>, opts: ToolUseOptions = {}): string {
    const id = `toolu_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const assistant = {
      type: "assistant",
      ...this.base(opts.timestamp),
      message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
    };
    this.lines.push(JSON.stringify(assistant));
    const result = opts.result ?? "ok";
    if (result !== "missing") {
      const block = {
        type: "tool_result",
        tool_use_id: id,
        content: opts.resultText ?? (result === "error" ? "Error: tool failed" : "done"),
        ...(result === "error" ? { is_error: true } : {}),
      };
      const base = this.base(opts.resultTimestamp ?? undefined);
      if (opts.resultTimestamp === null) delete base.timestamp;
      this.lines.push(
        JSON.stringify({
          type: "user",
          ...base,
          message: { role: "user", content: [block] },
          ...(opts.toolUseResult !== undefined ? { toolUseResult: opts.toolUseResult } : {}),
        }),
      );
    }
    return id;
  }

  /** A file-history-snapshot record with tracked backups (name -> backupFileName). */
  snapshot(
    trackedFileBackups: Record<
      string,
      { backupFileName: string | null; version: number; backupTime?: string; realParentDir?: string }
    >,
  ): this {
    return this.record({
      type: "file-history-snapshot",
      messageId: randomUUID(),
      snapshot: { trackedFileBackups },
      isSnapshotUpdate: false,
    });
  }

  /** A file-history-delta record. */
  delta(backup: {
    path: string;
    version: number;
    backupFileName: string | null;
    backupTime?: string;
    realParentDir?: string;
  }): this {
    return this.record({ type: "file-history-delta", backup });
  }

  /** A backup file in <home>/.claude/file-history/<sessionId>/, written by write(). */
  backupFile(name: string, content: string): this {
    this.backups.push({ name, content });
    return this;
  }

  /**
   * A subagent transcript builder; its file is written together with the main one. `folder` puts it
   * in a subfolder of subagents/ (e.g. "workflows/run-1", like the agents a workflow starts).
   */
  subagent(id: string, meta: { agentType?: string; description?: string } = {}, opts: { folder?: string } = {}): SessionBuilder {
    const sub = new SessionBuilder(
      { home: this.shared.home, cwd: this.shared.cwd, projectDir: this.projectDir },
      { shared: this.shared, agentId: id },
    );
    this.subs.push({
      id,
      builder: sub,
      meta: { agentType: meta.agentType ?? null, description: meta.description ?? null },
      folder: opts.folder ?? "",
    });
    return sub;
  }

  /** Content of the file as written. */
  content(): string {
    return this.lines.length ? this.lines.join("\n") + "\n" : "";
  }

  write(): { file: string; sessionId: string; projectDir: string } {
    const home = resolve(this.shared.home);
    const claude = join(home, ".claude");
    const dir = join(claude, "projects", this.projectDir);
    const file = join(dir, `${this.sessionId}.jsonl`);
    const put = (path: string, data: string): void => {
      if (!resolve(path).startsWith(home + sep)) throw new Error("session builder wrote outside the test home");
      mkdirSync(resolve(path, ".."), { recursive: true });
      writeFileSync(path, data);
    };
    put(file, this.content());
    for (const sub of this.subs) {
      const base = join(dir, this.sessionId, "subagents", ...sub.folder.split("/").filter((p) => p !== ""), `agent-${sub.id}`);
      put(`${base}.jsonl`, sub.builder.content());
      put(`${base}.meta.json`, JSON.stringify(sub.meta));
    }
    for (const b of this.backups) put(join(claude, "file-history", this.sessionId, b.name), b.content);
    return { file, sessionId: this.sessionId, projectDir: dir };
  }
}
