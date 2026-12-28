import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnalysisRunSummary, FlowListItem } from "../../src/shared/api";
import type { JsonOutcome } from "../../src/web/api";
import { applyScope, readActiveRun, readScope, readSessionFlows, readSessionList, withAnalyses, type ListLoad } from "../../src/web/sessions/data";
import { NO_SESSION_TEXT } from "../../src/web/format";
import { SESSION_AROUND } from "../../src/web/sessions/model";
import { SessionFlowsView } from "../../src/web/sessions/SessionFlows";
import { SessionListView, type SessionListViewProps } from "../../src/web/sessions/SessionListScreen";
import { SessionFilters } from "../../src/web/sessions/SessionFilters";
import { SessionRow, type SessionRowProps } from "../../src/web/sessions/SessionRow";
import { elementsOf } from "../helpers/elements";
import { textOf } from "../helpers/html";
import { NOTES, run, session, SHOP, uuid } from "./sessionFixtures";
import { FAILED_AT, triedHtml } from "./readFailure";

const NOW = Date.parse("2026-12-17T08:04:30.000Z");
const ACTIONS: SessionListViewProps["on"] = {
  filter: () => {},
  more: () => {},
  reload: () => {},
  clearQuery: () => {},
  toggleConfirm: () => {},
  confirmOpened: () => {},
  confirmBusy: () => {},
  toggleFlows: () => {},
  running: () => {},
};
const ok = (parts: { ws?: typeof SHOP; sessions: ReturnType<typeof session>[]; analyses?: AnalysisRunSummary[]; skippedFiles?: number }[]): ListLoad => ({
  kind: "ok",
  parts: parts.map((p) => ({ workspace: p.ws ?? SHOP, data: { sessions: { sessions: p.sessions, skippedFiles: p.skippedFiles ?? 0 }, analyses: p.analyses ?? [] } })),
});
const draw = (load: ListLoad, over: Partial<SessionListViewProps> = {}) =>
  renderToStaticMarkup(
    <SessionListView
      load={load}
      activeRun={null}
      judgeKey={0}
      filter={{ workspaceId: null, query: "" }}
      pages={1}
      openConfirm={null}
      heldRow={null}
      openFlows={new Set()}
      now={NOW}
      timeZone="Asia/Seoul"
      on={ACTIONS}
      {...over}
    />,
  );
/** What is seen: the text without the parts moved off the screen. */
const seen = (html: string) => textOf(html.replace(/<span class="visually-hidden">[^<]*<\/span>/g, ""));
const rowOf = (html: string, title: string) => {
  const at = html.indexOf(`>${title}</h3>`);
  const start = html.lastIndexOf('<li class="session">', at);
  return html.slice(start, html.indexOf('</li><li class="session">', at) > 0 ? html.indexOf('</li><li class="session">', at) : html.indexOf("</ol>", at));
};

const VERIFIED3 = run(1, 1, "completed", { verified: true, flowCount: 3, startedAt: "2026-12-16T08:00:00.000Z", finishedAt: "2026-12-16T08:10:00.000Z" });
/** Last active at `endedAt`, and started long before: every session of a test on the same day, so that nothing of the list goes by it. */
const active = (endedAt: string) => ({ startedAt: "2026-11-02T01:23:00.000Z", endedAt });
/** One session in each of the seven states, a running one among them, and one with records it could not read. */
const ALL_STATES = ok([
  {
    sessions: [
      session(1, { title: "흐름 있음", ...active("2026-12-17T07:05:00.000Z"), cwds: ["/home/dev/projects/shop-web-fix"], branches: ["fix/cart-total"], instructionCount: 4 }),
      session(2, { title: "실패", ...active("2026-12-17T02:20:00.000Z") }),
      session(3, { title: "분석 전", ...active("2026-12-16T09:42:00.000Z"), unknownRecords: 3, cliVersions: ["2.4.0"] }),
      session(4, { title: "취소", ...active("2026-12-16T01:03:00.000Z") }),
      session(5, { title: "흐름 0개", ...active("2026-12-15T06:30:00.000Z") }),
      session(6, { title: "검증 전", ...active("2026-12-12T00:15:00.000Z") }),
      session(7, { title: "분석 중", ...active("2026-12-11T05:48:00.000Z"), firstPrompt: "" }),
    ],
    analyses: [
      VERIFIED3,
      run(2, 2, "failed", { failureCode: "usage_limit" }),
      run(3, 2, "completed", { verified: true, flowCount: 2, startedAt: "2026-12-16T07:00:00.000Z" }),
      run(4, 4, "cancelled"),
      run(5, 5, "completed", { verified: true, flowCount: 0 }),
      run(6, 6, "completed", { verified: false }),
      run(7, 7, "analyzing", { totalCalls: 7, completedCalls: 3 }),
    ],
    skippedFiles: 2,
  },
]);

describe("R187, R173: the head of the session list", () => {
  it("R173, R187: the h1 takes the focus (tabIndex -1), with the lead, and the filters in a search form", () => {
    const html = draw(ALL_STATES);
    expect(html).toContain('<div class="page-head"><div><h1 tabindex="-1">세션</h1><p class="lead">작업 폴더에서 시작한 Claude Code 세션입니다. 최근에 활동한 세션이 위에 있고, 날짜와 시각은 마지막 활동을 기준으로 합니다.</p></div>');
    expect(html).toMatch(/<form class="filters" role="search"><div class="field"><label for="([^"]+)">작업 폴더<\/label><select id="\1">/);
    expect(html).toContain('<option value="" selected="">모든 작업 폴더</option><option value="1">shop</option></select>');
    expect(html).toMatch(/<div class="field"><label for="([^"]+)">세션 찾기<\/label><input id="\1" type="search" placeholder="예: 장바구니" value=""\/><\/div><\/form>/);
  });
});

describe("R190: the sessions by day", () => {
  const html = draw(ALL_STATES);

  it("R190, R228: a section and an h2 for each day, with the count of the day, and an h3 for each session; both can take the focus", () => {
    const heads = [...html.matchAll(/<section class="day" aria-labelledby="([^"]+)"><h2 class="day-head" id="\1" tabindex="-1">([^<]*)<span class="day-count">([^<]*)<\/span><\/h2><ol class="sessions">/g)].map((m) => [m[2], m[3]]);
    expect(heads).toEqual([
      ["12월 17일 목요일 ", "세션 2개"],
      ["12월 17일 목요일 ".replace("17일 목", "16일 수"), "세션 2개"],
      ["12월 15일 화요일 ", "세션 1개"],
      ["12월 12일 토요일 ", "세션 1개"],
      ["12월 11일 금요일 ", "세션 1개"],
    ]);
    expect([...html.matchAll(/<h3 id="[^"]+" tabindex="-1">([^<]*)<\/h3>/g)].map((m) => m[1])).toEqual(["흐름 있음", "실패", "분석 전", "취소", "흐름 0개", "검증 전", "분석 중"]);
  });

  it("R190: the row is the clock of the last activity, the mark, the content, the state and the buttons, in this order", () => {
    const row = rowOf(html, "흐름 있음");
    expect(row).toMatch(/^<li class="session"><time class="s-time" dateTime="2026-12-17T07:05:00.000Z">16:05<\/time><span class="mark mark-done s-mark" aria-hidden="true">.*?<\/span><div class="s-main"><h3 /);
    const order = ["s-time", "s-mark", "s-main", "s-state", "s-actions"].map((c) => row.indexOf(c));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("R190: the meta row has no 「·」: the folder, the branch with its icon and a hidden 「브랜치 」, and the instructions, parted by a hidden 「, 」", () => {
    const row = rowOf(html, "흐름 있음");
    const meta = /<p class="s-meta">.*?<\/p>/.exec(row)![0];
    expect(meta).toMatch(
      /^<p class="s-meta"><span>shop-web-fix\(작업 폴더 밖 사본\)<\/span><span class="visually-hidden">, <\/span><span><svg class="icon icon-branch"[^>]*aria-hidden="true"[^>]*stroke-width="1.5"[^>]*>.*?<\/svg><span class="visually-hidden">브랜치 <\/span><span class="mono">fix\/cart-total<\/span><\/span><span class="visually-hidden">, <\/span><span>지시 4개<\/span><\/p>$/,
    );
    expect(textOf(meta)).toBe("shop-web-fix(작업 폴더 밖 사본) , 브랜치 fix/cart-total , 지시 4개");
    expect(seen(meta)).not.toMatch(/[·•|]/);
  });

  it("R190: the first prompt follows a 「>」 hidden from screen readers and a hidden 「첫 지시: 」; an empty one has no line", () => {
    expect(rowOf(html, "실패")).toContain('<p class="s-prompt"><span class="prompt-sign" aria-hidden="true">&gt;</span><span class="visually-hidden">첫 지시: </span><q>지시 2</q></p>');
    expect(rowOf(html, "분석 중")).not.toContain("s-prompt");
  });

  it("R190, R195: a row whose confirm is open stays under its day while the session is used on, and moves once it closes", () => {
    const at = `1:${uuid(3)}`;
    const used = ok([{ sessions: [session(1, active("2026-12-16T05:00:00.000Z")), session(3, { title: "이어서 쓴 세션", ...active("2026-12-17T06:00:00.000Z") })] }]);
    const days = (over: Partial<SessionListViewProps>) => [...draw(used, over).matchAll(/<h2 [^>]*>([^<]*) <span|<h3 [^>]*>([^<]*)<\/h3>/g)].map((m) => m[1] ?? m[2]);
    expect(days({ openConfirm: at, heldRow: { row: at, at: "2026-12-15T05:00:00.000Z" } })).toEqual(["12월 16일 수요일", "세션 1", "12월 15일 화요일", "이어서 쓴 세션"]);
    expect(days({})).toEqual(["12월 17일 목요일", "이어서 쓴 세션", "12월 16일 수요일", "세션 1"]);
  });

  it("R190, R192, R194: nothing on the screen shows 「·」 (rows, states, band, confirm)", () => {
    const withConfirm = draw(ALL_STATES, { openConfirm: `1:${uuid(3)}`, openFlows: new Set([`1:${uuid(1)}`]) });
    expect(withConfirm).toContain('class="confirm"');
    expect(withConfirm).toContain('class="run-band"');
    expect(textOf(withConfirm)).not.toContain("·");
  });
});

describe("R188: the count and more", () => {
  const many = ok([{ sessions: Array.from({ length: 92 }, (_, i) => session(i + 1, active(new Date(Date.parse("2026-12-17T07:00:00.000Z") - i * 3_600_000).toISOString()))), skippedFiles: 2 }]);

  it("R188: the count is a status from the first paint: loading, then all and shown with the skipped files", () => {
    expect(draw({ kind: "loading" })).toContain('<p class="count" role="status">세션을 불러오는 중입니다.</p>');
    const html = draw(many);
    expect(html).toContain('<p class="count" role="status">세션 92개 중 50개를 보입니다. 읽지 못한 세션 파일 2개는 뺐습니다.</p>');
    expect([...html.matchAll(/<li class="session">/g)]).toHaveLength(50);
    expect(html).toContain('<div class="more"><button class="secondary" type="button">세션 더 보기(42개 남음)</button></div>');
  });

  it("R188: two pages show 92, and nothing is left to show", () => {
    const html = draw(many, { pages: 2 });
    expect(html).toContain("세션 92개 중 92개를 보입니다.");
    expect(html).not.toContain('class="more"');
  });

  it("R188: the count counts what the filter keeps", () => {
    expect(draw(many, { filter: { workspaceId: null, query: "세션 9" } })).toContain("세션 4개 중 4개를 보입니다.");
  });
});

describe("R189: empty states", () => {
  it("R189: no workspace: what this place is and the link to register one in the settings, without filters", () => {
    const html = draw({ kind: "ok", parts: [] });
    expect(html).toContain('<div class="empty"><p class="empty-title">아직 등록한 작업 폴더가 없습니다</p><p>레포들이 들어 있는 폴더를 등록하면 그 안에서 시작한 세션이 여기에 나옵니다.</p><a class="button" href="#/settings">설정에서 작업 폴더 등록</a></div>');
    expect(html).not.toContain("filters");
  });

  it("R189: workspaces without sessions, and one chosen workspace without sessions", () => {
    const empty = ok([{ sessions: [] }, { ws: NOTES, sessions: [] }]);
    expect(draw(empty)).toContain('<div class="empty"><p class="empty-title">등록한 작업 폴더에서 시작한 세션이 없습니다</p><p>Claude Code를 작업 폴더 안에서 시작하면 여기에 나옵니다.</p></div>');
    const one = ok([{ sessions: [session(1)] }, { ws: NOTES, sessions: [] }]);
    expect(draw(one, { filter: { workspaceId: 2, query: "" } })).toContain('<p class="empty-title">notes-app 작업 폴더에서 시작한 세션이 없습니다</p>');
  });

  it("R189: words that match nothing are named, with a button to clear them", () => {
    const html = draw(ok([{ sessions: [session(1)] }]), { filter: { workspaceId: null, query: " 장바구니 " } });
    expect(html).toContain('<div class="empty"><p class="empty-title">「장바구니」에 맞는 세션이 없습니다.</p><button class="button secondary" type="button">찾는 말 지우기</button></div>');
  });
});

describe("R186: reading problems", () => {
  it("R186: a workspace that could not be read is named above the list, with a button to read it again; the rest is shown", () => {
    const load: ListLoad = {
      kind: "ok",
      parts: [
        { workspace: SHOP, data: { sessions: { sessions: [session(1, { title: "읽힌 세션" })], skippedFiles: 0 }, analyses: [] } },
        { workspace: NOTES, data: null, failedAt: FAILED_AT },
      ],
    };
    const html = draw(load);
    expect(html).toMatch(/<div class="warn-band"><svg class="icon icon-warning"[^>]*>.*?<\/svg><p role="alert">notes-app의 세션을 불러오지 못했습니다\. <span class="tried">마지막 시도 16:05:12<\/span><\/p><button class="secondary small long-label" type="button">notes-app 세션 다시 읽기<\/button><\/div>/);
    expect(html.indexOf("warn-band")).toBeLessThan(html.indexOf("session-list"));
    expect(html).toContain(">읽힌 세션</h3>");
  });

  it("R186, R189: a workspace that could not be read is not said to have no sessions", () => {
    const only: ListLoad = { kind: "ok", parts: [{ workspace: SHOP, data: null, failedAt: FAILED_AT }] };
    expect(draw(only)).toContain("shop의 세션을 불러오지 못했습니다.");
    expect(draw(only)).not.toContain('class="empty"');
    const two: ListLoad = { kind: "ok", parts: [{ workspace: SHOP, data: { sessions: { sessions: [], skippedFiles: 0 }, analyses: [] } }, { workspace: NOTES, data: null, failedAt: FAILED_AT }] };
    expect(draw(two)).not.toContain('class="empty"');
    expect(draw(two, { filter: { workspaceId: 2, query: "" } })).not.toContain('class="empty"');
    expect(draw(two, { filter: { workspaceId: 1, query: "" } })).toContain('<p class="empty-title">shop 작업 폴더에서 시작한 세션이 없습니다</p>');
  });

  it("R186: the list that could not be read at all says so, with 「세션 다시 읽기」", () => {
    const html = draw({ kind: "failed", at: FAILED_AT });
    expect(html).toContain(`<div class="run-problem"><p role="alert" class="problem">세션을 불러오지 못했습니다.${triedHtml("Asia/Seoul")}</p><button type="button">세션 다시 읽기</button></div>`);
    expect(html).toContain('<p class="count" role="status"></p>');
  });

  it("R176: without a session the screen says how to open it", () => {
    expect(draw({ kind: "no_session" })).toContain('<p class="count" role="status">화면을 열려면 열기 명령(/code-flow-viewer:open)을 실행하세요.</p>');
  });

  it("R191: records that could not be read: a warning line with its icon", () => {
    expect(rowOf(draw(ALL_STATES), "분석 전")).toMatch(/<p class="s-warn"><svg class="icon icon-warning"[^>]*aria-hidden="true"[^>]*>.*?<\/svg>이 세션의 기록 3개를 읽지 못했습니다\(Claude Code 2\.4\.0\)\. 분석에서 빠집니다\.<\/p>/);
  });
});

describe("R192: the state and the buttons of a row", () => {
  const html = draw(ALL_STATES);
  const stateOf = (title: string) => /<div class="s-state">(.*?)<\/div>/.exec(rowOf(html, title))![1];
  const actionsOf = (title: string) => /<div class="s-actions actions">(.*?)<\/div>/.exec(rowOf(html, title))![1];
  /** R190: the row's buttons and links are described by its title, so that 50 of the same name tell their session. */
  const by = (title: string) => ` aria-describedby="${/<h3 id="([^"]+)"/.exec(rowOf(html, title))![1]}"`;

  it("R192: not analyzed: 「분석」 that opens the confirm", () => {
    expect(stateOf("분석 전")).toBe('<p class="st-head is-quiet">아직 분석하지 않았습니다</p>');
    expect(actionsOf("분석 전")).toBe(`<button class="secondary small" type="button" aria-expanded="false"${by("분석 전")}>분석</button>`);
  });

  it("R192: flows: the count, when, 「흐름 보기」 for the list and 「다시 분석」", () => {
    expect(stateOf("흐름 있음")).toBe('<p class="st-head">흐름 3개</p><p class="st-sub">12월 16일 17:10에 분석</p>');
    expect(actionsOf("흐름 있음")).toBe(
      `<button class="secondary small" type="button" aria-expanded="false" aria-controls="flows-1-${uuid(1)}"${by("흐름 있음")}>흐름 보기</button><button class="secondary small" type="button" aria-expanded="false"${by("흐름 있음")}>다시 분석</button>`,
    );
  });

  it("R192: running: the step with its calls, the time gone by, and 「진행 보기」", () => {
    expect(stateOf("분석 중")).toBe('<p class="st-head is-run">분석 중</p><p class="st-sub">코드 분석: 모델 호출 7번 중 3번</p><p class="st-sub">4분째</p>');
    expect(actionsOf("분석 중")).toBe(`<a class="button secondary small" href="#/analyses/${uuid(7, "a0a0")}"${by("분석 중")}>진행 보기</a>`);
  });

  it("R192: no flows, before verification and cancelled", () => {
    expect(actionsOf("흐름 0개")).toBe(`<a class="text-link" href="#/analyses/${uuid(5, "a0a0")}"${by("흐름 0개")}>분석 결과 보기</a><button class="secondary small" type="button" aria-expanded="false"${by("흐름 0개")}>다시 분석</button>`);
    expect(stateOf("검증 전")).toContain("단계를 확인하기 전 버전의 분석입니다");
    expect(actionsOf("검증 전")).toBe(`<button class="secondary small" type="button" aria-expanded="false"${by("검증 전")}>다시 분석</button>`);
    expect(stateOf("취소")).toBe('<p class="st-head is-quiet">분석을 취소했습니다</p><p class="st-sub">12월 17일 17:10에 취소</p>');
  });

  it("R192: a failed row whose earlier analysis left flows says so and can show them; the newest run's reason is linked", () => {
    expect(stateOf("실패")).toBe('<p class="st-head is-problem">분석하지 못했습니다</p><p class="st-sub">사용량 한도에 걸려 분석을 멈췄습니다.</p><p class="st-sub">12월 17일 17:10에 분석</p><p class="st-sub">앞 분석의 흐름 2개</p>');
    expect(actionsOf("실패")).toBe(
      `<button class="secondary small" type="button" aria-expanded="false" aria-controls="flows-1-${uuid(2)}"${by("실패")}>흐름 보기</button><a class="text-link" href="#/analyses/${uuid(2, "a0a0")}"${by("실패")}>실패 이유 보기</a><button class="secondary small" type="button" aria-expanded="false"${by("실패")}>다시 분석</button>`,
    );
  });

  it("R233: each state has its mark", () => {
    const marks = [...html.matchAll(/<span class="(mark[^"]*) s-mark"/g)].map((m) => m[1]);
    expect(marks).toEqual(["mark mark-done", "mark mark-fail", "mark", "mark", "mark", "mark mark-legacy", "mark mark-run"]);
  });
});

describe("R193, R195: what a row opens", () => {
  it("R193: an open flow list is under the row, named by the button that opened it", () => {
    const html = draw(ALL_STATES, { openFlows: new Set([`1:${uuid(1)}`]) });
    const row = rowOf(html, "흐름 있음");
    expect(row).toContain(`aria-expanded="true" aria-controls="flows-1-${uuid(1)}" aria-describedby="session-1-${uuid(1)}">흐름 접기</button>`);
    // R228: no live region that comes with its words; the button keeps the focus and says it is expanded.
    expect(row).toContain(`<div class="s-extra" id="flows-1-${uuid(1)}"><p>흐름 목록을 불러오는 중입니다.</p></div>`);
  });

  it("R195: an open confirm sits in its row after everything else, and its button says it is expanded", () => {
    const html = draw(ok([{ sessions: [session(3, { title: "분석 전" })] }]), { openConfirm: `1:${uuid(3)}` });
    const row = rowOf(html, "분석 전");
    expect(row).toContain(`<button class="secondary small" type="button" aria-expanded="true" aria-describedby="session-1-${uuid(3)}">분석</button>`);
    expect(row).toMatch(/<div class="s-extra is-confirm"><section class="confirm" aria-labelledby="[^"]+"><h4 id="[^"]+" tabindex="-1">「분석 전」 분석을 시작할까요\?<\/h4><p>예상을 계산하는 중입니다\.<\/p>/);
  });

  it("R195, R198, R318: what a row's open confirm says goes under the slot's own key, so that the one that sends is locked, and with where the row stands", () => {
    const load = ok([{ sessions: [session(1), session(2)], analyses: [run(8, 2, "failed", { resume: { doneCalls: 2, remainingCalls: 1 } })] }]);
    const said: unknown[] = [];
    const on: SessionListViewProps["on"] = { ...ACTIONS, toggleConfirm: (...a) => said.push(["toggle", ...a]), confirmOpened: (...a) => said.push(["opened", ...a]), confirmBusy: (...a) => said.push(["busy", ...a]) };
    const rowsWith = (openConfirm: string) =>
      elementsOf<SessionRowProps>(<SessionListView load={load} activeRun={null} judgeKey={0} filter={{ workspaceId: null, query: "" }} pages={1} openConfirm={openConfirm} heldRow={null} openFlows={new Set()} now={NOW} on={on} />, SessionRow, [SessionFilters]).map((r) => r.props);
    for (const [key, resume] of [[`1:${uuid(2)}`, null], [`1:${uuid(2)}#${uuid(8, "a0a0")}`, uuid(8, "a0a0")]] as const) {
      said.length = 0;
      const open = rowsWith(key).filter((r) => r.confirm !== null);
      expect(open.map((r) => [r.item.id, r.confirm!.resume])).toEqual([[uuid(2), resume]]);
      open[0]!.onConfirmOpened();
      open[0]!.onConfirmBusy(true, false);
      open[0]!.onToggleConfirm(resume, false);
      expect(said).toEqual([["opened", key], ["busy", key, true, false], ["toggle", key, false, { row: `1:${uuid(2)}`, at: open[0]!.item.endedAt }]]);
    }
  });

  it("R317, R318: a stopped row that kept results offers 「이어서 분석」 before 「다시 분석」, and opens its confirm in the same place", () => {
    const kept = run(2, 2, "cancelled", { resume: { doneCalls: 2, remainingCalls: 1 }, startedAt: "2026-12-17T03:00:00.000Z" });
    const rows = (newest: AnalysisRunSummary[]) => ok([{ sessions: [session(2, { title: "멈춤" })], analyses: [...newest, kept] }]);
    const buttons = (html: string) => [...rowOf(html, "멈춤").matchAll(/aria-expanded="(true|false)"[^>]*>([^<]+)<\/button>/g)].map((m) => `${m[2]} ${m[1]}`);
    expect(buttons(draw(rows([])))).toEqual(["이어서 분석 false", "다시 분석 false"]);
    const open = draw(rows([]), { openConfirm: `1:${uuid(2)}#${kept.id}` });
    expect(buttons(open)).toEqual(["이어서 분석 true", "다시 분석 false"]);
    expect(open).toContain(">「멈춤」 분석을 이어서 할까요?</h4>");
    expect(buttons(draw(rows([]), { openConfirm: `1:${uuid(2)}` }))).toEqual(["이어서 분석 false", "다시 분석 true"]);
    // A later run that failed before it kept anything: the earlier one is resumed. One that runs or completed: none.
    const later = (status: "failed" | "analyzing" | "completed") => run(3, 2, status, { verified: true, flowCount: 0, startedAt: "2026-12-17T05:00:00.000Z" });
    expect(buttons(draw(rows([later("failed")])))).toContain("이어서 분석 false");
    for (const status of ["analyzing", "completed"] as const) expect(buttons(draw(rows([later(status)])))).not.toContain("이어서 분석 false");
  });

  it("R228: the keeper's containers are the ones the list draws, each with a heading inside that can take the focus", () => {
    const html = draw(ok([{ sessions: [session(3, { title: "분석 전" })] }]), { openConfirm: `1:${uuid(3)}` });
    expect(SESSION_AROUND).toEqual([
      [".confirm", "h4"],
      [".session", "h3"],
      [".day", "h2"],
    ]);
    expect(html).toMatch(/<section class="confirm" aria-labelledby="[^"]+"><h4 id="[^"]+" tabindex="-1">/);
    expect(html).toMatch(/<li class="session"><time [^>]*>[^<]*<\/time><span [^>]*><\/span><div class="s-main"><h3 id="[^"]+" tabindex="-1">/);
    expect(html).toMatch(/<section class="day" aria-labelledby="[^"]+"><h2 class="day-head" id="[^"]+" tabindex="-1">/);
  });

  it("R198, R228: while a confirm sends, every row's 「분석」 and 「다시 분석」 says it cannot be pressed, with its words and no busy look", () => {
    const analyzeButtons = (html: string) => [...html.matchAll(/<button class="secondary small"[^>]*>(?:분석|다시 분석)<\/button>/g)].map((m) => m[0]);
    const sending = draw(ALL_STATES, { openConfirm: `1:${uuid(3)}`, confirmSending: true });
    // Every row but the running one has one; the sending row's own trigger is among them, still expanded.
    const buttons = analyzeButtons(sending);
    expect(buttons).toHaveLength(6);
    for (const b of buttons) {
      expect(b).toContain(' aria-disabled="true"');
      expect(b).not.toContain("data-busy");
    }
    expect(rowOf(sending, "분석 전")).toContain(`aria-expanded="true" aria-describedby="session-1-${uuid(3)}" aria-disabled="true">분석</button>`);
    expect(rowOf(sending, "실패")).toContain(`aria-expanded="false" aria-describedby="session-1-${uuid(2)}" aria-disabled="true">다시 분석</button>`);
    // 「흐름 보기」 has nothing to do with the confirm.
    expect(rowOf(sending, "흐름 있음")).toContain(`aria-describedby="session-1-${uuid(1)}">흐름 보기</button>`);
    // Nothing sends: none is marked.
    const idle = analyzeButtons(draw(ALL_STATES, { openConfirm: `1:${uuid(3)}` }));
    expect(idle).toHaveLength(6);
    for (const b of idle) expect(b).not.toContain("aria-disabled");
  });

  it("R196: a run in progress in the list or in the status opens the confirm blocked by it", () => {
    const byList = rowOf(draw(ALL_STATES, { openConfirm: `1:${uuid(3)}` }), "분석 전");
    expect(textOf(byList)).toContain("지금은 분석을 시작할 수 없습니다. 다른 세션을 분석하고 있습니다: 「분석 중」. 분석은 한 번에 하나만 합니다.");
    expect(byList).toContain(`<a class="button secondary" href="#/analyses/${uuid(7, "a0a0")}">진행 보기</a>`);
    const quiet = ok([{ sessions: [session(3, { title: "분석 전" }), session(9, { title: "다른 세션" })] }]);
    expect(draw(quiet, { openConfirm: `1:${uuid(3)}` })).not.toContain("지금은 분석을 시작할 수 없습니다.");
    const byStatus = draw(quiet, { openConfirm: `1:${uuid(3)}`, activeRun: { runId: uuid(9, "a0a0"), workspaceId: 1, sessionId: uuid(9), kind: "analysis" as const } });
    expect(textOf(byStatus)).toContain("다른 세션을 분석하고 있습니다: 「다른 세션」.");
  });

  const flow = (id: number, title: string, status: FlowListItem["status"], counted: number, confirmed: number): FlowListItem => ({
    id,
    runId: uuid(1, "a0a0"),
    sessionId: uuid(1),
    title,
    sessionTaskIndex: null,
    status,
    stepCount: counted,
    confirmedSteps: confirmed,
    countedSteps: counted,
  });

  it("R193: the latest flows link to their screen with their verified steps; replaced ones are in a disclosure", () => {
    const html = renderToStaticMarkup(
      <SessionFlowsView state={{ kind: "ok", flows: [flow(12, "장바구니 합계 계산", "latest", 6, 5), flow(13, "주문서 합계 표시", "latest", 4, 4), flow(3, "예전 흐름", "superseded", 5, 2), flow(4, "더 예전 흐름", "superseded", 3, 3)] }} onRetry={() => {}} />,
    );
    expect(html).toBe(
      '<ul class="s-flows" aria-label="흐름">' +
        '<li><a href="#/flows/12">장바구니 합계 계산</a><span class="confirmed">단계 6개 중 5개 확인됨</span></li>' +
        '<li><a href="#/flows/13">주문서 합계 표시</a><span class="confirmed">단계 4개 중 4개 확인됨</span></li></ul>' +
        '<details class="older"><summary>이전 분석의 흐름 2개(대체됨)' +
        html.slice(html.indexOf("<svg"), html.indexOf("</svg>") + 6) +
        '</summary><ul class="s-flows" aria-label="이전 분석의 흐름">' +
        '<li><a href="#/flows/3">예전 흐름</a><span class="confirmed">단계 5개 중 2개 확인됨</span></li>' +
        '<li><a href="#/flows/4">더 예전 흐름</a><span class="confirmed">단계 3개 중 3개 확인됨</span></li></ul></details>',
    );
    expect(html).toContain('<svg class="icon icon-chevron"');
  });

  it("R193: no replaced flows, no disclosure; reading and failing to read", () => {
    expect(renderToStaticMarkup(<SessionFlowsView state={{ kind: "ok", flows: [flow(12, "a", "latest", 1, 1)] }} onRetry={() => {}} />)).not.toContain("details");
    expect(renderToStaticMarkup(<SessionFlowsView state={{ kind: "loading" }} onRetry={() => {}} />)).toBe("<p>흐름 목록을 불러오는 중입니다.</p>");
    expect(renderToStaticMarkup(<SessionFlowsView state={{ kind: "failed", at: FAILED_AT }} onRetry={() => {}} />)).toBe(
      `<div class="run-problem"><p role="alert">흐름 목록을 불러오지 못했습니다.${triedHtml()}</p><button class="secondary small" type="button">흐름 목록 다시 읽기</button></div>`,
    );
  });
});

describe("R190, F7: no 「·」 in what the list says", () => {
  it("F7: flows, the warning of a workspace not read, and the three empty states have no 「·」", () => {
    const flows: FlowListItem[] = [
      { id: 1, runId: uuid(1, "a0a0"), sessionId: uuid(1), title: "장바구니 합계", sessionTaskIndex: null, status: "latest", stepCount: 4, confirmedSteps: 3, countedSteps: 4 },
      { id: 2, runId: uuid(2, "a0a0"), sessionId: uuid(1), title: "예전 흐름", sessionTaskIndex: null, status: "superseded", stepCount: 2, confirmedSteps: 2, countedSteps: 2 },
    ];
    const outputs = [
      renderToStaticMarkup(<SessionFlowsView state={{ kind: "ok", flows }} onRetry={() => {}} />),
      renderToStaticMarkup(<SessionFlowsView state={{ kind: "failed", at: FAILED_AT }} onRetry={() => {}} />),
      draw({ kind: "ok", parts: [{ workspace: SHOP, data: null, failedAt: FAILED_AT }, { workspace: NOTES, data: { sessions: { sessions: [session(1)], skippedFiles: 1 }, analyses: [] } }] }),
      draw({ kind: "ok", parts: [] }),
      draw(ok([{ sessions: [] }])),
      draw(ok([{ sessions: [session(1)] }]), { filter: { workspaceId: null, query: "없는 말" } }),
    ];
    expect(outputs[2]).toContain("warn-band");
    expect(outputs.slice(3).every((html) => html.includes('class="empty"'))).toBe(true);
    for (const html of outputs) expect(textOf(html)).not.toContain("·");
  });
});

describe("R194: the band of the run in progress", () => {
  it("R194: the live region is there with no run, empty", () => {
    const html = draw(ok([{ sessions: [session(1)] }]));
    expect(html).toContain('</div><div><p role="status" class="band-status"></p></div><p class="count" role="status">');
  });

  it("R194: with a run the band has the mark, the title and the step in the live region, and the calls and the link outside it", () => {
    const html = draw(ALL_STATES);
    const band = /<div class="run-band">.*?<\/a><\/div>/.exec(html)![0];
    expect(band).toMatch(/^<div class="run-band"><span class="mark mark-run" aria-hidden="true"><\/span><p role="status" class="band-status">/);
    const region = /<p role="status" class="band-status">(.*?)<\/p>/.exec(band)![1];
    expect(region).toBe('<span><span class="band-title">분석 중: 분석 중</span></span><span class="visually-hidden">, </span><span>코드 분석</span>');
    expect(band.slice(band.indexOf("</p>"))).toBe(`</p><span class="calls">모델 호출 7번 중 3번</span><a href="#/analyses/${uuid(7, "a0a0")}">진행 보기</a></div>`);
  });

  it("R194: the band stays when the filter hides the running session", () => {
    const html = draw(ALL_STATES, { filter: { workspaceId: null, query: "흐름 있음" } });
    expect(html).toContain('<div class="run-band">');
    expect(html).not.toContain(">분석 중</h3>");
  });

  it("R194: before the calls are known (until analyzing) the band has no call count", () => {
    const html = draw(ok([{ sessions: [session(1, { title: "준비" })], analyses: [run(1, 1, "preparing_code")] }]));
    expect(/<p role="status" class="band-status">(.*?)<\/p>/.exec(html)![1]).toContain("<span>코드 준비</span>");
    expect(html).not.toContain('class="calls"');
  });

  it("R192, R194: analyzing with no calls counted yet, the band and the row both leave the calls out", () => {
    const html = draw(ok([{ sessions: [session(1, { title: "막 시작" })], analyses: [run(1, 1, "analyzing", { totalCalls: 0, completedCalls: 0 })] }]));
    expect(html).not.toContain('class="calls"');
    expect(html).not.toContain("모델 호출");
    expect(rowOf(html, "막 시작")).toContain('<p class="st-sub">코드 분석</p>');
  });
});

describe("R185, R186: reading the list", () => {
  type Calls = string[];
  const fake = (answers: Record<string, JsonOutcome<unknown>>, calls: Calls) => async <T,>(path: string): Promise<JsonOutcome<T>> => {
    calls.push(path);
    return (answers[path] ?? { kind: "error", at: FAILED_AT }) as JsonOutcome<T>;
  };
  const answers = (): Record<string, JsonOutcome<unknown>> => ({
    "/api/workspaces": { kind: "ok", value: { workspaces: [SHOP, NOTES] } },
    "/api/workspaces/1/sessions": { kind: "ok", value: { sessions: [session(1)], skippedFiles: 1 } },
    "/api/workspaces/1/analyses": { kind: "ok", value: { analyses: [run(1, 1, "failed")] } },
    "/api/workspaces/2/sessions": { kind: "ok", value: { sessions: [], skippedFiles: 0 } },
    "/api/workspaces/2/analyses": { kind: "ok", value: { analyses: [] } },
  });

  it("R186: the workspaces, then the sessions and analyses of each", async () => {
    const calls: Calls = [];
    const load = await readSessionList(fake(answers(), calls));
    expect(calls.sort()).toEqual(["/api/workspaces", "/api/workspaces/1/analyses", "/api/workspaces/1/sessions", "/api/workspaces/2/analyses", "/api/workspaces/2/sessions"]);
    expect(load).toEqual({
      kind: "ok",
      parts: [
        { workspace: SHOP, data: { sessions: { sessions: [session(1)], skippedFiles: 1 }, analyses: [run(1, 1, "failed")] } },
        { workspace: NOTES, data: { sessions: { sessions: [], skippedFiles: 0 }, analyses: [] } },
      ],
    });
  });

  it("R186: one workspace failing is that workspace alone; one gone meanwhile is left out; the list failing is the whole", async () => {
    const a = answers();
    a["/api/workspaces/2/analyses"] = { kind: "error", at: FAILED_AT };
    const one = await readSessionList(fake(a, []));
    expect(one.kind === "ok" && one.parts.map((p) => [p.workspace.id, p.data === null])).toEqual([[1, false], [2, true]]);
    const b = answers();
    b["/api/workspaces/2/sessions"] = { kind: "not_found" };
    const gone = await readSessionList(fake(b, []));
    expect(gone.kind === "ok" && gone.parts.map((p) => p.workspace.id)).toEqual([1]);
    expect(await readSessionList(fake({ "/api/workspaces": { kind: "error", at: FAILED_AT } }, []))).toEqual({ kind: "failed", at: FAILED_AT });
    const c = answers();
    c["/api/workspaces/1/sessions"] = { kind: "no_session" };
    expect(await readSessionList(fake(c, []))).toEqual({ kind: "no_session" });
  });

  it("R185: an analysis event reads the analyses of its workspace alone and replaces only its runs", async () => {
    const calls: Calls = [];
    const before = await readSessionList(fake(answers(), []));
    const a = answers();
    a["/api/workspaces/1/analyses"] = { kind: "ok", value: { analyses: [run(2, 1, "queued"), run(1, 1, "failed")] } };
    const read = await readScope(fake(a, calls), { all: false, analysesOf: new Set([1]) });
    expect(calls).toEqual(["/api/workspaces/1/analyses"]);
    expect(read.kind).toBe("analyses");
    const after = applyScope(before, read);
    expect(after.kind === "ok" && after.parts.map((p) => p.data?.analyses.map((r) => r.status))).toEqual([["queued", "failed"], []]);
    expect(after.kind === "ok" && after.parts[0]!.data!.sessions).toBe(before.kind === "ok" && before.parts[0]!.data!.sessions);
    expect(withAnalyses({ kind: "loading" }, new Map([[1, []]]))).toEqual({ kind: "loading" });
  });

  it("R185: a scoped read that fails asks for everything to be read again, keeping what is shown meanwhile", async () => {
    const before = await readSessionList(fake(answers(), []));
    for (const failure of [{ kind: "error", at: FAILED_AT }, { kind: "not_found" }, { kind: "no_session" }] as const) {
      const a = answers();
      a["/api/workspaces/2/analyses"] = failure;
      const read = await readScope(fake(a, []), { all: false, analysesOf: new Set([1, 2]) });
      expect([failure.kind, read]).toEqual([failure.kind, { kind: "reread_all" }]);
      expect(applyScope(before, read)).toBe(before);
    }
  });

  it("R185, R186: a full read replaces the list; one that fails as a whole keeps a list already shown", async () => {
    const before = await readSessionList(fake(answers(), []));
    const read = await readScope(fake(answers(), []), { all: true });
    expect(read).toEqual({ kind: "list", load: before });
    expect(applyScope({ kind: "loading" }, read)).toEqual(before);
    const failed = await readScope(fake({}, []), { all: true });
    expect(failed).toEqual({ kind: "list", load: { kind: "failed", at: FAILED_AT } });
    expect(applyScope(before, failed)).toBe(before);
    expect(applyScope({ kind: "loading" }, failed)).toEqual({ kind: "failed", at: FAILED_AT });
    expect(applyScope(before, { kind: "list", load: { kind: "no_session" } })).toEqual({ kind: "no_session" });
  });

  it("R196: the active run of the status; unknown when the status cannot be read", async () => {
    const active = { runId: uuid(1, "a0a0"), workspaceId: 1, sessionId: uuid(1) };
    expect(await readActiveRun(fake({ "/api/status": { kind: "ok", value: { activeRun: active } } }, []))).toEqual(active);
    expect(await readActiveRun(fake({ "/api/status": { kind: "ok", value: { activeRun: null } } }, []))).toBeNull();
    expect(await readActiveRun(fake({}, []))).toBeUndefined();
  });

  it("R193: the flows of a session", async () => {
    const calls: Calls = [];
    const flows = [{ id: 1 } as FlowListItem];
    expect(await readSessionFlows(fake({ [`/api/workspaces/1/sessions/${uuid(1)}/flows`]: { kind: "ok", value: { flows } } }, calls), 1, uuid(1))).toEqual({ kind: "ok", flows });
    expect(calls).toEqual([`/api/workspaces/1/sessions/${uuid(1)}/flows`]);
    expect(await readSessionFlows(fake({}, []), 1, uuid(1))).toEqual({ kind: "failed", at: FAILED_AT });
  });

  it("R193: without a session the flows say how to get one, and offer no reading again", async () => {
    const lost = fake({ [`/api/workspaces/1/sessions/${uuid(1)}/flows`]: { kind: "no_session" } }, []);
    const state = await readSessionFlows(lost, 1, uuid(1));
    expect(state).toEqual({ kind: "no_session" });
    expect(renderToStaticMarkup(<SessionFlowsView state={state} onRetry={() => {}} />)).toBe(`<p role="alert">${NO_SESSION_TEXT}</p>`);
  });
});
