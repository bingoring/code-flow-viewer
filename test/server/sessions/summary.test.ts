import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { makeTestHome } from "../../helpers/testHome";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { readJsonLines } from "../../../src/server/sessions/lineReader";
import {
  SUMMARY_VERSION,
  continueSummary,
  emptySummaryState,
  toSummary,
} from "../../../src/server/sessions/summary";

const homes: { cleanup(): void }[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) h.cleanup();
});
function newHome() {
  const t = makeTestHome();
  homes.push(t);
  return t;
}
const CWD = "/work/acme/example-shop";

describe("session summary", () => {
  it("R61: summary fields from a built session", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD, branch: "main", version: "2.1.334" });
    s.user("결제가 가끔 실패해요");
    s.queued("그리고 로그도 봐 줘");
    s.toolUse("Bash", { command: "ls" });
    s.customTitle("결제 실패 수정");
    s.customTitle("결제 실패 다시 수정");
    s.record({ type: "session-owner", accountUuid: "acct-123", organizationUuid: "org-456" });
    s.rawLine("{not json");
    const { file, sessionId } = s.write();
    const { state, nextOffset } = await continueSummary(file, 0, emptySummaryState());
    const summary = toSummary(sessionId, file, state, { hasSubagents: false, sizeBytes: readFileSync(file).length });
    expect(nextOffset).toBe(readFileSync(file).length);
    expect(summary).toMatchObject({
      id: sessionId,
      file,
      title: "결제 실패 다시 수정",
      firstPrompt: "결제가 가끔 실패해요",
      cwds: [CWD],
      branches: ["main"],
      cliVersions: ["2.1.334"],
      instructionCount: 2,
      hasSubagents: false,
      unknownRecords: 0,
      badLines: 1,
    });
    expect(summary.startedAt).toBe("2026-01-01T00:00:00.000Z");
    // the ignored session-owner line (7th line, 6 s) is the last record and moves endedAt
    expect(summary.endedAt).toBe(new Date(Date.parse("2026-01-01T00:00:00.000Z") + 6000).toISOString());
    expect(SUMMARY_VERSION).toBe(2);
  });

  it("R61: ignored and unknown records at the start and the end move startedAt and endedAt", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.record({ type: "mode", mode: "x" });
    s.record({ type: "brand-new-kind" });
    s.user("지시");
    s.record({ type: "brand-new-kind" });
    s.record({ type: "queue-operation" });
    const { file } = s.write();
    const { state } = await continueSummary(file, 0, emptySummaryState());
    expect(state.startedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(state.endedAt).toBe("2026-01-01T00:00:04.000Z");
    // an instruction without its own timestamp is dated by the last record before it (R65)
    const noTime = new SessionBuilder({ home: t.home, cwd: CWD });
    noTime.record({ type: "session-owner" });
    noTime.record({ type: "user", timestamp: undefined, message: { role: "user", content: "x" } });
    const w = noTime.write();
    const r = await continueSummary(w.file, 0, emptySummaryState());
    expect(r.state.instructionCount).toBe(1);
    expect(r.state.endedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("R61: title falls back to the last summary record, then the first instruction cut at 40, then (제목 없음)", async () => {
    const t = newHome();
    const run = async (build: (s: SessionBuilder) => void) => {
      const s = new SessionBuilder({ home: t.home, cwd: CWD });
      build(s);
      const { file } = s.write();
      return (await continueSummary(file, 0, emptySummaryState())).state.title;
    };
    expect(
      await run((s) => {
        s.user("hello");
        s.record({ type: "summary", summary: "첫 요약" });
        s.record({ type: "summary", summary: "마지막 요약" });
      }),
    ).toBe("마지막 요약");
    expect(await run((s) => s.user("가".repeat(100)))).toBe("가".repeat(40));
    expect(await run((s) => s.record({ type: "mode", mode: "x" }))).toBe("(제목 없음)");
  });

  it("R60/R61: customTitle and summaryTitle are stored cut to 40 code points; the title is unchanged", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("hello");
    s.customTitle("😀".repeat(45));
    s.record({ type: "summary", summary: "요".repeat(60) });
    const { file } = s.write();
    const { state } = await continueSummary(file, 0, emptySummaryState());
    expect(state.customTitle).toBe("😀".repeat(40));
    expect(state.summaryTitle).toBe("요".repeat(40));
    expect(state.title).toBe("😀".repeat(40));
  });

  it("R61: cwds and branches stop at 20, cliVersions at 10", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    for (let i = 0; i < 25; i++) s.record({ type: "user", cwd: `/w/${i}`, gitBranch: `b${i}`, version: `1.0.${i}`, message: { role: "user", content: "x" } });
    s.record({ type: "user", cwd: "/w/0", gitBranch: "b0", version: "1.0.0", message: { role: "user", content: "y" } });
    const { file } = s.write();
    const { state } = await continueSummary(file, 0, emptySummaryState());
    expect(state.cwds).toHaveLength(20);
    expect(state.branches).toHaveLength(20);
    expect(state.cliVersions).toHaveLength(10);
    expect(state.cwds[0]).toBe("/w/0");
    expect(state.cliVersions.at(-1)).toBe("1.0.9");
  });

  it("R61: continuing from every line boundary gives the same state as one full read", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD, branch: "main", version: "2.1.334" });
    s.user("첫 지시");
    s.toolUse("Bash", { command: "ls" });
    for (let i = 0; i < 55; i++) s.record({ type: `new-kind-${i}` });
    s.record({ type: "summary", summary: "요약" });
    s.queued("추가 지시");
    s.rawLine("{bad");
    s.record({ type: "user", cwd: "/other", gitBranch: "dev", version: "2.2.0", message: { role: "user", content: "다음" } });
    const { file } = s.write();
    const full = await continueSummary(file, 0, emptySummaryState());
    expect(full.state.unknownRecords).toBe(55);
    expect(Object.keys(full.state.unknownTypes)).toHaveLength(51);
    const boundaries: number[] = [];
    for await (const item of readJsonLines(file, 0)) boundaries.push(item.endOffset);
    for (const b of boundaries) {
      const first = await readUpTo(file, b);
      const rest = await continueSummary(file, first.nextOffset, JSON.parse(JSON.stringify(first.state)));
      expect(rest.state).toEqual(full.state);
      expect(rest.nextOffset).toBe(full.nextOffset);
    }
  });

  it("R61: an unfinished last line is left for the next read", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("a");
    const { file } = s.write();
    const size = readFileSync(file).length;
    const { appendFileSync } = await import("node:fs");
    appendFileSync(file, '{"type":"user"');
    const r = await continueSummary(file, 0, emptySummaryState());
    expect(r.nextOffset).toBe(size);
    expect(r.state.badLines).toBe(0);
  });

  it("R60: the state never holds session-owner or api-request fields", async () => {
    const t = newHome();
    const s = new SessionBuilder({ home: t.home, cwd: CWD });
    s.user("hi");
    s.record({ type: "session-owner", accountUuid: "acct-123", organizationUuid: "org-456" });
    s.record({ type: "api-request", account: "acct-api-789", cwd: "/secret/cwd", gitBranch: "secret-branch", version: "9.9.9" });
    const { file } = s.write();
    const { state } = await continueSummary(file, 0, emptySummaryState());
    const json = JSON.stringify(state);
    for (const leak of ["acct-123", "org-456", "acct-api-789", "/secret/cwd", "secret-branch", "9.9.9"]) {
      expect(json).not.toContain(leak);
    }
  });
});

// Reads the file as if it ended at `end` (a line boundary) by copying the head to a scratch file.
async function readUpTo(file: string, end: number) {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "cfv-head-"));
  try {
    const copy = join(dir, "head.jsonl");
    writeFileSync(copy, readFileSync(file).subarray(0, end));
    return await continueSummary(copy, 0, emptySummaryState());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
