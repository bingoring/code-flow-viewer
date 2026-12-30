import { describe, it, expect } from "vitest";
import type { AnalysisRunStatus, WorkspaceListItem } from "../../src/shared/api";
import { anchorsAround, fallbackOf, type FocusNode } from "../../src/web/focusKeeper";
import { PHASE_SHORT, RUNNING_STATUSES } from "../../src/web/progress/model";
import {
  afterStatusRead,
  blockerOf,
  callsText,
  copyOptionLabel,
  countText,
  dayGroupsOf,
  filterSessions,
  lastActivityOf,
  latestVerifiedFlows,
  markKindOf,
  mergeSessions,
  moreText,
  PAGE_SIZE,
  readProblemText,
  rowStateOf,
  runningRun,
  SESSION_AROUND,
  startFolderLabel,
  statusLinesOf,
  workspaceOptionsOf,
  type RowState,
  type SessionItem,
} from "../../src/web/sessions/model";
import { fakeTree } from "./focusTree";
import { item, NOTES, run, session, SHOP, uuid } from "./sessionFixtures";

const SEOUL = { timeZone: "Asia/Seoul" };
const ids = (items: SessionItem[]) => items.map((i) => `${i.workspace.id}:${i.title}`);

describe("R186: sessions of every workspace in one list", () => {
  it("R186: two workspaces merge by last activity, newest first, and the same time is ordered by id", () => {
    // The starts run the other way, so an order by start would be the reverse.
    const { items } = mergeSessions([
      {
        workspace: SHOP,
        sessions: {
          sessions: [
            session(1, { title: "a", startedAt: "2026-12-14T01:00:00.000Z", endedAt: "2026-12-15T01:00:00.000Z" }),
            session(3, { title: "c", startedAt: "2026-12-02T01:00:00.000Z", endedAt: "2026-12-17T01:00:00Z" }),
          ],
          skippedFiles: 0,
        },
        analyses: [],
      },
      {
        workspace: NOTES,
        // The same instant as c's written with other fraction digits.
        sessions: {
          sessions: [
            session(4, { title: "d", startedAt: "2026-12-13T01:00:00.000Z", endedAt: "2026-12-16T01:00:00.000Z" }),
            session(2, { title: "b", startedAt: "2026-12-01T01:00:00.000Z", endedAt: "2026-12-17T01:00:00.000Z" }),
          ],
          skippedFiles: 0,
        },
        analyses: [],
      },
    ]);
    expect(ids(items)).toEqual(["2:b", "1:c", "2:d", "1:a"]);
    expect(items[0]!.workspace).toEqual({ id: 2, name: "notes-app", root: "/home/dev/projects/notes-app" });
  });

  it("R186: a session started weeks ago and used today comes before one started and ended yesterday", () => {
    const { items } = mergeSessions([
      {
        workspace: SHOP,
        sessions: {
          sessions: [
            session(1, { title: "어제", startedAt: "2026-12-16T05:00:00.000Z", endedAt: "2026-12-16T06:00:00.000Z" }),
            session(2, { title: "오래된 세션", startedAt: "2026-11-20T05:00:00.000Z", endedAt: "2026-12-17T05:00:00.000Z" }),
          ],
          skippedFiles: 0,
        },
        analyses: [],
      },
    ]);
    expect(ids(items)).toEqual(["1:오래된 세션", "1:어제"]);
  });

  it("R186, R195: a session held where it was keeps its place, its day and its clock; the others move on", () => {
    const parts = (endedAt: string) => [
      { workspace: SHOP, sessions: { sessions: [session(1, { endedAt: "2026-12-16T05:00:00.000Z" }), session(2, { endedAt })], skippedFiles: 0 }, analyses: [] },
    ];
    const held = { row: `1:${uuid(2)}`, at: "2026-12-15T05:00:00.000Z" };
    const of = (items: SessionItem[]) => items.map((i) => [i.id, lastActivityOf(i)]);
    const active = parts("2026-12-17T05:00:00.000Z");
    expect(of(mergeSessions(active, held).items)).toEqual([[uuid(1), "2026-12-16T05:00:00.000Z"], [uuid(2), "2026-12-15T05:00:00.000Z"]]);
    expect(of(mergeSessions(active).items)).toEqual([[uuid(2), "2026-12-17T05:00:00.000Z"], [uuid(1), "2026-12-16T05:00:00.000Z"]]);
    // The same session id in another workspace is another row.
    expect(of(mergeSessions(active, { ...held, row: `2:${uuid(2)}` }).items)[0]![0]).toBe(uuid(2));
  });

  it("R186: a session without a last activity counts by its start", () => {
    const { items } = mergeSessions([
      {
        workspace: SHOP,
        sessions: {
          sessions: [
            session(1, { startedAt: "2026-12-10T01:00:00.000Z", endedAt: "2026-12-15T01:00:00.000Z" }),
            session(2, { startedAt: "2026-12-16T01:00:00.000Z", endedAt: null }),
            session(3, { startedAt: "2026-12-09T01:00:00.000Z", endedAt: "2026-12-17T01:00:00.000Z" }),
          ],
          skippedFiles: 0,
        },
        analyses: [],
      },
    ]);
    expect(items.map((i) => i.id)).toEqual([uuid(3), uuid(2), uuid(1)]);
    expect(items.map(lastActivityOf)).toEqual(["2026-12-17T01:00:00.000Z", "2026-12-16T01:00:00.000Z", "2026-12-15T01:00:00.000Z"]);
  });

  it("R186: each session gets its own runs, newest first, and the skipped files add up", () => {
    const older = run(1, 1, "failed", { startedAt: "2026-12-17T08:00:00.000Z" });
    const newer = run(2, 1, "completed", { startedAt: "2026-12-17T09:00:00.000Z", verified: true, flowCount: 2 });
    const other = run(3, 2, "cancelled");
    const { items, skippedFiles } = mergeSessions([
      { workspace: SHOP, sessions: { sessions: [session(1), session(2)], skippedFiles: 2 }, analyses: [older, other, newer] },
      { workspace: NOTES, sessions: { sessions: [session(5)], skippedFiles: 1 }, analyses: [] },
    ]);
    expect(skippedFiles).toBe(3);
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get(uuid(1))!.runs.map((r) => r.id)).toEqual([newer.id, older.id]);
    expect(byId.get(uuid(2))!.runs.map((r) => r.id)).toEqual([other.id]);
    expect(byId.get(uuid(5))!.runs).toEqual([]);
    // The file path of a session never reaches the screen (R64): an item has no `file`.
    expect(Object.keys(byId.get(uuid(1))!)).not.toContain("file");
  });

  it("R186: a session without a start time is left out (the server lists only sessions with one)", () => {
    const { items } = mergeSessions([{ workspace: SHOP, sessions: { sessions: [session(1), session(2, { startedAt: null })], skippedFiles: 0 }, analyses: [] }]);
    expect(items.map((i) => i.id)).toEqual([uuid(1)]);
  });
});

describe("R187: finding sessions", () => {
  const items = [
    item(1, [], { title: "장바구니 합계가 두 번 더해지는 버그", firstPrompt: "합계가 두 배로 나와요" }),
    item(2, [], { title: "Login timeout", firstPrompt: "로그인이 풀려요" }, NOTES),
    item(3, [], { title: "README 오타", firstPrompt: "코드 분석을 다시 해 주세요" }),
  ];
  const titles = (f: { workspaceId: number | null; query: string }) => filterSessions(items, f).map((i) => i.title);

  it("R187: no workspace and no words keep every session, in order", () => {
    expect(titles({ workspaceId: null, query: "" })).toEqual(["장바구니 합계가 두 번 더해지는 버그", "Login timeout", "README 오타"]);
  });

  it("R187: the workspace keeps its own sessions", () => {
    expect(titles({ workspaceId: 2, query: "" })).toEqual(["Login timeout"]);
    expect(titles({ workspaceId: 1, query: "" })).toEqual(["장바구니 합계가 두 번 더해지는 버그", "README 오타"]);
  });

  it("R187: words match the title or the first prompt, ignoring case and the spaces around them", () => {
    expect(titles({ workspaceId: null, query: "  login " })).toEqual(["Login timeout"]);
    expect(titles({ workspaceId: null, query: "LOGIN" })).toEqual(["Login timeout"]);
    expect(titles({ workspaceId: null, query: "두 배" })).toEqual(["장바구니 합계가 두 번 더해지는 버그"]);
    expect(titles({ workspaceId: 2, query: "합계" })).toEqual([]);
  });

  it("R187: a session id, whole or in part from 8 characters on, finds its session (any case, spaces around ignored)", () => {
    const found = (query: string, workspaceId: number | null = null) => filterSessions(items, { workspaceId, query }).map((i) => i.id);
    expect(found(uuid(2))).toEqual([uuid(2)]);
    expect(found(`  ${uuid(2).toUpperCase()} `)).toEqual([uuid(2)]);
    // Claude Code writes ids in lowercase, but a file named in capitals is a session too.
    expect(filterSessions([item(1, [], { id: uuid(1).toUpperCase() })], { workspaceId: null, query: uuid(1) })).toHaveLength(1);
    expect(found("000000000003")).toEqual([uuid(3)]);
    // The ids of the fixtures begin alike.
    expect(found("5e550000")).toEqual([uuid(1), uuid(2), uuid(3)]);
    expect(found(uuid(2), 1)).toEqual([]);
    expect(found(uuid(9))).toEqual([]);
  });

  it("R187: shorter words, and words with other letters, never match an id, which the row does not show", () => {
    const found = (query: string) => filterSessions(items, { workspaceId: null, query });
    for (const query of ["5e55", "5e55000", "4000", "8000", "-", "5e550000 0000", `x${uuid(2)}`]) expect([query, found(query)]).toEqual([query, []]);
  });

  it("R187: words that could be an id still match the title and the first prompt", () => {
    const commit = [item(4, [], { title: "deadbeef 커밋 되돌리기" })];
    expect(filterSessions(commit, { workspaceId: null, query: "DEADBEEF" }).map((i) => i.id)).toEqual([uuid(4)]);
  });

  it("R187: composed and precomposed Hangul are the same word (NFC)", () => {
    const decomposed = "분석".normalize("NFD");
    expect(decomposed).not.toBe("분석");
    expect(titles({ workspaceId: null, query: decomposed })).toEqual(["README 오타"]);
    const stored = [item(4, [], { title: "코드 분석".normalize("NFD") })];
    expect(filterSessions(stored, { workspaceId: null, query: "분석" }).map((i) => i.id)).toEqual([uuid(4)]);
  });

  it("R187: the workspace choices are 「모든 작업 폴더」 and the names; a name used twice gets its root", () => {
    const twin: WorkspaceListItem = { ...NOTES, id: 3, name: "shop", root: "/home/dev/work/shop" };
    expect(workspaceOptionsOf([SHOP, NOTES, twin])).toEqual([
      { value: "", label: "모든 작업 폴더" },
      { value: "1", label: "shop(/home/dev/projects/shop)" },
      { value: "2", label: "notes-app" },
      { value: "3", label: "shop(/home/dev/work/shop)" },
    ]);
  });
});

describe("R190, R215: the folder a session started in", () => {
  const ws = { name: "shop", root: "/home/dev/projects/shop" };

  it("R190: the root is the name, a folder inside is the name and the path under it, a copy outside is marked", () => {
    expect(startFolderLabel("/home/dev/projects/shop", ws)).toBe("shop");
    expect(startFolderLabel("/home/dev/projects/shop/", ws)).toBe("shop");
    expect(startFolderLabel("/home/dev/projects/shop/api", ws)).toBe("shop/api");
    expect(startFolderLabel("/home/dev/projects/shop/web/src", ws)).toBe("shop/web/src");
    expect(startFolderLabel("/home/dev/projects/shop-web-fix", ws)).toBe("shop-web-fix(작업 폴더 밖 사본)");
    expect(startFolderLabel("/home/dev/worktrees/api-coupon/", ws)).toBe("api-coupon(작업 폴더 밖 사본)");
  });

  it("R215: a copy choice is the folder and its branch in one pair of parentheses, with no mark for outside copies", () => {
    expect(copyOptionLabel({ path: "/home/dev/projects/shop/web", branch: "main" }, ws)).toBe("shop/web(main)");
    expect(copyOptionLabel({ path: "/home/dev/projects/shop", branch: "main" }, ws)).toBe("shop(main)");
    expect(copyOptionLabel({ path: "/home/dev/projects/shop-api-coupon", branch: "feat/coupon" }, ws)).toBe("shop-api-coupon(feat/coupon)");
    expect(copyOptionLabel({ path: "/home/dev/projects/shop/docs", branch: null }, ws)).toBe("shop/docs(브랜치 없음)");
  });

  it("R215: no copy choice carries 「·」 or a second pair of parentheses", () => {
    for (const path of ["/home/dev/projects/shop/web", "/home/dev/projects/shop-web-fix", "/home/dev/projects/shop"]) {
      for (const branch of ["fix/cart-total", null]) {
        const label = copyOptionLabel({ path, branch }, ws);
        expect(label).not.toContain("·");
        expect(label.match(/\(/g)).toHaveLength(1);
      }
    }
  });
});

describe("R190: sessions grouped by the day of their last activity", () => {
  // All started on one day, so groups by start would be a single one.
  const at = (n: number, endedAt: string) => item(n, [], { startedAt: "2025-11-03T03:00:00.000Z", endedAt });
  const now = new Date("2026-12-18T03:00:00.000Z");

  it("R190: groups keep the order of the list, and sessions on either side of midnight fall in other days", () => {
    // 14:59Z and 15:00Z are 23:59 and 00:00 in Seoul.
    const visible = [at(1, "2026-12-17T15:00:00.000Z"), at(2, "2026-12-17T14:59:00.000Z"), at(3, "2026-12-17T01:00:00.000Z"), at(4, "2026-12-15T05:00:00.000Z")];
    const groups = dayGroupsOf(visible, visible, { now, ...SEOUL });
    expect(groups.map((g) => [g.key, g.label, g.items.map((i) => i.id)])).toEqual([
      ["2026-12-18", "12월 18일 금요일", [uuid(1)]],
      ["2026-12-17", "12월 17일 목요일", [uuid(2), uuid(3)]],
      ["2026-12-15", "12월 15일 화요일", [uuid(4)]],
    ]);
    // In UTC the first three are one day: the zone is the browser's, given here.
    expect(dayGroupsOf(visible, visible, { now, timeZone: "UTC" }).map((g) => [g.key, g.items.length])).toEqual([["2026-12-17", 3], ["2026-12-15", 1]]);
  });

  it("R190: a session without a last activity is under the day it started", () => {
    const visible = [item(1, [], { startedAt: "2026-12-16T03:00:00.000Z", endedAt: null })];
    expect(dayGroupsOf(visible, visible, { now, ...SEOUL }).map((g) => [g.key, g.total])).toEqual([["2026-12-16", 1]]);
  });

  it("R190: a day of this year has no year; a day of another year has it", () => {
    const visible = [at(1, "2026-01-02T03:00:00.000Z"), at(2, "2025-12-17T03:00:00.000Z")];
    expect(dayGroupsOf(visible, visible, { now, ...SEOUL }).map((g) => g.label)).toEqual(["1월 2일 금요일", "2025년 12월 17일 수요일"]);
  });

  it("R190: 「세션 {n}개」 counts the day in the filtered list, so showing more does not change it", () => {
    const filtered = Array.from({ length: 60 }, (_, i) => at(i + 1, `2026-12-17T0${i < 55 ? 5 : 1}:00:00.000Z`));
    const firstPage = dayGroupsOf(filtered.slice(0, PAGE_SIZE), filtered, { now, ...SEOUL });
    expect(PAGE_SIZE).toBe(50);
    expect(firstPage.map((g) => [g.items.length, g.total])).toEqual([[50, 60]]);
    const twoPages = dayGroupsOf(filtered, filtered, { now, ...SEOUL });
    expect(twoPages.map((g) => [g.items.length, g.total])).toEqual([[60, 60]]);
  });
});

describe("R188: the count and the more button", () => {
  it("R188: the count says all and shown, and the skipped files when there are any", () => {
    expect(countText(92, 50, 0)).toBe("세션 92개 중 50개를 보입니다.");
    expect(countText(92, 50, 2)).toBe("세션 92개 중 50개를 보입니다. 읽지 못한 세션 파일 2개는 뺐습니다.");
    expect(moreText(42)).toBe("세션 더 보기(42개 남음)");
  });
});

describe("R191: records that could not be read", () => {
  it("R191: unknown records and bad lines add up, with the versions of Claude Code in parentheses", () => {
    expect(readProblemText(item(1, [], { unknownRecords: 2, badLines: 1, cliVersions: ["2.4.0"] }))).toBe("이 세션의 기록 3개를 읽지 못했습니다(Claude Code 2.4.0). 분석에서 빠집니다.");
    expect(readProblemText(item(1, [], { unknownRecords: 1, cliVersions: ["2.3.9", "2.4.0"] }))).toBe("이 세션의 기록 1개를 읽지 못했습니다(Claude Code 2.3.9, 2.4.0). 분석에서 빠집니다.");
    expect(readProblemText(item(1, [], { badLines: 4, cliVersions: [] }))).toBe("이 세션의 기록 4개를 읽지 못했습니다. 분석에서 빠집니다.");
    expect(readProblemText(item(1, []))).toBeNull();
  });
});

describe("R192: the analysis state of a session", () => {
  const RUNNING: AnalysisRunStatus[] = ["queued", "reading_session", "preparing_code", "analyzing", "verifying"];

  it("R192: each of the seven states", () => {
    const kind = (runs: ReturnType<typeof run>[]) => rowStateOf(item(1, runs)).kind;
    expect(kind([])).toBe("none");
    for (const status of RUNNING) expect([status, kind([run(1, 1, status)])]).toEqual([status, "running"]);
    expect(kind([run(1, 1, "completed", { verified: true, flowCount: 3 })])).toBe("flows");
    expect(kind([run(1, 1, "completed", { verified: true, flowCount: 0 })])).toBe("no_flows");
    expect(kind([run(1, 1, "completed", { verified: false })])).toBe("unverified");
    expect(kind([run(1, 1, "failed")])).toBe("failed");
    expect(kind([run(1, 1, "cancelled")])).toBe("cancelled");
  });

  it("R192: with several runs the newest decides, and it is the run the state carries", () => {
    const newest = run(2, 1, "failed", { startedAt: "2026-12-17T09:00:00.000Z" });
    const state = rowStateOf(item(1, [newest, run(1, 1, "completed", { verified: true, flowCount: 3 })]));
    expect(state).toEqual({ kind: "failed", run: newest });
  });

  it("R192: (verified 3 -> failed) shows failed, and the 3 flows are still the latest", () => {
    const verified = run(1, 1, "completed", { verified: true, flowCount: 3 });
    const it1 = item(1, [run(2, 1, "failed"), verified]);
    expect(rowStateOf(it1).kind).toBe("failed");
    expect(latestVerifiedFlows(it1)).toEqual({ run: verified, count: 3 });
  });

  it("R192: (verified 3 -> verified 0 -> failed) has no latest flows: the verified run with none replaced them", () => {
    expect(latestVerifiedFlows(item(1, [run(3, 1, "failed"), run(2, 1, "completed", { verified: true, flowCount: 0 }), run(1, 1, "completed", { verified: true, flowCount: 3 })]))).toBeNull();
  });

  it("R192: (verified 3 -> running) and (verified 3 -> cancelled) keep the 3 flows; an unverified run between does not replace them", () => {
    const verified = run(1, 1, "completed", { verified: true, flowCount: 3 });
    for (const status of [...RUNNING, "cancelled", "failed"] as AnalysisRunStatus[]) {
      expect([status, latestVerifiedFlows(item(1, [run(2, 1, status), verified]))?.count]).toEqual([status, 3]);
    }
    expect(latestVerifiedFlows(item(1, [run(2, 1, "completed", { verified: false }), verified]))?.count).toBe(3);
    expect(latestVerifiedFlows(item(1, [verified]))).toEqual({ run: verified, count: 3 });
    expect(latestVerifiedFlows(item(1, []))).toBeNull();
  });

  it("R192, R233: the mark of each state has its own shape", () => {
    const marks = (["none", "running", "flows", "no_flows", "unverified", "failed", "cancelled"] as RowState["kind"][]).map((kind) =>
      markKindOf(kind === "none" ? { kind } : ({ kind, run: run(1, 1, "completed") } as RowState)),
    );
    expect(marks).toEqual(["none", "run", "done", "empty", "legacy", "fail", "cancel"]);
  });
});

describe("R192: the words of each state", () => {
  const opts = { now: Date.parse("2026-12-17T08:04:30.000Z"), ...SEOUL };
  const lines = (runs: ReturnType<typeof run>[]) => {
    const it1 = item(1, runs);
    return statusLinesOf(rowStateOf(it1), latestVerifiedFlows(it1), opts);
  };
  const verified3 = run(1, 1, "completed", { verified: true, flowCount: 3, startedAt: "2026-12-16T08:00:00.000Z", finishedAt: "2026-12-16T08:10:00.000Z" });

  it("R192: not analyzed", () => {
    expect(lines([])).toEqual({ head: "아직 분석하지 않았습니다", tone: "quiet", subs: [] });
  });

  it("R192: running shows the step, the calls while analyzing, and the time gone by", () => {
    expect(lines([run(2, 1, "preparing_code")])).toEqual({ head: "분석 중", tone: "run", subs: ["코드 준비", "4분째"] });
    expect(lines([run(2, 1, "analyzing", { totalCalls: 7, completedCalls: 3 })]).subs).toEqual(["코드 분석: 모델 호출 7번 중 3번", "4분째"]);
    expect(lines([run(2, 1, "queued", { startedAt: "2026-12-17T08:04:00.000Z" })]).subs).toEqual(["시작 준비", "1분 안"]);
  });

  it("R192, R194: the calls are said only once they are counted (the run writes 0 until it analyzes), in the row and the band alike", () => {
    expect(lines([run(2, 1, "analyzing", { totalCalls: 0, completedCalls: 0 })]).subs).toEqual(["코드 분석", "4분째"]);
    expect(callsText(run(2, 1, "analyzing", { totalCalls: 0, completedCalls: 0 }))).toBeNull();
    expect(callsText(run(2, 1, "analyzing", { totalCalls: 7, completedCalls: 0 }))).toBe("모델 호출 7번 중 0번");
  });

  it("R192: flows, no flows, before verification, failed and cancelled", () => {
    expect(lines([verified3])).toEqual({ head: "흐름 3개", tone: null, subs: ["12월 16일 17:10에 분석"] });
    expect(lines([run(2, 1, "completed", { verified: true, flowCount: 0 })])).toEqual({
      head: "흐름을 찾지 못했습니다",
      tone: null,
      subs: ["12월 17일 17:10에 분석", "코드를 바꾸지 않은 세션이면 흐름이 없을 수 있습니다."],
    });
    expect(lines([run(2, 1, "completed", { verified: false })])).toEqual({
      head: "단계를 확인하기 전 버전의 분석입니다",
      tone: null,
      subs: ["12월 17일 17:10에 분석", "다시 분석하면 흐름을 만들고 단계마다 확인합니다."],
    });
    expect(lines([run(2, 1, "failed", { failureCode: "usage_limit" })])).toEqual({
      head: "분석하지 못했습니다",
      tone: "problem",
      subs: ["사용량 한도에 걸려 분석을 멈췄습니다.", "12월 17일 17:10에 분석"],
    });
    expect(lines([run(2, 1, "cancelled")])).toEqual({ head: "분석을 취소했습니다", tone: "quiet", subs: ["12월 17일 17:10에 취소"] });
  });

  it("R192: running, failed, cancelled and before verification add the flows of the earlier analysis; flows do not repeat themselves", () => {
    expect(lines([run(2, 1, "failed"), verified3]).subs).toEqual(["사용량 한도에 걸려 분석을 멈췄습니다.", "12월 17일 17:10에 분석", "앞 분석의 흐름 3개"]);
    expect(lines([run(2, 1, "cancelled"), verified3]).subs).toEqual(["12월 17일 17:10에 취소", "앞 분석의 흐름 3개"]);
    expect(lines([run(2, 1, "verifying"), verified3]).subs).toEqual(["단계 확인", "4분째", "앞 분석의 흐름 3개"]);
    expect(lines([run(2, 1, "completed", { verified: false }), verified3]).subs.at(-1)).toBe("앞 분석의 흐름 3개");
    expect(lines([verified3]).subs).toEqual(["12월 16일 17:10에 분석"]);
  });

  it("R192, R194: the short step names of a running run", () => {
    expect(RUNNING_STATUSES).toEqual(["queued", "reading_session", "preparing_code", "analyzing", "verifying"]);
    expect(PHASE_SHORT).toEqual({ queued: "시작 준비", reading_session: "세션 읽기", preparing_code: "코드 준비", analyzing: "코드 분석", verifying: "단계 확인" });
  });
});

describe("R196: what the screen knows of the status", () => {
  const ACTIVE = { runId: uuid(1, "a0a0"), workspaceId: 1, sessionId: uuid(1), kind: "analysis" as const };

  it("R196: a status that was read gives the active run and judges the confirm again; a failed read changes nothing", () => {
    const known = { activeRun: ACTIVE, judgeKey: 3 };
    expect(afterStatusRead(known, undefined)).toBe(known);
    expect(afterStatusRead(known, null)).toEqual({ activeRun: null, judgeKey: 4 });
    expect(afterStatusRead({ activeRun: null, judgeKey: 0 }, ACTIVE)).toEqual({ activeRun: ACTIVE, judgeKey: 1 });
  });
});

describe("R194, R196: the run in progress", () => {
  it("R194: the running run of any session, also one the filter hides", () => {
    const running = run(5, 2, "analyzing");
    const items = [item(1, [run(1, 1, "failed")]), item(2, [running], { title: "쿠폰 할인 추가" }, NOTES)];
    expect(runningRun(items)).toEqual({ run: running, title: "쿠폰 할인 추가" });
    expect(runningRun([item(1, [run(1, 1, "completed")])])).toBeNull();
  });

  it("R196: a start is blocked by the running run of the list or by the status's active run, named by its session", () => {
    const running = run(5, 2, "analyzing");
    const items = [item(1, []), item(2, [running], { title: "쿠폰 할인 추가" })];
    expect(blockerOf(items, null)).toEqual({ runId: running.id, title: "쿠폰 할인 추가", kind: "analysis" });
    const quiet = [item(1, [], { title: "README 오타" }), item(2, [])];
    expect(blockerOf(quiet, null)).toBeNull();
    expect(blockerOf(quiet, { runId: uuid(9, "a0a0"), workspaceId: 1, sessionId: uuid(1), kind: "analysis" })).toEqual({ runId: uuid(9, "a0a0"), title: "README 오타", kind: "analysis" });
    // R487: what the status says it does goes with it.
    expect(blockerOf(quiet, { runId: uuid(9, "a0a0"), workspaceId: 1, sessionId: uuid(1), kind: "explain" })).toEqual({ runId: uuid(9, "a0a0"), title: "README 오타", kind: "explain" });
    // A session the list does not have yet: the run is known, its title is not.
    expect(blockerOf(quiet, { runId: uuid(9, "a0a0"), workspaceId: 1, sessionId: uuid(7), kind: "analysis" })).toEqual({ runId: uuid(9, "a0a0"), title: null, kind: "analysis" });
  });
});

describe("R228: where the focus goes on the session list when its control is taken away", () => {
  // The list drawn as nested containers: a day, a row in it, the row's start confirm.
  const { node, page } = fakeTree();
  node(".day#17", []);
  const h2 = node(".day#17 h2", [".day#17"]);
  node(".session#3", [".day#17"]);
  const h3 = node(".session#3 h3", [".session#3", ".day#17"]);
  node(".confirm#3", [".session#3", ".day#17"]);
  const h4 = node(".confirm#3 h4", [".confirm#3", ".session#3", ".day#17"]);
  const h1 = node("h1", []);

  const controls = {
    flowsRetry: node("flows-retry", [".session#3", ".day#17"]),
    progressLink: node("progress-link", [".session#3", ".day#17"]),
    analyze: node("analyze", [".session#3", ".day#17"]),
    confirmCancel: node("confirm-cancel", [".confirm#3", ".session#3", ".day#17"]),
    bandLink: node("band-link", []),
    listReread: node("list-reread", []),
  };

  it("R228: a control is surrounded by the headings of its confirm, its row and its day, innermost first", () => {
    expect(anchorsAround(controls.confirmCancel, SESSION_AROUND)).toEqual([h4, h3, h2]);
    expect(anchorsAround(controls.flowsRetry, SESSION_AROUND)).toEqual([h3, h2]);
    expect(anchorsAround(controls.bandLink, SESSION_AROUND)).toEqual([]);
    expect(anchorsAround(h4, SESSION_AROUND)).toEqual([h4, h3, h2]);
  });

  it("R228: every way a control of the list goes gives the focus to the nearest heading still drawn, and the h1 when none is", () => {
    const table: [string, FocusNode, (typeof h1)[], FocusNode][] = [
      // A row control goes and its row stays: 「흐름 목록 다시 읽기」 as it is pressed (the flows read anew), 「진행 보기」
      // when the run ends, 「분석」 when a run starts in another tab.
      ["flows retry goes", controls.flowsRetry, [], h3],
      ["row progress goes", controls.progressLink, [], h3],
      ["analyze goes", controls.analyze, [], h3],
      // A control in an open confirm goes (the confirm changes).
      ["confirm changes", controls.confirmCancel, [], h4],
      // The confirm closes under a row that runs now: no button to give the focus back to.
      ["confirm goes", controls.confirmCancel, [h4], h3],
      // A control in the day whose row went (deleted in another tab, or read again without it).
      ["row goes", controls.analyze, [h3], h2],
      ["row goes", controls.confirmCancel, [h4, h3], h2],
      // The day goes with its last row, and a control outside every container: the band's 「진행 보기」 when the run
      // ends, 「세션 다시 읽기」 and 「{이름} 세션 다시 읽기」 when the read succeeds.
      ["day goes", controls.analyze, [h3, h2], h1],
      ["band goes", controls.bandLink, [], h1],
      ["reread goes", controls.listReread, [], h1],
    ];
    for (const [what, control, gone, to] of table) {
      for (const g of [h2, h3, h4]) g.connected = !gone.includes(g);
      expect([what, fallbackOf(anchorsAround(control, SESSION_AROUND), h1, page)]).toEqual([what, to]);
    }
    for (const g of [h2, h3, h4]) g.connected = true;
  });

  it("R228, R190: a row that moved to another day is drawn anew there, and the focus follows its title", () => {
    // The row was last active on another day than when it was read before; its old day may go with it.
    const movedH3 = node("moved h3", []);
    const redrawn = { getElementById: (id: string): FocusNode | null => (id === h3.id ? movedH3 : null) };
    for (const gone of [[h4, h3], [h4, h3, h2]]) {
      for (const g of [h2, h3, h4]) g.connected = !gone.includes(g);
      for (const control of [controls.confirmCancel, controls.analyze]) expect(fallbackOf(anchorsAround(control, SESSION_AROUND), h1, redrawn)).toBe(movedH3);
    }
    // One that went for good leaves the focus to its day.
    for (const g of [h2, h3, h4]) g.connected = g === h2;
    expect(fallbackOf(anchorsAround(controls.analyze, SESSION_AROUND), h1, page)).toBe(h2);
    for (const g of [h2, h3, h4]) g.connected = true;
  });
});
