import { utimesSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { compareSession, emptyReport, formatReport, hasMismatch, isSubsequence, type CrosscheckReport } from "../../scripts/crosscheck/compare";
import { parseArgs, runCrosscheck, type SdkSessions } from "../../scripts/crosscheck/main";
import { makeTestHome } from "../helpers/testHome";
import { scratch } from "../helpers/scratch";
import { SessionBuilder } from "../helpers/sessionBuilder";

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

it.each([
  [["a", "c"], ["a", "b", "c"], true],
  [["c", "a"], ["a", "b", "c"], false],
  [[], ["a"], true],
])("R81: isSubsequence(%j, %j) = %s", (sub, seq, want) => expect(isSubsequence(sub, seq)).toBe(want));

describe("compareSession", () => {
  it("R81: no mismatch when the SDK view is a subsequence of ours", () => {
    expect(compareSession(ours(), sdkView())).toEqual([]);
  });

  it("R81: compareSession reports each mismatch kind", () => {
    expect(compareSession(ours(), sdkView({ messageUuids: ["c", "a"] }))).toEqual(["message_order"]);
    expect(compareSession(ours(), sdkView({ subagents: new Map([["x2", ["q"]]]) }))).toEqual(["subagent_ids"]);
    expect(compareSession(ours(), sdkView({ subagents: new Map([["x1", ["q", "p"]]]) }))).toEqual(["subagent_order"]);
    expect(compareSession(ours(), sdkView({ customTitle: "Renamed" }))).toEqual(["title"]);
    expect(compareSession(ours({ customTitle: "Renamed" }), sdkView({ customTitle: "Renamed" }))).toEqual([]);
    const t = Date.parse("2026-01-01T00:00:00.000Z");
    expect(compareSession(ours(), sdkView({ createdAt: t + 1000 }))).toEqual([]);
    expect(compareSession(ours(), sdkView({ createdAt: t + 1500 }))).toEqual(["created_at"]);
    expect(compareSession(ours({ startedAt: null }), sdkView({ createdAt: t }))).toEqual(["created_at"]);
  });

  it("R81: not_found when getSessionInfo gave nothing, or our main session has user/assistant records and the SDK none", () => {
    expect(compareSession(ours(), sdkView({ infoFound: false }))).toEqual(["not_found"]);
    expect(compareSession(ours(), sdkView({ messageUuids: [] }))).toEqual(["not_found"]);
    expect(compareSession(ours({ userAssistantUuids: [] }), sdkView({ messageUuids: [] }))).toEqual([]);
  });

  it("R81/R60: a custom title over 40 code points matches our stored (cut) title; a different one does not", () => {
    const long = "결".repeat(50);
    const cut = "결".repeat(40);
    expect(compareSession(ours({ customTitle: cut, title: cut }), sdkView({ customTitle: long }))).toEqual([]);
    expect(compareSession(ours({ customTitle: cut, title: cut }), sdkView({ customTitle: "결".repeat(39) }))).toEqual(["title"]);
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
});
