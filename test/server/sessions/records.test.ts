import { describe, expect, it } from "vitest";
import { classifyRecord, cutCodePoints, instructionOf, MARKER_TEXTS, UnknownCounter } from "../../../src/server/sessions/records";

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

  describe("leading system-reminder blocks", () => {
    const rem = (t = "ctx") => `<system-reminder>${t}</system-reminder>`;
    it("R65: one reminder before the task leaves the task as the instruction", () => {
      expect(instructionOf(user(`${rem()}\n\nfix the parser`), null)).toMatchObject({ source: "user", text: "fix the parser", preview: "fix the parser" });
    });
    it("R65: two reminders before the task are both stripped", () => {
      expect(instructionOf(user(`${rem("a")}\n${rem("b")}\n  add a test`), null)).toMatchObject({ text: "add a test", preview: "add a test" });
    });
    it("R65: reminder blocks as separate text blocks are stripped too", () => {
      const rec = user([{ type: "text", text: rem() }, { type: "text", text: "do it" }]);
      expect(instructionOf(rec, null)?.text).toBe("do it");
    });
    it("R65: a reminder alone is not an instruction", () => {
      expect(instructionOf(user(`${rem()}\n`), null)).toBeNull();
    });
    it("R65: an unclosed reminder is not an instruction", () => {
      expect(instructionOf(user("<system-reminder>ctx and then the task"), null)).toBeNull();
      expect(instructionOf(user(`${rem()}\n<system-reminder>open`), null)).toBeNull();
    });
    it("R65: a reminder followed by a task-notification is not an instruction", () => {
      expect(instructionOf(user(`${rem()}<task-notification>x</task-notification>`), null)).toBeNull();
    });
    it("R65: a reminder followed by a slash command gives the slash-command preview", () => {
      expect(instructionOf(user(`${rem()}<command-name>/x</command-name><command-args>y</command-args>`), null)?.preview).toBe("/x y");
      expect(instructionOf(user(`${rem()}<command-name>/x</command-name>`), null)?.preview).toBe("/x");
    });
    it("R65: a reminder followed by a marker reply is not an instruction", () => {
      expect(instructionOf(user(`${rem()}[Request interrupted by user]`), null)).toBeNull();
    });
    it("R65: a queued prompt with a leading reminder keeps the task", () => {
      expect(instructionOf(queued({ prompt: `${rem()}\nlater task` }), null)).toMatchObject({ source: "queued", text: "later task" });
      expect(instructionOf(queued({ prompt: rem() }), null)).toBeNull();
    });
  });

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

  it("R65: the marker list is the 11 texts of Agent SDK 0.3.337, in order", () => {
    expect(MARKER_TEXTS).toHaveLength(11);
    expect(MARKER_TEXTS[0]).toBe("[Request interrupted by user]");
    expect(MARKER_TEXTS[4]).toBe("[Request interrupted by user for tool use]");
    expect(MARKER_TEXTS[8]).toBe(
      "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed.",
    );
  });

  it("R65: a string content that starts with a marker is a marker reply, not an instruction", () => {
    for (const m of MARKER_TEXTS) {
      expect(instructionOf(user(m), null)).toBeNull();
      expect(instructionOf(user(`${m} and more`), null)).toBeNull();
    }
    // startsWith without trimming, as the SDK does
    expect(instructionOf(user(` ${MARKER_TEXTS[0]}`), null)?.preview).toBe(MARKER_TEXTS[0]);
  });

  it("R65: text blocks that all start with a marker are a marker reply", () => {
    expect(instructionOf(user([{ type: "text", text: "[Request interrupted by user]" }]), null)).toBeNull();
    expect(
      instructionOf(
        user([
          { type: "text", text: "[Request interrupted by user for tool use]" },
          { type: "text", text: "[This turn ended before it finished.]" },
        ]),
        null,
      ),
    ).toBeNull();
  });

  it("R65: a marker text block mixed with real text or an image stays an instruction", () => {
    const mixed = instructionOf(user([{ type: "text", text: "[Request interrupted by user]" }, { type: "text", text: "real" }]), null);
    expect(mixed).toMatchObject({ source: "user", text: "[Request interrupted by user]\nreal" });
    const withImage = instructionOf(user([{ type: "text", text: "[Request interrupted by user]" }, { type: "image", source: {} }]), null);
    expect(withImage).not.toBeNull();
  });

  it("R65: a marker in a queued prompt is not a marker reply (the rule covers user records only)", () => {
    expect(instructionOf(queued({ prompt: "[Request interrupted by user]" }), null)?.preview).toBe("[Request interrupted by user]");
  });
});

// The implementation before the prefix-only change, kept here as the oracle: outputs must not change.
const oldCut = (s: string, max: number): string => {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join("");
};
const oldSlashCommand = (text: string): string | null => {
  const t = text.trimStart();
  if (!t.startsWith("<command-name>") && !t.startsWith("<command-message>")) return null;
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(t)?.[1]?.trim();
  if (!name) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t)?.[1]?.trim();
  return args ? `${name} ${args}` : name;
};
const oldPreview = (text: string): string => oldCut((oldSlashCommand(text) ?? text).replace(/\s+/g, " ").trim(), 80);

// Deterministic pseudo-random strings over pieces that stress code points and whitespace.
const PIECES = ["a", "b", "가", "😀", " ", "   ", "\n", "\t", "\r\n", " ", "　", " ", "﻿", "\ud83d", "\ude00", "x́"];
function strings(seed: number, count: number, maxPieces: number): string[] {
  let s = seed >>> 0;
  const next = (n: number): number => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s % n;
  };
  return Array.from({ length: count }, () => Array.from({ length: next(maxPieces) }, () => PIECES[next(PIECES.length)]!).join(""));
}

describe("code point cutting reads only the prefix it needs", () => {
  it("R60/R65/R66: cutCodePoints gives the same result as the whole-string version", () => {
    const inputs = [...strings(1, 400, 60), "", "😀".repeat(5), "ab😀", "a\ud83d", "\ude00b"];
    for (const s of inputs) {
      for (const max of [0, 1, 2, 3, 5, 10, 40, 80]) expect([s, max, cutCodePoints(s, max)]).toEqual([s, max, oldCut(s, max)]);
    }
    expect(cutCodePoints("a😀b", 2)).toBe("a😀"); // an astral character at the cut stays whole
  });

  it("R65: the instruction preview gives the same result as collapsing the whole text first", () => {
    const preview = (text: string) => instructionOf(user(text), null)?.preview;
    const inputs = [
      ...strings(7, 400, 120),
      "a".repeat(79) + " \n\t b", // the collapsed space is the 80th code point
      "a".repeat(80) + "   ",
      "😀".repeat(79) + " 　가나",
      "가 😀\t\n".repeat(200_000), // a long input
      " ".repeat(100_000) + "end",
      "<command-name>/review</command-name>\n<command-args>" + "x  y\n".repeat(50) + "</command-args>",
      "  <command-message>review</command-message>\n<command-name>/review</command-name>",
    ];
    const tags = ["command-name", "command-args", "command-message"].flatMap((t) => [`<${t}>`, `</${t}>`]);
    for (const picks of strings(11, 400, 14)) inputs.push(`<command-name>${Array.from(picks, (c) => tags[c.codePointAt(0)! % 7] ?? "/x").join("")}`);
    for (const text of inputs) {
      const got = preview(text);
      if (got === undefined) continue; // not an instruction (blank)
      expect([text.slice(0, 40), got]).toEqual([text.slice(0, 40), oldPreview(text)]);
    }
  });

  it("R374: a text full of tags that are never closed is read once, not once for each tag", () => {
    for (const text of ["<command-name>".repeat(100_000), `<command-name>/x</command-name>${"<command-args>".repeat(100_000)}`]) {
      const started = performance.now();
      expect(instructionOf(user(text), null)?.preview).toMatch(/^(<command-name>|\/x$)/);
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });
});
