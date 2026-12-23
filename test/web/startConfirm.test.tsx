import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnalysisEstimate } from "../../src/shared/api";
import type { Blocker } from "../../src/web/sessions/model";
import { keptAfterBlur } from "../../src/web/focusKeeper";
import { isComposingKey } from "../../src/web/keys";
import { StartConfirm, StartConfirmView } from "../../src/web/sessions/StartConfirm";
import {
  afterAnswer,
  awaitsEstimate,
  CLOSED,
  confirmFocusLost,
  confirmSlotReducer,
  escapeAction,
  estimateActionOf,
  focusAfter,
  NO_CONFIRM,
  sentActionOf,
  startConfirmReducer,
  startRequestOf,
  type StartConfirmAction,
  type StartConfirmState,
} from "../../src/web/sessions/startConfirmState";
import { textOf } from "../helpers/html";

const SESSION = "5e550000-0000-4000-8000-000000000001";
const RUN = "a0a00000-0000-4000-8000-000000000007";
const estimate = (over: Partial<AnalysisEstimate> = {}): AnalysisEstimate => ({
  sessionId: SESSION,
  activityCount: 412,
  batchSize: 100,
  estimatedBatches: 5,
  estimatedCalls: 6,
  confirmThreshold: 6,
  requiresConfirmation: false,
  estimatedMs: null,
  ...over,
});
const VIEW = { estimate: estimate(), model: "opus" };
const OVER = { estimate: estimate({ activityCount: 812, estimatedBatches: 9, estimatedCalls: 10, requiresConfirmation: true }), model: null };
const BLOCKER: Blocker = { runId: RUN, title: "주문 API에 쿠폰 할인 추가" };

const STATES: Record<string, StartConfirmState> = {
  blocked: { kind: "blocked", blocker: BLOCKER },
  loading: { kind: "loading" },
  ready: { kind: "ready", view: VIEW, refreshing: false },
  refreshing: { kind: "ready", view: VIEW, refreshing: true },
  estimate_failed: { kind: "estimate_failed" },
  not_found: { kind: "not_found", error: "session_not_found" },
  sending: { kind: "sending", view: VIEW },
  send_failed: { kind: "send_failed", view: VIEW, error: "other" },
  started: { kind: "started", runId: RUN, view: VIEW },
  no_session: { kind: "no_session" },
};
const run = (state: StartConfirmState, ...actions: StartConfirmAction[]) => actions.reduce(startConfirmReducer, state);
const open = (blocker: Blocker | null) => startConfirmReducer(CLOSED, { type: "open", blocker });

describe("R195, R196: opening the start confirm", () => {
  it("R196: another run in progress opens it blocked, and no estimate is read", () => {
    const s = open(BLOCKER);
    expect(s).toEqual({ kind: "blocked", blocker: BLOCKER });
    expect(awaitsEstimate(s)).toBe(false);
  });

  it("R197: otherwise it opens reading the estimate", () => {
    const s = open(null);
    expect(s).toEqual({ kind: "loading" });
    expect(awaitsEstimate(s)).toBe(true);
  });

  it("R196: judged again after a status read, a block that is gone reads the estimate; one still there names its run", () => {
    expect(run(open(BLOCKER), { type: "judge", blocker: null })).toEqual({ kind: "loading" });
    const other = { runId: RUN, title: "다른 세션" };
    expect(run(open({ runId: null, title: null }), { type: "judge", blocker: other })).toEqual({ kind: "blocked", blocker: other });
    // A judgement changes nothing outside the block.
    for (const name of ["loading", "ready", "estimate_failed", "sending", "send_failed"]) expect([name, run(STATES[name]!, { type: "judge", blocker: BLOCKER })]).toEqual([name, STATES[name]]);
  });

  it("R228: the machine says when the focus goes to the title (open) and back to the button (closed)", () => {
    expect(focusAfter(CLOSED, open(null), false)).toBe("title");
    expect(focusAfter(CLOSED, open(BLOCKER), false)).toBe("title");
    expect(focusAfter(STATES.ready!, run(STATES.ready!, { type: "cancel" }), false)).toBe("trigger");
    expect(focusAfter(STATES.not_found!, run(STATES.not_found!, { type: "reload_list" }), false)).toBe("trigger");
    expect(focusAfter(STATES.ready!, CLOSED, false)).toBeNull();
  });

  it("R195, R228, WCAG 2.4.3: a step that takes away the focused control gives the focus to the title", () => {
    const lostBy = (before: StartConfirmState, ...actions: StartConfirmAction[]) => focusAfter(before, run(before, ...actions), true);
    // 「예상 다시 계산」 goes; 「시작하는 중입니다」 goes on 409 and 404; 「닫기」 and 「진행 보기」 go when the block is gone.
    expect(lostBy(STATES.estimate_failed!, { type: "retry_estimate" })).toBe("title");
    expect(lostBy(STATES.sending!, sentActionOf({ ok: false, status: 409, body: { error: "analysis_running", activeRunId: RUN } }))).toBe("title");
    expect(lostBy(STATES.sending!, sentActionOf({ ok: false, status: 404, body: { error: "session_not_found" } }))).toBe("title");
    expect(lostBy(STATES.blocked!, { type: "judge", blocker: null })).toBe("title");
    expect(lostBy(STATES.loading!, { type: "estimate_loaded", view: VIEW })).toBe("title");
    expect(lostBy(STATES.blocked!, { type: "judge", blocker: { runId: null, title: null } })).toBe("title");
    // The start button stays the same control while sending and after a failed send or a new estimate.
    expect(lostBy(STATES.ready!, { type: "start" })).toBeNull();
    expect(lostBy(STATES.sending!, sentActionOf({ ok: false, status: 503, body: { error: "server_stopping" } }))).toBeNull();
    expect(lostBy(STATES.sending!, sentActionOf({ ok: false, status: 409, body: { error: "confirmation_required", estimate: OVER.estimate } }))).toBeNull();
    expect(lostBy(STATES.ready!, { type: "refresh" })).toBeNull();
    // A control that is still there keeps the focus; a step that changes nothing moves nothing.
    expect(focusAfter(STATES.estimate_failed!, STATES.loading!, false)).toBeNull();
    expect(focusAfter(STATES.blocked!, STATES.blocked!, true)).toBeNull();
  });

  it("R195, R228: a focus that was on the page before a step stays there; only the confirm's own control going moves it", () => {
    // A status read takes the block away: 「닫기」 and 「진행 보기」 go (blocked -> loading), a step the server causes.
    const before = STATES.blocked!;
    const after = run(before, { type: "judge", blocker: null });
    // The focus was on the page for another reason, nothing of the confirm had it: no move.
    expect(focusAfter(before, after, confirmFocusLost(null, true))).toBeNull();
    // What of the confirm had it last is still drawn (its title): no move.
    expect(focusAfter(before, after, confirmFocusLost({ isConnected: true }, true))).toBeNull();
    // 「닫기」 had it and went, and the focus fell to the page: the title.
    expect(focusAfter(before, after, confirmFocusLost({ isConnected: false }, true))).toBe("title");
    // 「닫기」 went, but the focus is somewhere else already: no move.
    expect(focusAfter(before, after, confirmFocusLost({ isConnected: false }, false))).toBeNull();
    // The user left 「닫기」 for a blank place before it went: it is forgotten, so its going moves nothing.
    const close = { isConnected: true };
    const kept = keptAfterBlur({ el: close }, close, null);
    close.isConnected = false;
    expect(focusAfter(before, after, confirmFocusLost(kept?.el ?? null, true))).toBeNull();
  });
});

describe("R195, R228: closing the start confirm", () => {
  it("R195: Escape and 「취소」 close it from every state but sending, giving the focus back to the button", () => {
    for (const [name, state] of Object.entries(STATES)) {
      const closed = run(state, { type: "cancel" });
      if (name === "sending" || name === "started") expect([name, closed]).toEqual([name, state]);
      else expect([name, closed]).toEqual([name, { kind: "closed", returnFocus: true, reloadList: false }]);
    }
  });

  it("R228: a key during composition is no Escape of the confirm", () => {
    expect(isComposingKey({ isComposing: true, keyCode: 27 })).toBe(true);
    expect(isComposingKey({ isComposing: false, keyCode: 229 })).toBe(true);
    expect(isComposingKey({ isComposing: false, keyCode: 27 })).toBe(false);
    expect(isComposingKey({})).toBe(false);
    expect(escapeAction({ key: "Escape", isComposing: false, keyCode: 27 })).toEqual({ type: "cancel" });
    expect(escapeAction({ key: "Escape", isComposing: true, keyCode: 27 })).toBeNull();
    expect(escapeAction({ key: "Escape", isComposing: false, keyCode: 229 })).toBeNull();
    expect(escapeAction({ key: "Enter", isComposing: false, keyCode: 13 })).toBeNull();
  });

  it("R197: 「세션 목록 다시 읽기」 closes it and asks the list to be read again", () => {
    expect(run(STATES.not_found!, { type: "reload_list" })).toEqual({ kind: "closed", returnFocus: true, reloadList: true });
  });
});

describe("R197: the estimate", () => {
  it("R197: a read estimate is shown; 404 says which file or workspace is gone; anything else can be computed again", () => {
    expect(estimateActionOf({ ok: true, status: 200, value: { estimate: VIEW.estimate, model: "opus", login: { state: "unknown" } } })).toEqual({ type: "estimate_loaded", view: VIEW });
    expect(estimateActionOf({ ok: false, status: 404, body: { error: "session_not_found" } })).toEqual({ type: "estimate_failed", error: "session_not_found" });
    expect(estimateActionOf({ ok: false, status: 404, body: { error: "workspace_not_found" } })).toEqual({ type: "estimate_failed", error: "workspace_not_found" });
    expect(estimateActionOf({ ok: false, status: 503, body: { error: "server_stopping" } })).toEqual({ type: "estimate_failed", error: "other" });
    expect(estimateActionOf({ ok: false, status: null, body: null })).toEqual({ type: "estimate_failed", error: "other" });

    expect(run(STATES.loading!, { type: "estimate_loaded", view: VIEW })).toEqual(STATES.ready);
    expect(run(STATES.loading!, { type: "estimate_failed", error: "workspace_not_found" })).toEqual({ kind: "not_found", error: "workspace_not_found" });
    const failed = run(STATES.loading!, { type: "estimate_failed", error: "other" });
    expect(failed).toEqual({ kind: "estimate_failed" });
    expect(run(failed, { type: "retry_estimate" })).toEqual({ kind: "loading" });
  });

  it("R197: an estimate nobody waits for is dropped", () => {
    for (const name of ["blocked", "ready", "sending", "send_failed", "not_found"]) {
      expect([name, run(STATES[name]!, { type: "estimate_loaded", view: OVER })]).toEqual([name, STATES[name]]);
    }
  });

  it("R185, R197: a settings event reads the estimate again and keeps what is shown meanwhile", () => {
    const refreshing = run(STATES.ready!, { type: "refresh" });
    expect(refreshing).toEqual({ kind: "ready", view: VIEW, refreshing: true });
    expect(awaitsEstimate(refreshing)).toBe(true);
    const sonnet = { estimate: VIEW.estimate, model: "sonnet" };
    expect(run(refreshing, { type: "estimate_loaded", view: sonnet })).toEqual({ kind: "ready", view: sonnet, refreshing: false });
    expect(run(refreshing, { type: "estimate_failed", error: "other" })).toEqual(STATES.ready);
    expect(run(refreshing, { type: "estimate_failed", error: "session_not_found" })).toEqual({ kind: "not_found", error: "session_not_found" });
    // Elsewhere the event changes nothing.
    for (const name of ["blocked", "loading", "estimate_failed", "sending"]) expect([name, run(STATES[name]!, { type: "refresh" })]).toEqual([name, STATES[name]]);
  });
});

describe("R198: starting", () => {
  it("R198: the request carries the confirmation and the calls the confirm showed, and no model", () => {
    expect(startRequestOf(SESSION, OVER.estimate)).toEqual({ sessionId: SESSION, confirm: true, expectedCalls: 10 });
    expect(startRequestOf(SESSION, VIEW.estimate)).toEqual({ sessionId: SESSION, confirm: false, expectedCalls: 6 });
  });

  it("R198, decision 1: only a shown estimate starts; a second press while sending does nothing", () => {
    const sending = run(STATES.ready!, { type: "start" });
    expect(sending).toEqual(STATES.sending);
    expect(run(sending, { type: "start" })).toBe(sending);
    expect(run(STATES.send_failed!, { type: "start" })).toEqual(STATES.sending);
    for (const name of ["blocked", "loading", "estimate_failed", "not_found", "started"]) expect([name, run(STATES[name]!, { type: "start" })]).toEqual([name, STATES[name]]);
  });

  it("R198: each answer of the start leads to its state", () => {
    const after = (status: number, body: Record<string, unknown>) =>
      run(STATES.sending!, sentActionOf(status === 202 ? { ok: true, status, value: body as never } : { ok: false, status, body }));
    expect(after(202, { analysis: { id: RUN } })).toEqual({ kind: "started", runId: RUN, view: VIEW });
    expect(after(409, { error: "analysis_running", activeRunId: RUN })).toEqual({ kind: "blocked", blocker: { runId: RUN, title: null } });
    expect(after(409, { error: "analysis_running", activeRunId: null })).toEqual({ kind: "blocked", blocker: { runId: null, title: null } });
    expect(after(409, { error: "confirmation_required", estimate: OVER.estimate })).toEqual({ kind: "ready", view: { estimate: OVER.estimate, model: "opus" }, refreshing: false });
    expect(after(404, { error: "session_not_found" })).toEqual({ kind: "not_found", error: "session_not_found" });
    expect(after(404, { error: "workspace_not_found" })).toEqual({ kind: "not_found", error: "workspace_not_found" });
    expect(after(503, { error: "server_stopping" })).toEqual({ kind: "send_failed", view: VIEW, error: "server_stopping" });
    expect(after(400, { error: "invalid_body" })).toEqual({ kind: "send_failed", view: VIEW, error: "other" });
    expect(after(409, { error: "confirmation_required" })).toEqual({ kind: "send_failed", view: VIEW, error: "other" });
    expect(run(STATES.sending!, sentActionOf({ ok: false, status: null, body: null }))).toEqual({ kind: "send_failed", view: VIEW, error: "other" });
    // An answer comes only to a confirm that sent.
    expect(run(STATES.ready!, sentActionOf({ ok: false, status: 503, body: { error: "server_stopping" } }))).toEqual(STATES.ready);
  });
});

describe("R198: what the screen does around a start", () => {
  it("R198: a 202 goes to the progress of the run, even when the confirm is gone meanwhile", () => {
    const started = sentActionOf({ ok: true, status: 202, value: { analysis: { id: RUN } } as never });
    expect(afterAnswer(started, true)).toEqual({ navigate: `#/analyses/${RUN}`, close: false });
    expect(afterAnswer(started, false)).toEqual({ navigate: `#/analyses/${RUN}`, close: false });
  });

  it("R198: a 202 that comes after the user left the screen moves nothing (the screen the confirm sent from is gone)", () => {
    const started = sentActionOf({ ok: true, status: 202, value: { analysis: { id: RUN } } as never });
    expect(afterAnswer(started, false, true)).toEqual({ navigate: null, close: true });
    expect(afterAnswer(started, true, true)).toEqual({ navigate: null, close: false });
    expect(afterAnswer(started, true, false)).toEqual({ navigate: `#/analyses/${RUN}`, close: false });
  });

  it("R198: any other answer to a confirm that is gone closes its place in the list", () => {
    const running = sentActionOf({ ok: false, status: 409, body: { error: "analysis_running", activeRunId: RUN } });
    expect(afterAnswer(running, true)).toEqual({ navigate: null, close: false });
    expect(afterAnswer(running, false)).toEqual({ navigate: null, close: true });
    expect(afterAnswer(sentActionOf({ ok: false, status: null, body: null }), false)).toEqual({ navigate: null, close: true });
  });

  const A = "1:a";
  const B = "1:b";
  const slot = (...actions: Parameters<typeof confirmSlotReducer>[1][]) => actions.reduce(confirmSlotReducer, NO_CONFIRM);

  it("R195: one confirm at a time; the button of its row opens and closes it, and an opened one takes the focus once", () => {
    expect(slot({ type: "toggle", key: A, open: true })).toEqual({ key: A, sending: false, takeFocus: true });
    expect(slot({ type: "toggle", key: A, open: true }, { type: "opened", key: A })).toEqual({ key: A, sending: false, takeFocus: false });
    expect(slot({ type: "toggle", key: A, open: true }, { type: "toggle", key: B, open: true })).toEqual({ key: B, sending: false, takeFocus: true });
    expect(slot({ type: "toggle", key: A, open: true }, { type: "toggle", key: A, open: false })).toEqual(NO_CONFIRM);
    expect(slot({ type: "toggle", key: A, open: true }, { type: "toggle", key: B, open: false })).toEqual({ key: A, sending: false, takeFocus: true });
  });

  it("R198: while it sends, its own button, another row's button and the filters do not take it away", () => {
    const sending = slot({ type: "toggle", key: A, open: true }, { type: "opened", key: A }, { type: "busy", key: A, busy: true });
    expect(sending).toEqual({ key: A, sending: true, takeFocus: false });
    expect(confirmSlotReducer(sending, { type: "toggle", key: A, open: false })).toBe(sending);
    expect(confirmSlotReducer(sending, { type: "toggle", key: B, open: true })).toBe(sending);
    expect(confirmSlotReducer(sending, { type: "filter" })).toEqual(sending);
    // The answer came: it can close again.
    const answered = confirmSlotReducer(sending, { type: "busy", key: A, busy: false });
    expect(confirmSlotReducer(answered, { type: "toggle", key: A, open: false })).toEqual(NO_CONFIRM);
  });

  it("R187, R195: a change of the filters closes a confirm that does not send, so no row comes back with one that takes the focus", () => {
    expect(slot({ type: "toggle", key: A, open: true }, { type: "filter" })).toEqual(NO_CONFIRM);
    const back = slot({ type: "toggle", key: A, open: true }, { type: "busy", key: A, busy: true }, { type: "filter" });
    expect(back).toEqual({ key: A, sending: true, takeFocus: false });
  });
});

describe("R176: a lost session", () => {
  it("R176: 401 on the estimate or the start says how to open the screen again, and the confirm can be closed", () => {
    expect(estimateActionOf({ ok: false, status: 401, body: { error: "unauthorized" } })).toEqual({ type: "estimate_failed", error: "no_session" });
    expect(run(STATES.loading!, estimateActionOf({ ok: false, status: 401, body: null }))).toEqual({ kind: "no_session" });
    expect(run(STATES.refreshing!, estimateActionOf({ ok: false, status: 401, body: null }))).toEqual({ kind: "no_session" });
    expect(run(STATES.sending!, sentActionOf({ ok: false, status: 401, body: null }))).toEqual({ kind: "no_session" });
    expect(run(STATES.no_session!, { type: "cancel" })).toEqual({ kind: "closed", returnFocus: true, reloadList: false });
  });
});

describe("R195-R198: drawing the start confirm", () => {
  const draw = (state: StartConfirmState, previousFlows: number | null = null) =>
    renderToStaticMarkup(<StartConfirmView state={state} titleId="c1" title="검색 결과에 태그 필터 추가" previousFlows={previousFlows} onAction={() => {}} onStart={() => {}} />);
  const TITLE = '<h4 id="c1" tabindex="-1">「검색 결과에 태그 필터 추가」 분석을 시작할까요?</h4>';

  it("R195, F17: the title is the same h4 in every state, and the section is named by it", () => {
    for (const [name, state] of Object.entries(STATES)) {
      expect([name, draw(state).startsWith(`<section class="confirm" aria-labelledby="c1">${TITLE}`)]).toEqual([name, true]);
    }
    expect(draw(CLOSED)).toBe("");
  });

  it("R196: blocked says why in bold, names the run's session, and has 「진행 보기」 and 「닫기」", () => {
    const html = draw(STATES.blocked!);
    expect(html).toContain(`<p><strong>지금은 분석을 시작할 수 없습니다.</strong> 다른 세션을 분석하고 있습니다: 「주문 API에 쿠폰 할인 추가」. 분석은 한 번에 하나만 합니다.</p>`);
    expect(html).toContain(`<div class="actions"><a class="button secondary" href="#/analyses/${RUN}">진행 보기</a><button class="secondary" type="button">닫기</button></div>`);
    const unknown = draw({ kind: "blocked", blocker: { runId: null, title: null } });
    expect(textOf(unknown)).toContain("지금은 분석을 시작할 수 없습니다. 다른 세션을 분석하고 있습니다. 분석은 한 번에 하나만 합니다.");
    expect(unknown).not.toContain("진행 보기");
  });

  it("R197: the estimate, the model, and 「분석 시작」 and 「취소」", () => {
    const html = draw(STATES.ready!);
    expect(html).toContain("<p>작업 412개를 100개씩 나눠 모델을 6번 부릅니다. 모델: opus.</p>");
    expect(html).toContain('<div class="actions"><button type="button">분석 시작</button><button class="secondary" type="button">취소</button></div>');
    expect(html).not.toContain("note-warn");
    expect(html).not.toContain("대체됨");
    expect(draw({ kind: "ready", view: { ...VIEW, model: null }, refreshing: false })).toContain("모델: 계정 기본 모델.");
  });

  it("R197: over the threshold a warning comes and the button says the calls", () => {
    const html = draw({ kind: "ready", view: OVER, refreshing: false });
    expect(html).toContain("<p>작업 812개를 100개씩 나눠 모델을 10번 부릅니다. 모델: 계정 기본 모델.</p>");
    expect(html).toMatch(/<p class="note-warn"><svg class="icon icon-warning"[^>]*aria-hidden="true"[^>]*>.*?<\/svg>평소 기준인 6번보다 많이 부릅니다\. 사용량을 그만큼 더 씁니다\.<\/p>/);
    expect(html).toContain('<button type="button">10번 불러 분석 시작</button>');
  });

  it("R197: the replace sentence comes only when the session has latest flows", () => {
    expect(draw(STATES.ready!, 3)).toContain("<p>분석을 마치면 지금 흐름 3개는 「대체됨」으로 바뀝니다.</p>");
    expect(draw(STATES.ready!, null)).not.toContain("대체됨");
  });

  it("R197: reading, failing to read, and a missing session file or workspace", () => {
    expect(draw(STATES.loading!)).toContain("<p>예상을 계산하는 중입니다.</p>");
    const failed = draw(STATES.estimate_failed!);
    expect(failed).toContain('<p role="alert">예상을 계산하지 못했습니다.</p>');
    expect(failed).toContain('<button class="secondary" type="button">예상 다시 계산</button>');
    expect(draw(STATES.not_found!)).toContain('<p role="alert">세션 파일을 찾을 수 없습니다.</p><div class="actions"><button class="secondary" type="button">세션 목록 다시 읽기</button></div>');
    expect(draw({ kind: "not_found", error: "workspace_not_found" })).toContain('<p role="alert">작업 폴더가 지워졌습니다.</p>');
  });

  it("R176: a lost session is said with the open command, with 「취소」", () => {
    expect(draw(STATES.no_session!)).toContain('<p role="alert">화면을 열려면 열기 명령(/code-flow-viewer:open)을 실행하세요.</p><div class="actions"><button class="secondary" type="button">취소</button></div>');
  });

  it("R198, R228: while sending the button keeps its place and focus, aria-disabled, and says it is starting", () => {
    for (const state of [STATES.sending!, STATES.started!]) {
      const html = draw(state);
      expect(html).toContain('<button type="button" aria-disabled="true" data-busy="true">시작하는 중입니다</button>');
      // R228: the other button keeps its words, so it is drawn inactive, not busy.
      expect(html).toContain('<button class="secondary" type="button" aria-disabled="true">취소</button>');
      expect(html).not.toContain(" disabled=");
    }
  });

  it("R198: a failed start says why in the confirm (role alert) and keeps the button", () => {
    const stopping = draw({ kind: "send_failed", view: VIEW, error: "server_stopping" });
    expect(stopping).toContain('<p role="alert">서버가 멈추는 중이라 시작하지 못했습니다.</p>');
    expect(stopping).toContain('<button type="button">분석 시작</button>');
    expect(draw(STATES.send_failed!)).toContain('<p role="alert">분석을 시작하지 못했습니다. 잠시 뒤 다시 누르세요.</p>');
  });

  it("R190, R194: no state of the confirm shows 「·」", () => {
    for (const state of Object.values(STATES)) expect(textOf(draw(state, 2))).not.toContain("·");
  });

  it("R195, R196: the component opens blocked or reading, as the screen judges it", () => {
    const at = (blockedBy: Blocker | null) =>
      renderToStaticMarkup(
        <StartConfirm workspaceId={1} session={{ id: SESSION, title: "검색 결과에 태그 필터 추가" }} previousFlows={null} blockedBy={blockedBy} judgeKey={0} takeFocus onOpened={() => {}} onBusy={() => {}} onClose={() => {}} onRunning={() => {}} />,
      );
    expect(at(BLOCKER)).toContain("지금은 분석을 시작할 수 없습니다.");
    expect(at(null)).toContain("예상을 계산하는 중입니다.");
  });
});
