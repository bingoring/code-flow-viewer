// 2-14 R485: the confirm in front of explaining a flow: its states, what they say and which buttons they have.
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnalyzerLogin, ExplainEstimate, ExplainEstimateResponse } from "../../src/shared/api";
import { ExplainConfirmView, type ExplainConfirmViewProps } from "../../src/web/flow/ExplainConfirm";
import {
  explainBlockedText,
  explainConfirmReducer,
  explainRequestOf,
  OPENED,
  planTimeText,
  skipTexts,
  type ExplainConfirmAction,
  type ExplainConfirmState,
} from "../../src/web/flow/explainConfirmState";
import { NO_SESSION_TEXT } from "../../src/web/format";
import type { Blocker } from "../../src/web/sessions/model";
import { blockedText } from "../../src/web/sessions/startConfirmState";
import { elementsOf } from "../helpers/elements";
import { textOf } from "../helpers/html";
import { buttons } from "./drawPanel";
import { uuid } from "./sessionFixtures";

const RUN = uuid(1, "a0a0");
const OTHER = uuid(2, "a0a0");
const MAX: AnalyzerLogin = { state: "signed_in", subscription: true, plan: "max" };
const estimate = (over: Partial<ExplainEstimate> = {}): ExplainEstimate => ({
  steps: 5, calls: 1, durationMs: 180_000, fromBatches: false, skipped: { file_changed: 0, commit_gone: 0, repo_missing: 0 }, model: "opus", ...over,
});
const plan = (over: Partial<ExplainEstimate> = {}, login = MAX): ExplainEstimateResponse => ({ estimate: estimate(over), login });
type Read = Extract<ExplainConfirmAction, { type: "read" }>;
const read = (value: ExplainEstimateResponse = plan(), activeRun: Read["activeRun"] = null): Read => ({ type: "read", activeRun, estimate: { ok: true, status: 200, value } });
const failed = (status: number | null, body: Record<string, unknown> | null = null, activeRun: Read["activeRun"] = null): Read => ({ type: "read", activeRun, estimate: { ok: false, status, body } });
const refused = (status: number | null, body: Record<string, unknown> | null = null): ExplainConfirmAction => ({ type: "refused", res: { ok: false, status, body } });
const active = (kind: "analysis" | "explain", runId = OTHER) => ({ runId, workspaceId: 1, sessionId: uuid(9), kind });
const run = (state: ExplainConfirmState, ...actions: ExplainConfirmAction[]) => actions.reduce(explainConfirmReducer, state);
const READY = run(OPENED, read());
const SENDING = run(READY, { type: "send" });

describe("R485: the states of the confirm", () => {
  it("R485: it opens counting, and then has the plan", () => {
    expect(READY).toEqual({ kind: "ready", plan: plan() });
    expect(explainRequestOf(plan({ calls: 3 }))).toEqual({ expectedCalls: 3 });
  });

  it("R485: a running job blocks it, whether the estimate could be read or not; read again when that ends", () => {
    const blocker = { runId: OTHER, title: null, kind: "explain" };
    expect(run(OPENED, read(plan(), active("explain")))).toEqual({ kind: "blocked", blocker });
    expect(run(OPENED, failed(500, null, active("explain")))).toEqual({ kind: "blocked", blocker });
    expect(run(OPENED, read(plan(), active("explain")), read())).toEqual({ kind: "ready", plan: plan() });
    // A status that could not be read blocks nothing: the server refuses the start then.
    expect(run(OPENED, read(plan(), undefined))).toEqual({ kind: "ready", plan: plan() });
  });

  it("R485: with nothing to explain it says so instead of offering it", () => {
    expect(run(OPENED, read(plan({ steps: 0, calls: 0 })))).toEqual({ kind: "nothing", plan: plan({ steps: 0, calls: 0 }) });
  });

  it("R485: a first read that fails can be tried again; a later one leaves what is shown", () => {
    expect(run(OPENED, failed(500))).toEqual({ kind: "failed" });
    expect(run(OPENED, failed(500), { type: "retry" })).toEqual(OPENED);
    expect(run(READY, failed(null))).toBe(READY);
    expect(run(READY, read(plan({ calls: 2 })))).toEqual({ kind: "ready", plan: plan({ calls: 2 }) });
    expect(run(OPENED, failed(404))).toEqual({ kind: "not_found" });
    expect(run(OPENED, failed(401))).toEqual({ kind: "no_session" });
  });

  it("R485: while it is sent, what is read changes nothing: the shown calls are the ones agreed to", () => {
    expect(SENDING).toEqual({ kind: "sending", plan: plan() });
    expect(run(SENDING, read(plan({ calls: 9 }), active("explain")))).toBe(SENDING);
    expect(run(OPENED, { type: "send" })).toBe(OPENED);
  });

  it("R476: more calls than were agreed to: the new number, to be agreed to again", () => {
    const more = estimate({ steps: 9, calls: 2 });
    expect(run(SENDING, refused(409, { error: "confirmation_required", estimate: more }))).toEqual({ kind: "ready", plan: { estimate: more, login: MAX }, refused: "grown" });
    // Sent again, the reason is gone.
    expect(run(SENDING, refused(409, { error: "confirmation_required", estimate: more }), { type: "send" })).toEqual({ kind: "sending", plan: { estimate: more, login: MAX } });
  });

  it("R485: refused because another job began, it says so until the next press", () => {
    const blocked = run(SENDING, refused(409, { error: "analysis_running", activeRunId: OTHER, activeKind: "analysis" }));
    expect(blocked).toEqual({ kind: "blocked", blocker: { runId: OTHER, title: null, kind: "analysis" }, refused: "running" });
    expect(run(blocked, read())).toEqual({ kind: "ready", plan: plan(), refused: "running" });
    expect(run(SENDING, refused(409, { error: "analysis_running", activeRunId: null, activeKind: null }))).toMatchObject({ blocker: { runId: null, kind: null } });
  });

  it("R485: other refusals", () => {
    expect(run(SENDING, refused(409, { error: "nothing_to_explain" }))).toEqual(OPENED);
    expect(run(SENDING, refused(503, { error: "server_stopping" }))).toEqual({ kind: "send_failed", plan: plan(), error: "server_stopping" });
    expect(run(SENDING, refused(null))).toEqual({ kind: "send_failed", plan: plan(), error: "other" });
    expect(run(SENDING, refused(401))).toEqual({ kind: "no_session" });
    expect(run(SENDING, refused(404))).toEqual({ kind: "not_found" });
    // It can be sent again, with a plan that was read in the meantime.
    expect(run(SENDING, refused(null), read(plan({ calls: 2 })), { type: "send" })).toEqual({ kind: "sending", plan: plan({ calls: 2 }) });
  });
});

describe("R485, R487: the words of the confirm", () => {
  const NONE = () => {};
  const element = (state: ExplainConfirmState, over: Partial<ExplainConfirmViewProps> = {}) => <ExplainConfirmView state={state} runId={RUN} onStart={NONE} onRetry={NONE} onClose={NONE} {...over} />;
  const draw = (state: ExplainConfirmState): string => renderToStaticMarkup(element(state));
  const TITLE = "이 흐름의 코드 설명을 만들까요?";

  it("R485: the title is there in every state, names the section and can take the focus", () => {
    for (const state of [OPENED, READY, SENDING]) expect(draw(state)).toMatch(/^<section class="confirm" aria-labelledby="explain-title"><h2 id="explain-title" tabindex="-1">이 흐름의 코드 설명을 만들까요\?<\/h2>/);
  });

  it("R485: how many steps and calls, with which model, for how long, and with which account", () => {
    expect(textOf(draw(READY))).toBe(
      `${TITLE} 단계 5개의 설명을 씁니다. 모델을 1번 부릅니다. 모델: opus. 약 3분 걸릴 것으로 보입니다. 이 모델의 지난 호출 시간으로 어림했습니다. 분석기 로그인: Claude 구독(Max) 설명 만들기 취소`,
    );
  });

  it("R485: how sure the time is", () => {
    expect(planTimeText(estimate({ durationMs: 40_000 }))).toBe("1분 안에 끝날 것으로 보입니다. 이 모델의 지난 호출 시간으로 어림했습니다.");
    expect(planTimeText(estimate({ fromBatches: true }))).toBe("약 3분 걸릴 것으로 보입니다. 코드 설명을 쓴 기록이 없어 분석에 걸린 시간으로 어림했습니다. 더 걸릴 수 있습니다.");
    expect(planTimeText(estimate({ durationMs: null }))).toBe("이 모델로 쓴 기록이 없어 걸리는 시간은 어림하지 못했습니다.");
  });

  it("R485: one sentence for each reason that leaves steps out", () => {
    expect(skipTexts(estimate())).toEqual([]);
    expect(skipTexts(estimate({ skipped: { file_changed: 2, commit_gone: 1, repo_missing: 3 } }))).toEqual([
      "단계 2개는 분석한 뒤에 파일이 바뀌어 뺍니다.",
      "단계 1개는 분석한 커밋이 레포에 없어 뺍니다.",
      "단계 3개는 레포가 등록되어 있지 않거나 폴더가 없어 뺍니다.",
    ]);
  });

  it("R485: nothing to explain: why, and that another analysis would do it; only 「닫기」", () => {
    const html = draw(run(OPENED, read(plan({ steps: 0, calls: 0, skipped: { file_changed: 2, commit_gone: 0, repo_missing: 0 } }))));
    expect(textOf(html)).toBe(`${TITLE} 설명할 수 있는 단계가 없습니다. 단계 2개는 분석한 뒤에 파일이 바뀌어 뺍니다. 다시 분석하면 지금 코드로 흐름을 찾고 설명도 만듭니다. 닫기`);
    // Every step was explained in the meantime: another analysis is no way to more.
    expect(textOf(draw(run(OPENED, read(plan({ steps: 0, calls: 0 })))))).toBe(`${TITLE} 설명할 수 있는 단계가 없습니다. 닫기`);
  });

  it("R485: the buttons of each state", () => {
    const of = (state: ExplainConfirmState) => buttons(draw(state));
    expect(of(OPENED)).toEqual(["취소"]);
    expect(of(READY)).toEqual(["설명 만들기", "취소"]);
    expect(of(SENDING)).toEqual(["시작하는 중입니다", "취소"]);
    expect(of(run(SENDING, refused(null)))).toEqual(["설명 만들기", "취소"]);
    expect(of(run(OPENED, failed(500)))).toEqual(["예상 다시 계산", "취소"]);
    expect(of(run(OPENED, failed(404)))).toEqual(["닫기"]);
    expect(of(run(OPENED, read(plan(), active("analysis"))))).toEqual(["닫기"]);
  });

  it("R485: while it is sent both buttons stay and do nothing", () => {
    const pressed: string[] = [];
    const on = { onStart: () => pressed.push("start"), onClose: () => pressed.push("close") };
    const press = (state: ExplainConfirmState) => elementsOf<{ onClick?: () => void }>(element(state, on), "button").forEach((b) => b.props.onClick?.());
    press(SENDING);
    expect(pressed).toEqual([]);
    expect(draw(SENDING).match(/aria-disabled="true"/g)).toHaveLength(2);
    press(READY);
    expect(pressed).toEqual(["start", "close"]);
  });

  it("R164, R485: Esc closes the confirm and nothing else, but not while it is sent nor while a character is composed", () => {
    const closed: string[] = [];
    const press = (state: ExplainConfirmState, key: string, isComposing = false) => {
      let isStopped = false;
      const e = { key, stopPropagation: () => (isStopped = true), nativeEvent: { isComposing, keyCode: 27 } };
      elementsOf<{ onKeyDown: (e: unknown) => void }>(element(state, { onClose: () => closed.push("closed") }), "section")[0]!.props.onKeyDown(e);
      return [isStopped, closed.splice(0).length];
    };
    expect(press(READY, "Escape")).toEqual([true, 1]);
    expect(press(SENDING, "Escape")).toEqual([true, 0]);
    expect(press(READY, "Enter")).toEqual([false, 0]);
    expect(press(READY, "Escape", true)).toEqual([false, 0]);
  });

  it("R487: what blocks it is told, with the way to its progress", () => {
    const html = draw(run(OPENED, read(plan(), active("explain"))));
    expect(html).toContain("<strong>지금은 코드 설명을 만들 수 없습니다.</strong> 다른 분석의 코드 설명을 쓰고 있습니다. 기다리거나 설명을 멈추면 시작할 수 있습니다.");
    expect(html).toContain(`href="#/analyses/${OTHER}">진행 보기</a>`);
    expect(draw(run(SENDING, refused(409, { error: "analysis_running", activeRunId: null })))).not.toContain("진행 보기");
  });

  it("R487: another flow of the same analysis is called that", () => {
    const own: Blocker = { runId: RUN, title: null, kind: "explain" };
    expect(explainBlockedText(own, RUN)).toBe("같은 분석의 다른 흐름에 코드 설명을 쓰고 있습니다. 기다리거나 설명을 멈추면 시작할 수 있습니다.");
    expect(explainBlockedText(own, OTHER)).toBe(blockedText(own));
  });

  it("R487: an analysis that goes on may be one of the same session: it is not called another one", () => {
    for (const runId of [RUN, OTHER]) expect(explainBlockedText({ runId, title: null, kind: "analysis" }, RUN)).toBe("분석을 하고 있습니다. 한 번에 하나만 실행합니다.");
  });

  it("R487: what a start of an analysis says of the job that blocks it", () => {
    expect(blockedText({ title: "쿠폰 할인 추가", kind: "explain" })).toBe("「쿠폰 할인 추가」의 코드 설명을 쓰고 있습니다. 기다리거나 설명을 멈추면 시작할 수 있습니다.");
    expect(blockedText({ title: null, kind: "explain" })).toBe("다른 분석의 코드 설명을 쓰고 있습니다. 기다리거나 설명을 멈추면 시작할 수 있습니다.");
    expect(blockedText({ title: null, kind: null })).toBe("다른 작업을 시작하는 중입니다. 한 번에 하나만 실행합니다.");
  });

  it("R485: what comes into the open confirm is announced once: by the status that is always there, or as an alert outside it", () => {
    const told = (state: ExplainConfirmState): string[] => [/<div role="status">(.*?)<\/div>/.exec(draw(state))![1]!, ...[...draw(state).matchAll(/role="alert">(.*?)<\/p>/g)].map((m) => m[1]!)].map(textOf);
    expect(told(OPENED)).toEqual(["설명할 단계를 세는 중입니다."]);
    expect(told(READY)[0]).toContain("모델을");
    expect(told(run(OPENED, read(plan(), active("explain"))))).toEqual([expect.stringContaining("다른 분석의 코드 설명을 쓰고 있습니다.")]);
    for (const state of [{ kind: "failed" }, { kind: "not_found" }, { kind: "no_session" }] as const) expect(told(state)).toEqual(["", expect.stringMatching(/./)]);
    expect(told(run(SENDING, refused(null)))).toEqual(["", expect.stringContaining("설명을 시작하지 못했습니다.")]);
    expect(told(run(SENDING, refused(409, { error: "analysis_running", activeRunId: null })))).toEqual(["", expect.stringContaining("다른 작업을 시작하는 중입니다.")]);
    expect(told(run(SENDING, refused(409, { error: "confirmation_required", estimate: estimate({ calls: 2 }) })))).toEqual(["", expect.stringContaining("필요한 호출이 늘었습니다.")]);
  });

  it("R485: failures say what to do", () => {
    expect(textOf(draw(run(SENDING, refused(null))))).toContain("설명을 시작하지 못했습니다. 잠시 뒤 다시 누르세요.");
    expect(textOf(draw(run(SENDING, refused(503, { error: "server_stopping" }))))).toContain("서버가 멈추는 중이라 시작하지 못했습니다.");
    expect(textOf(draw(run(SENDING, refused(409, { error: "confirmation_required", estimate: estimate({ calls: 2 }) }))))).toContain("필요한 호출이 늘었습니다.");
    expect(textOf(draw({ kind: "no_session" }))).toContain(NO_SESSION_TEXT);
  });
});
