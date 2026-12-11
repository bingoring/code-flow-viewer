import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readFacts } from "../../scripts/crosscheck/facts";
import { scratch } from "../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

async function factsOf(lines: (Record<string, unknown> | string)[], tail = "\n") {
  const file = join(s.dir("cfv-facts-"), "x.jsonl");
  writeFileSync(file, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + tail);
  return readFacts(file);
}

describe("readFacts (W6 step 3)", () => {
  it("R81: queued_command attachments give source_uuid, or the record uuid when it is missing or empty", async () => {
    const f = await factsOf([
      { type: "attachment", uuid: "r1", attachment: { type: "queued_command", source_uuid: "s1" } },
      { type: "attachment", uuid: "r2", attachment: { type: "queued_command" } },
      { type: "attachment", uuid: "r3", attachment: { type: "queued_command", source_uuid: "" } },
      { type: "attachment", uuid: "r4", attachment: { type: "other", source_uuid: "s4" } },
    ]);
    expect([...f.queuedIds].sort()).toEqual(["r2", "r3", "s1"]);
  });

  it("R81: a compact boundary lists preservedMessages uuids", async () => {
    const f = await factsOf([
      { type: "system", subtype: "compact_boundary", uuid: "b1", compactMetadata: { preservedMessages: { uuids: ["m1", "m2", 3] } } },
      { type: "system", subtype: "other", uuid: "b2", compactMetadata: { preservedMessages: { uuids: ["no"] } } },
    ]);
    expect([...f.preserved].sort()).toEqual(["m1", "m2"]);
  });

  it("R81: a preserved segment is the range of records between head and tail, even when the head comes after the tail", async () => {
    const rec = (uuid: string) => ({ type: "user", uuid, message: { role: "user", content: "x" } });
    const f = await factsOf([
      rec("u1"),
      rec("u2"),
      rec("u3"),
      rec("u4"),
      { type: "system", subtype: "compact_boundary", uuid: "b", compactMetadata: { preservedSegment: { headUuid: "u4", tailUuid: "u2" } } },
      { type: "system", subtype: "compact_boundary", uuid: "c", compactMetadata: { preservedSegment: { headUuid: "u1", tailUuid: "missing" } } },
    ]);
    expect([...f.preserved].sort()).toEqual(["u2", "u3", "u4"]);
  });

  it("R81: toolCall holds tool_use assistant and tool_result user records, not plain text records", async () => {
    const f = await factsOf([
      { type: "assistant", uuid: "a1", message: { role: "assistant", content: [{ type: "text", text: "t" }, { type: "tool_use", id: "t1" }] } },
      { type: "user", uuid: "u1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1" }] } },
      { type: "user", uuid: "u2", message: { role: "user", content: "plain text" } },
      { type: "assistant", uuid: "a2", message: { role: "assistant", content: [{ type: "text", text: "t" }] } },
      { type: "user", uuid: "u3", message: { role: "user", content: [{ type: "tool_use" }] } },
    ]);
    expect([...f.toolCall].sort()).toEqual(["a1", "u1"]);
  });

  it("R81: only snapshot times before the first top-level timestamp count; unparsable lines are skipped", async () => {
    const f = await factsOf([
      { type: "file-history-snapshot", snapshot: { timestamp: "2026-01-01T00:00:00.000Z" } },
      "{not json",
      "[1,2]",
      { type: "file-history-snapshot", snapshot: { timestamp: 5 } },
      { type: "file-history-snapshot", snapshot: { timestamp: "2026-01-01T00:00:01.000Z" } },
      { type: "user", uuid: "u1", timestamp: "2026-01-01T00:00:05.000Z", message: { role: "user", content: "x" } },
      { type: "file-history-snapshot", snapshot: { timestamp: "2026-01-01T00:00:09.000Z" } },
    ]);
    expect(f.snapshotTimesBeforeStart).toEqual(["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:01.000Z"]);
  });

  it("R58: a raw U+2028 / U+2029 inside a JSON string does not split the line", async () => {
    // JSON.stringify leaves these two characters raw in the output, like real session files do.
    const f = await factsOf([
      { type: "user", uuid: "u1", message: { role: "user", content: [{ type: "tool_result", content: "a\u2028b\u2029c" }] } },
      { type: "assistant", uuid: "a1", message: { role: "assistant", content: [{ type: "text", text: "x\u2028y\u2029z" }, { type: "tool_use", id: "t" }] } },
    ]);
    expect([...f.toolCall].sort()).toEqual(["a1", "u1"]);
  });

  it("R58: a last line without a trailing newline is ignored, like the reader", async () => {
    const rec = (uuid: string) => ({ type: "assistant", uuid, message: { role: "assistant", content: [{ type: "tool_use" }] } });
    const f = await factsOf([rec("a1"), rec("a2")], "");
    expect([...f.toolCall]).toEqual(["a1"]);
  });
});
