import { utimesSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { compareSession, emptyReport, formatReport, hasMismatch, type CrosscheckReport } from "../../scripts/crosscheck/compare";
import { emptyFacts, type FileFacts } from "../../scripts/crosscheck/facts";
import { parseArgs, runCrosscheck, type SdkSessions } from "../../scripts/crosscheck/main";
import { makeTestHome } from "../helpers/testHome";
import { scratch } from "../helpers/scratch";
import { SessionBuilder, enc } from "../helpers/sessionBuilder";

const s = scratch();
const homes: { cleanup(): void }[] = [];
afterEach(() => {
  s.cleanup();
  for (const h of homes.splice(0)) h.cleanup();
});

const ours = (over: Partial<Parameters<typeof compareSession>[0]> = {}) => ({
  userAssistantUuids: ["a", "b", "c"],
  subagents: new Map([["x1", ["p", "q"]]]),
  title: "Example title",
  startedAt: "2026-01-01T00:00:00.000Z",
  customTitle: null,
  ...over,
});
const sdkView = (over: Partial<Parameters<typeof compareSession>[1]> = {}) => ({
  infoFound: true,
  messageUuids: ["a", "c"],
  subagents: new Map([["x1", ["q"]]]),
  ...over,
});

const mm = (o: Parameters<typeof compareSession>[0], k: Parameters<typeof compareSession>[1]) => compareSession(o, k).mismatches;
const facts = (over: Partial<FileFacts> = {}): FileFacts => ({ ...emptyFacts(), ...over });

describe("compareSession", () => {
  it("R81: no mismatch when the SDK uuids are all ours and in our order", () => {
    expect(mm(ours(), sdkView())).toEqual([]);
  });

  it("R81: compareSession reports each mismatch kind", () => {
    expect(mm(ours(), sdkView({ messageUuids: ["c", "a"] }))).toEqual(["message_order"]);
    expect(mm(ours(), sdkView({ subagents: new Map([["x2", ["q"]]]) }))).toEqual(["subagent_ids"]);
    expect(mm(ours(), sdkView({ subagents: new Map([["x1", ["q", "p"]]]) }))).toEqual(["subagent_order"]);
    expect(mm(ours(), sdkView({ customTitle: "Renamed" }))).toEqual(["title"]);
    expect(mm(ours({ customTitle: "Renamed" }), sdkView({ customTitle: "Renamed" }))).toEqual([]);
    const t = Date.parse("2026-01-01T00:00:00.000Z");
    expect(mm(ours(), sdkView({ createdAt: t + 1000 }))).toEqual([]);
    expect(mm(ours(), sdkView({ createdAt: t + 1500 }))).toEqual(["created_at"]);
    expect(mm(ours({ startedAt: null }), sdkView({ createdAt: t }))).toEqual(["created_at"]);
  });

  it("R81: not_found when getSessionInfo gave nothing, or our main session has user/assistant records and the SDK none", () => {
    expect(mm(ours(), sdkView({ infoFound: false }))).toEqual(["not_found"]);
    expect(mm(ours(), sdkView({ messageUuids: [] }))).toEqual(["not_found"]);
    expect(mm(ours({ userAssistantUuids: [] }), sdkView({ messageUuids: [] }))).toEqual([]);
  });

  it("R81/R60: a custom title over 40 code points matches our stored (cut) title; a different one does not", () => {
    const long = "결".repeat(50);
    const cut = "결".repeat(40);
    expect(mm(ours({ customTitle: cut, title: cut }), sdkView({ customTitle: long }))).toEqual([]);
    expect(mm(ours({ customTitle: cut, title: cut }), sdkView({ customTitle: "결".repeat(39) }))).toEqual(["title"]);
  });
});

describe("compareSession known differences (W6 step 3)", () => {
  const known = (o: Parameters<typeof compareSession>[0], k: Parameters<typeof compareSession>[1]) => compareSession(o, k).known;
  const noSub = { subagents: new Map<string, string[]>() };

  it("R81: queued_command uuids are removed from the SDK list and counted, not a mismatch", () => {
    const o = ours({ ...noSub, facts: facts({ queuedIds: new Set(["q1", "q2"]) }) });
    const k = sdkView({ messageUuids: ["a", "q1", "b", "q2"], subagents: new Map() });
    expect(compareSession(o, k).mismatches).toEqual([]);
    expect(compareSession(o, k).known.queued).toBe(2);
  });

  it("R81: an SDK uuid that is not ours and not queued is a mismatch", () => {
    const o = ours({ ...noSub, facts: facts({ queuedIds: new Set(["q1"]) }) });
    expect(mm(o, sdkView({ messageUuids: ["a", "zz"], subagents: new Map() }))).toEqual(["message_order"]);
  });

  it("R81: an inversion touching a preserved message is counted as compactionReorder", () => {
    const o = ours({ ...noSub, facts: facts({ preserved: new Set(["a"]) }) });
    const r = compareSession(o, sdkView({ messageUuids: ["c", "a"], subagents: new Map() }));
    expect(r.mismatches).toEqual([]);
    expect(r.known.compactionReorder).toBe(1);
  });

  it("R81: an inversion of two tool-call records is counted as parallelToolOrder", () => {
    const o = ours({ ...noSub, facts: facts({ toolCall: new Set(["a", "b"]) }) });
    const r = compareSession(o, sdkView({ messageUuids: ["b", "a"], subagents: new Map() }));
    expect(r.mismatches).toEqual([]);
    expect(r.known.parallelToolOrder).toBe(1);
  });

  it("R81: an inversion where only the earlier SDK record is preserved is known", () => {
    const o = ours({ ...noSub, facts: facts({ preserved: new Set(["c"]) }) });
    const r = compareSession(o, sdkView({ messageUuids: ["c", "a"], subagents: new Map() }));
    expect(r.mismatches).toEqual([]);
    expect(r.known.compactionReorder).toBe(1);
  });

  it("R81: a known inversion and an ordinary one in one list is a mismatch, and the known one is still counted", () => {
    const o = ours({ userAssistantUuids: ["a", "b", "c", "d"], ...noSub, facts: facts({ toolCall: new Set(["a", "b"]) }) });
    const r = compareSession(o, sdkView({ messageUuids: ["b", "a", "d", "c"], subagents: new Map() }));
    expect(r.mismatches).toEqual(["message_order"]);
    expect(r.known.parallelToolOrder).toBe(1);
  });

  it("R81: an inversion of two ordinary records is a mismatch", () => {
    expect(mm(ours({ ...noSub, facts: facts() }), sdkView({ messageUuids: ["b", "a"], subagents: new Map() }))).toEqual(["message_order"]);
  });

  it("R81: an inversion where only one record is a tool-call record is a mismatch", () => {
    const o = ours({ ...noSub, facts: facts({ toolCall: new Set(["a"]) }) });
    expect(mm(o, sdkView({ messageUuids: ["b", "a"], subagents: new Map() }))).toEqual(["message_order"]);
  });

  it("R81: a subagent is compared with that subagent file's own facts", () => {
    const sdk = sdkView({ subagents: new Map([["x1", ["q", "p"]]]) });
    // facts of the main file do not explain a subagent inversion
    expect(mm(ours({ facts: facts({ toolCall: new Set(["p", "q"]) }) }), sdk)).toEqual(["subagent_order"]);
    const o = ours({ subagentFacts: new Map([["x1", facts({ toolCall: new Set(["p", "q"]) })]]) });
    const r = compareSession(o, sdk);
    expect(r.mismatches).toEqual([]);
    expect(r.known.parallelToolOrder).toBe(1);
    const queued = ours({ subagentFacts: new Map([["x1", facts({ queuedIds: new Set(["z"]) })]]) });
    expect(compareSession(queued, sdkView({ subagents: new Map([["x1", ["z", "p"]]]) })).known.queued).toBe(1);
  });

  it("R81: created_at off by more than 1 s is known when a snapshot time before the start is within 1 s, else a mismatch", () => {
    const t = Date.parse("2026-01-01T00:00:00.000Z");
    const early = facts({ snapshotTimesBeforeStart: ["2025-12-31T23:59:00.000Z", "garbage"] });
    const r = compareSession(ours({ facts: early }), sdkView({ createdAt: t - 60_000 + 900 }));
    expect(r.mismatches).toEqual([]);
    expect(r.known.snapshotStart).toBe(1);
    expect(mm(ours({ facts: early }), sdkView({ createdAt: t - 60_000 + 2000 }))).toEqual(["created_at"]);
    expect(mm(ours({ startedAt: null, facts: early }), sdkView({ createdAt: t - 60_000 }))).toEqual([]);
  });

  it("R81: the report shows the new counts and known differences never make hasMismatch true", () => {
    const r: CrosscheckReport = {
      ...emptyReport(),
      ambiguousIds: 2,
      retriedWithoutDir: 3,
      known: { queued: 4, compactionReorder: 5, parallelToolOrder: 6, snapshotStart: 7 },
    };
    const out = formatReport(r);
    expect(out).toContain("SDK와 비교하지 않은 세션(같은 id가 여러 폴더에 있음): 2개");
    expect(out).toContain("dir 없이 다시 찾은 세션: 3개");
    expect(out).toContain("알려진 차이(다름으로 세지 않음): 대기열 메시지 4개, 압축 보존 재배치 5개, 병렬 도구 호출 순서 6개, 앞선 백업 기록의 시각 7개");
    expect(out.indexOf("알려진 차이")).toBeLessThan(out.indexOf("SDK와 다른 세션 수:"));
    expect(hasMismatch(r)).toBe(false);
  });
});

it("R81: the report has counts and 8-character id prefixes, never message text or paths", () => {
  const r: CrosscheckReport = {
    ...emptyReport(),
    sessions: 2,
    instructions: 3,
    activities: 5,
    fileEdits: 4,
    afterKnown: 3,
    afterUnknown: { no_base: 1 },
    unknownTypes: { relocated: 2, "/Users/someone/SECRET-TEXT": 1 },
    mismatches: { ...emptyReport().mismatches, message_order: ["0123456789abcdef-0123"] },
  };
  // Fields a caller might wrongly attach must not leak either.
  const withExtras = { ...r, text: "SECRET-TEXT", path: "/Users/someone" } as CrosscheckReport;
  const out = formatReport(withExtras);
  expect(out).not.toContain("SECRET-TEXT");
  expect(out).not.toContain("/Users/someone");
  expect(out).toContain("01234567");
  expect(out).not.toContain("012345678");
  expect(out).toContain("relocated 2");
  expect(out).toContain("no_base 1");
});

it("R81: parseArgs needs --workspace and a positive integer --limit", () => {
  expect(parseArgs([])).toBeNull();
  expect(parseArgs(["--workspace"])).toBeNull();
  expect(parseArgs(["--workspace", "/w", "--limit", "0"])).toBeNull();
  expect(parseArgs(["--workspace", "/w"])).toEqual({ workspace: "/w", limit: 20 });
  expect(parseArgs(["--workspace", "/w", "--limit", "3"])).toEqual({ workspace: "/w", limit: 3 });
});

describe("runCrosscheck against the real SDK functions on a test home", () => {
  async function setup() {
    const t = makeTestHome();
    homes.push(t);
    const workspace = s.realDir("cfv-cc-ws-");
    const b = new SessionBuilder({ home: t.home, cwd: workspace });
    b.user("첫 지시");
    b.assistant("답");
    b.user("둘째 지시");
    b.assistant("끝");
    const sub = b.subagent("a1b2c3", { agentType: "Explore", description: "look" });
    sub.user("sub task");
    sub.assistant("sub done");
    b.write();
    // A session of another folder must not be compared.
    new SessionBuilder({ home: t.home, cwd: "/work/acme/example-other" }).user("other").assistant("x").write();
    // The SDK locates its projects folder through CLAUDE_CONFIG_DIR; pin it to the test home.
    const prev = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = `${t.home}/.claude`;
    const sdk = (await import("@anthropic-ai/claude-agent-sdk")) as unknown as SdkSessions;
    return { t, workspace, sdk, restore: () => (prev === undefined ? delete process.env.CLAUDE_CONFIG_DIR : (process.env.CLAUDE_CONFIG_DIR = prev)) };
  }

  it("R81: a well-formed session matches the SDK", async () => {
    const { t, workspace, sdk, restore } = await setup();
    try {
      const report = await runCrosscheck({ home: t.home, workspace, limit: 20, sdk });
      expect(report.sessions).toBe(1);
      expect(report.instructions).toBe(2);
      expect(Object.values(report.mismatches).flat()).toEqual([]);
    } finally {
      restore();
    }
  });

  it("R81: an SDK view with the main messages in another order is reported as message_order", async () => {
    const { t, workspace, sdk, restore } = await setup();
    try {
      const flipped: SdkSessions = { ...sdk, getSessionMessages: async (id, o) => (await sdk.getSessionMessages(id, o)).reverse() };
      const report = await runCrosscheck({ home: t.home, workspace, limit: 20, sdk: flipped });
      expect(report.mismatches.message_order).toHaveLength(1);
    } finally {
      restore();
    }
  });

  it("R81: --limit keeps only the newest session files by mtime", async () => {
    const { t, workspace, sdk, restore } = await setup();
    try {
      const older = new SessionBuilder({ home: t.home, cwd: workspace });
      older.user("older").assistant("a");
      const newer = new SessionBuilder({ home: t.home, cwd: workspace });
      newer.user("newer").assistant("b");
      const o = older.write();
      const n = newer.write();
      utimesSync(o.file, new Date("2026-01-01T00:00:00Z"), new Date("2026-01-01T00:00:00Z"));
      utimesSync(n.file, new Date("2099-01-01T00:00:00Z"), new Date("2099-01-01T00:00:00Z"));
      // the session made by setup() has the current mtime: older than newer, newer than older
      const asked: string[] = [];
      const spy: SdkSessions = {
        ...sdk,
        getSessionInfo: async (id, opts) => {
          asked.push(id);
          return sdk.getSessionInfo(id, opts);
        },
      };
      const report = await runCrosscheck({ home: t.home, workspace, limit: 1, sdk: spy });
      expect(report.sessions).toBe(1);
      expect(asked).toEqual([n.sessionId]);
    } finally {
      restore();
    }
  });

  it("R81: an empty subagent file is in our subagent id set too, so the SDK's listing matches", async () => {
    const { t, workspace, sdk, restore } = await setup();
    try {
      const b = new SessionBuilder({ home: t.home, cwd: workspace });
      b.user("with an empty agent").assistant("ok");
      b.subagent("emptyagent"); // writes agent-emptyagent.jsonl with no records
      b.write();
      const listed: string[][] = [];
      const spy: SdkSessions = {
        ...sdk,
        listSubagents: async (id, o) => {
          const ids = await sdk.listSubagents(id, o);
          listed.push(ids);
          return ids;
        },
      };
      const report = await runCrosscheck({ home: t.home, workspace, limit: 20, sdk: spy });
      expect(report.sessions).toBe(2);
      expect(listed.flat()).toContain("emptyagent"); // the SDK does list the empty file
      expect(report.mismatches.subagent_ids).toEqual([]);
      expect(hasMismatch(report)).toBe(false);
    } finally {
      restore();
    }
  });

  it("R81/R57: a subagent in a nested workflow folder is in both id sets (same recursive discovery)", async () => {
    const { t, workspace, sdk, restore } = await setup();
    try {
      const b = new SessionBuilder({ home: t.home, cwd: workspace });
      b.user("with a workflow agent").assistant("ok");
      const wf = b.subagent("wfagent", {}, { folder: "workflows/run-1" });
      wf.user("step").assistant("done");
      b.write();
      const listed: string[][] = [];
      const spy: SdkSessions = {
        ...sdk,
        listSubagents: async (id, o) => {
          const ids = await sdk.listSubagents(id, o);
          listed.push(ids);
          return ids;
        },
      };
      const report = await runCrosscheck({ home: t.home, workspace, limit: 20, sdk: spy });
      expect(listed.flat()).toContain("wfagent"); // the SDK searches subfolders
      expect(report.mismatches.subagent_ids).toEqual([]);
      expect(hasMismatch(report)).toBe(false);
    } finally {
      restore();
    }
  });

  it("R81: a session the SDK does not find is counted as not_found and makes the run fail", async () => {
    const { t, workspace, restore } = await setup();
    try {
      const nothing: SdkSessions = {
        getSessionInfo: async () => undefined,
        getSessionMessages: async () => [],
        listSubagents: async () => [],
        getSubagentMessages: async () => [],
      };
      const report = await runCrosscheck({ home: t.home, workspace, limit: 20, sdk: nothing });
      expect(report.sessions).toBe(1);
      expect(report.mismatches.not_found).toHaveLength(1);
      expect(hasMismatch(report)).toBe(true); // main() exits 1
      const out = formatReport(report);
      expect(out).toContain("찾지 못함: 1개");
      expect(out).toContain("결과: 다른 점이 있습니다.");
    } finally {
      restore();
    }
  });

  it("R81: the same session id in two project folders is not compared and counted as ambiguous", async () => {
    const { t, workspace, sdk, restore } = await setup();
    try {
      const sessionId = "11111111-2222-4333-8444-555555555555";
      for (const projectDir of ["-example-copy-one", "-example-copy-two"]) {
        new SessionBuilder({ home: t.home, cwd: workspace, sessionId, projectDir: `${enc(workspace)}${projectDir}` }).user("dup").assistant("x").write();
      }
      const asked: string[] = [];
      const spy: SdkSessions = {
        ...sdk,
        getSessionInfo: async (id, o) => {
          asked.push(id);
          return sdk.getSessionInfo(id, o);
        },
      };
      const report = await runCrosscheck({ home: t.home, workspace, limit: 20, sdk: spy });
      expect(report.ambiguousIds).toBe(1);
      expect(report.sessions).toBe(1); // only the session from setup()
      expect(asked).not.toContain(sessionId);
      expect(hasMismatch(report)).toBe(false);
    } finally {
      restore();
    }
  });

  it("R81/R57: a session in a long project folder that is not enc(cwd) is found after the retry without dir", async () => {
    const { t, workspace, sdk, restore } = await setup();
    try {
      const projectDir = `-${"x".repeat(210)}`; // over 200 characters: a candidate by R57, and not enc(cwd)
      const b = new SessionBuilder({ home: t.home, cwd: workspace, projectDir });
      b.user("long folder").assistant("ok");
      const { sessionId } = b.write();
      const calls: { id: string; o: { dir?: string } }[] = [];
      const spy: SdkSessions = {
        ...sdk,
        getSessionInfo: async (id, o) => {
          calls.push({ id, o });
          return sdk.getSessionInfo(id, o);
        },
      };
      const report = await runCrosscheck({ home: t.home, workspace, limit: 20, sdk: spy });
      expect(calls.filter((c) => c.id === sessionId).map((c) => "dir" in c.o)).toEqual([true, false]);
      expect(report.retriedWithoutDir).toBe(1);
      expect(report.mismatches.not_found).toEqual([]);
      expect(hasMismatch(report)).toBe(false);
    } finally {
      restore();
    }
  });

  it("R81: a queued_command attachment the SDK turns into a message is counted as known.queued", async () => {
    const { t, workspace, sdk, restore } = await setup();
    try {
      const b = new SessionBuilder({ home: t.home, cwd: workspace });
      b.user("first").assistant("ok").queued("queued prompt").assistant("after");
      b.write();
      const report = await runCrosscheck({ home: t.home, workspace, limit: 20, sdk });
      expect(hasMismatch(report)).toBe(false);
      expect(report.known.queued).toBe(1);
    } finally {
      restore();
    }
  });
});
