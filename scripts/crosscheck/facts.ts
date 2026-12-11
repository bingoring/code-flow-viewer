// Structural facts of one session or subagent file, read for the crosscheck (W6 step 3). Record shape only.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

export interface FileFacts {
  /** Uuids the SDK turns into user messages: queued_command attachments. */
  queuedIds: Set<string>;
  /** Uuids of messages a compaction boundary preserves. */
  preserved: Set<string>;
  /** Uuids of assistant tool_use records and user tool_result records. */
  toolCall: Set<string>;
  /** snapshot.timestamp of file-history-snapshot records before the first record with a top-level timestamp. */
  snapshotTimesBeforeStart: string[];
}

export function emptyFacts(): FileFacts {
  return { queuedIds: new Set(), preserved: new Set(), toolCall: new Set(), snapshotTimesBeforeStart: [] };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function hasBlock(content: unknown, type: string): boolean {
  return Array.isArray(content) && content.some((b) => isObj(b) && b.type === type);
}

/** Collects facts record by record (file order), so a file is never held in memory as parsed records. */
export class FactsCollector {
  private readonly facts = emptyFacts();
  private readonly order: string[] = []; // uuid of every record that has one, in file order
  private readonly position = new Map<string, number>(); // first position of a uuid in `order`
  private readonly segments: { head: string; tail: string }[] = [];
  private started = false;

  add(r: Record<string, unknown>): void {
    const uuid = typeof r.uuid === "string" ? r.uuid : null;
    if (uuid !== null) {
      if (!this.position.has(uuid)) this.position.set(uuid, this.order.length);
      this.order.push(uuid);
    }
    if (!this.started && typeof r.timestamp === "string") this.started = true;
    if (!this.started && r.type === "file-history-snapshot" && isObj(r.snapshot) && typeof r.snapshot.timestamp === "string") {
      this.facts.snapshotTimesBeforeStart.push(r.snapshot.timestamp);
    }
    const message = isObj(r.message) ? r.message : null;
    if (r.type === "attachment" && isObj(r.attachment) && r.attachment.type === "queued_command") {
      const src = r.attachment.source_uuid;
      if (typeof src === "string" && src !== "") this.facts.queuedIds.add(src);
      else if (uuid !== null) this.facts.queuedIds.add(uuid);
    } else if (r.type === "system" && r.subtype === "compact_boundary" && isObj(r.compactMetadata)) {
      const meta = r.compactMetadata;
      const kept = isObj(meta.preservedMessages) ? meta.preservedMessages.uuids : undefined;
      if (Array.isArray(kept)) for (const u of kept) if (typeof u === "string") this.facts.preserved.add(u);
      const seg = meta.preservedSegment;
      if (isObj(seg) && typeof seg.headUuid === "string" && typeof seg.tailUuid === "string") {
        this.segments.push({ head: seg.headUuid, tail: seg.tailUuid });
      }
    } else if (uuid !== null && message) {
      if (r.type === "assistant" && hasBlock(message.content, "tool_use")) this.facts.toolCall.add(uuid);
      else if (r.type === "user" && hasBlock(message.content, "tool_result")) this.facts.toolCall.add(uuid);
    }
  }

  /** Resolves preserved segments (their ends may come later in the file than the boundary). */
  done(): FileFacts {
    for (const { head, tail } of this.segments) {
      const a = this.position.get(head);
      const b = this.position.get(tail);
      if (a === undefined || b === undefined) continue;
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) this.facts.preserved.add(this.order[i]!);
    }
    return this.facts;
  }
}

/** Pure helper for tests and callers that already hold parsed records. */
export function factsOfRecords(records: Record<string, unknown>[]): FileFacts {
  const c = new FactsCollector();
  for (const r of records) c.add(r);
  return c.done();
}

/** Streams the file; lines that do not parse, or are not objects, are skipped. */
export async function readFacts(file: string): Promise<FileFacts> {
  const c = new FactsCollector();
  const rl = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim() === "") continue;
    try {
      const v: unknown = JSON.parse(line);
      if (isObj(v)) c.add(v);
    } catch {
      // not JSON: skipped
    }
  }
  return c.done();
}
