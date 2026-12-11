import { describe, expect, it } from "vitest";
import { classifyRecord, instructionOf, UnknownCounter } from "../../../src/server/sessions/records";

describe("classifyRecord", () => {
  it("R59: consumed, ignored and unknown record classes", () => {
    for (const type of ["user", "assistant", "attachment", "system", "file-history-snapshot", "file-history-delta", "custom-title", "summary"]) {
      expect(classifyRecord({ type })).toEqual({ kind: "consumed", type });
    }
    for (const type of ["api-request", "session-owner", "queue-operation", "agent-name", "relocated"]) {
      expect(classifyRecord({ type })).toEqual({ kind: "ignored" });
    }
    expect(classifyRecord({ type: "brand-new" })).toEqual({ kind: "unknown", name: "brand-new" });
    expect(classifyRecord({ type: "bad name!" })).toEqual({ kind: "unknown", name: "(other)" });
    expect(classifyRecord({ type: 3 })).toEqual({ kind: "unknown", name: "(other)" });
    expect(classifyRecord({})).toEqual({ kind: "unknown", name: "(other)" });
    expect(classifyRecord({ type: "x".repeat(41) })).toEqual({ kind: "unknown", name: "(other)" });
  });

  it("R59: more than 50 unknown names and malformed names fold into (other)", () => {
    const c = new UnknownCounter();
    for (let i = 0; i < 55; i++) c.add(`type-${i}`);
    c.add("type-0");
    c.add("(other)");
    expect(c.total).toBe(57);
    expect(Object.keys(c.byType)).toHaveLength(51);
    expect(c.byType["type-0"]).toBe(2);
    expect(c.byType["type-50"]).toBeUndefined();
    expect(c.byType["(other)"]).toBe(6);
    const restored = UnknownCounter.from(c.byType);
    restored.add("type-60");
    restored.add("type-1");
    expect(restored.byType["(other)"]).toBe(7);
    expect(restored.byType["type-1"]).toBe(2);
    expect(restored.total).toBe(59);
  });

  it("R59: names like constructor are counted as plain keys", () => {
    const c = new UnknownCounter();
    c.add("constructor");
    c.add("constructor");
    expect(c.byType).toEqual({ constructor: 2 });
  });
});

const user = (content: unknown, extra: Record<string, unknown> = {}) => ({
  type: "user",
  timestamp: "2026-01-01T00:00:01.000Z",
  message: { role: "user", content },
  ...extra,
});
const queued = (attachment: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: "attachment",
  attachment: { type: "queued_command", commandMode: "prompt", ...attachment },
  ...extra,
});

const instructionCases: [string, Record<string, unknown>, string | null][] = [
  ["plain user text", user("결제가 가끔 실패해요"), "결제가 가끔 실패해요"],
  ["text blocks", user([{ type: "text", text: "첫째" }, { type: "text", text: "둘째" }]), "첫째 둘째"],
  ["isMeta", user("hello", { isMeta: true }), null],
  ["isCompactSummary", user("hello", { isCompactSummary: true }), null],
  ["tool_result", user([{ type: "tool_result", tool_use_id: "t1", content: "ok" }]), null],
  ["isSidechain", user("hello", { isSidechain: true }), null],
  ["task-notification", user("<task-notification>done</task-notification>"), null],
  ["bash-input", user("<bash-input>ls</bash-input>"), null],
  ["system-reminder", user("<system-reminder>x</system-reminder>"), null],
  ["local-command-stdout", user("<local-command-stdout>x</local-command-stdout>"), null],
  ["slash command with args", user("<command-name>/foo</command-name><command-args>bar</command-args>"), "/foo bar"],
  [
    "slash command with message",
    user("<command-message>foo is running…</command-message>\n<command-name>/foo</command-name>\n<command-args>bar</command-args>"),
    "/foo bar",
  ],
  ["image only", user([{ type: "image", source: {} }]), "(이미지)"],
  ["unclosed command-name is plain text", user("<command-name>/foo"), "<command-name>/foo"],
  ["slash command without args", user("<command-name>/foo</command-name>"), "/foo"],
  ["slash command with empty args", user("<command-name>/foo</command-name><command-args>  </command-args>"), "/foo"],
  ["empty text", user("   "), null],
  ["queued prompt", queued({ prompt: "그리고 로그도 봐 줘" }), "그리고 로그도 봐 줘"],
  ["queued task-notification", queued({ prompt: "<task-notification>x</task-notification>" }), null],
  ["queued isMeta", queued({ prompt: "hello", isMeta: true }), null],
  ["queued isMeta on the record", queued({ prompt: "hello" }, { isMeta: true }), null],
  ["queued empty prompt", queued({ prompt: "" }), null],
  ["queued non-prompt mode", queued({ prompt: "hello", commandMode: "bash" }), null],
  ["other attachment", { type: "attachment", attachment: { type: "file", prompt: "hello" } }, null],
  ["whitespace collapses", user("a  b\n\n c\t d"), "a b c d"],
  ["cut at 80 code points", user("가".repeat(100)), "가".repeat(80)],
  ["cut counts code points not units", user("😀".repeat(90)), "😀".repeat(80)],
  ["assistant record", { type: "assistant", message: { content: "hi" } }, null],
];

describe("instructionOf", () => {
  it.each(instructionCases)("R65: %s", (_name, record, want) => expect(instructionOf(record, null)?.preview ?? null).toBe(want));

  it("R65: at is the record timestamp, else the last seen one, else null", () => {
    expect(instructionOf(user("a"), "2025-12-31T00:00:00.000Z")?.at).toBe("2026-01-01T00:00:01.000Z");
    const noTime = { type: "user", message: { role: "user", content: "a" } };
    expect(instructionOf(noTime, "2025-12-31T00:00:00.000Z")?.at).toBe("2025-12-31T00:00:00.000Z");
    expect(instructionOf(noTime, null)?.at).toBeNull();
  });

  it("R65: source and the full text are kept", () => {
    const long = "가".repeat(100);
    expect(instructionOf(user(long), null)).toMatchObject({ source: "user", text: long });
    expect(instructionOf(queued({ prompt: "q" }), null)).toMatchObject({ source: "queued", text: "q", preview: "q" });
  });
});
