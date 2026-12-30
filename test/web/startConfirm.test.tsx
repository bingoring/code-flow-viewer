import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnalysisEstimate, AnalyzerLogin, ResumePreview } from "../../src/shared/api";
import { mergeSessions, rowKeyOf, type Blocker } from "../../src/web/sessions/model";
import { keptAfterBlur } from "../../src/web/focusKeeper";
import { isComposingKey } from "../../src/web/keys";
import { StartConfirm, StartConfirmView, StartOfScreen, type StartConfirmProps } from "../../src/web/sessions/StartConfirm";
import {
  afterAnswer,
  awaitsEstimate,
  changedFileNames,
  CLOSED,
  confirmFocusLost,
  confirmKeyOf,
  confirmSlotReducer,
  escapeAction,
  estimateActionOf,
  focusAfter,
  NO_CONFIRM,
  openConfirmOf,
  openingState,
  pagesAfterFilter,
  previewActionOf,
  readPathOf,
  resumeRequestOf,
  resumeTitleText,
  sendRequestOf,
  sentActionOf,
  startConfirmReducer,
  StartOnItsWay,
  startRequestOf,
  type StartConfirmAction,
  timeText,
  type ConfirmView,
  type EstimateView,
  type ResumeView,
  type StartConfirmState,
} from "../../src/web/sessions/startConfirmState";
import { elementsOf } from "../helpers/elements";
import { textOf } from "../helpers/html";
import { session, SHOP } from "./sessionFixtures";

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
const MAX: AnalyzerLogin = { state: "signed_in", subscription: true, plan: "max" };
const VIEW: EstimateView = { kind: "start", estimate: estimate(), model: "opus", login: MAX };
const OVER: EstimateView = { kind: "start", login: MAX, estimate: estimate({ activityCount: 812, estimatedBatches: 9, estimatedCalls: 10, requiresConfirmation: true }), model: null };
const BLOCKER: Blocker = { runId: RUN, title: "주문 API에 쿠폰 할인 추가", kind: "analysis" };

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
    const other: Blocker = { runId: RUN, title: "다른 세션", kind: "explain" };
    expect(run(open({ runId: null, title: null, kind: null }), { type: "judge", blocker: other })).toEqual({ kind: "blocked", blocker: other });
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
    expect(lostBy(STATES.sending!, sentActionOf({ ok: false, status: 409, body: { error: "analysis_running", activeRunId: RUN, activeKind: "analysis" } }))).toBe("title");
    expect(lostBy(STATES.sending!, sentActionOf({ ok: false, status: 404, body: { error: "session_not_found" } }))).toBe("title");
    expect(lostBy(STATES.blocked!, { type: "judge", blocker: null })).toBe("title");
    expect(lostBy(STATES.loading!, { type: "estimate_loaded", view: VIEW })).toBe("title");
    expect(lostBy(STATES.blocked!, { type: "judge", blocker: { runId: null, title: null, kind: null } })).toBe("title");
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
    expect(estimateActionOf({ ok: true, status: 200, value: { estimate: VIEW.estimate, model: "opus", login: MAX } })).toEqual({ type: "estimate_loaded", view: VIEW });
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
    const sonnet: EstimateView = { ...VIEW, model: "sonnet" };
    expect(run(refreshing, { type: "estimate_loaded", view: sonnet })).toEqual({ kind: "ready", view: sonnet, refreshing: false });
    expect(run(refreshing, { type: "estimate_failed", error: "other" })).toEqual(STATES.ready);
    expect(run(refreshing, { type: "estimate_failed", error: "session_not_found" })).toEqual({ kind: "not_found", error: "session_not_found" });
    // Elsewhere the event changes nothing.
    for (const name of ["blocked", "estimate_failed", "not_found", "started"]) expect([name, run(STATES[name]!, { type: "refresh" })]).toEqual([name, STATES[name]]);
  });

  it.each(["loading", "refreshing"])("R197: a settings event while the estimate is read (%s) reads it anew, and the answer on its way is dropped", (name) => {
    const before = STATES[name]!;
    const after = run(before, { type: "refresh" });
    // The estimate is read once for each state that waits for it.
    expect(after).not.toBe(before);
    expect([after, awaitsEstimate(after)]).toEqual([before, true]);
    expect(run(after, { type: "estimate_loaded", view: OVER, of: before })).toBe(after);
    expect(run(after, { type: "estimate_failed", error: "other", of: before })).toBe(after);
    expect(run(after, { type: "estimate_loaded", view: VIEW, of: after })).toEqual(STATES.ready);
  });

  it("R197, R198: a start that was not begun does not go on showing the model from before a settings event", () => {
    const sonnet: EstimateView = { ...VIEW, model: "sonnet" };
    const grown = sentActionOf({ ok: false, status: 409, body: { error: "confirmation_required", estimate: OVER.estimate } });
    const failed = sentActionOf({ ok: false, status: 500, body: null });
    // After the answer, while it is on its way, and just before the start is pressed.
    for (const state of [
      run(STATES.sending!, failed, { type: "refresh" }),
      run(STATES.sending!, { type: "refresh" }, failed),
      run(STATES.ready!, { type: "refresh" }, { type: "start" }, failed),
      run(STATES.send_failed!, { type: "refresh" }, { type: "start" }, failed),
    ]) {
      expect([state.kind, awaitsEstimate(state)]).toEqual(["send_failed", true]);
      const read = run(state, { type: "estimate_loaded", view: sonnet });
      expect([read, awaitsEstimate(read)]).toEqual([{ kind: "send_failed", view: sonnet, error: "other", refreshing: false }, false]);
      expect(run(state, { type: "estimate_failed", error: "other" })).toEqual({ kind: "send_failed", view: VIEW, error: "other", refreshing: false });
      expect(run(state, { type: "estimate_failed", error: "session_not_found" })).toEqual({ kind: "not_found", error: "session_not_found" });
    }
    for (const state of [run(STATES.sending!, { type: "refresh" }, grown), run(STATES.ready!, { type: "refresh" }, { type: "start" }, grown)]) {
      expect([state.kind, awaitsEstimate(state)]).toEqual(["ready", true]);
      expect(run(state, { type: "estimate_loaded", view: sonnet })).toEqual({ kind: "ready", view: sonnet, refreshing: false, refused: "grown" });
    }
    // No settings event, nothing to read again.
    for (const state of [run(STATES.sending!, failed), run(STATES.sending!, grown), STATES.sending!, run(STATES.sending!, { type: "refresh" })]) expect(awaitsEstimate(state)).toBe(false);
  });
});

describe("R198: starting", () => {
  it("R198: the request carries the confirmation and the calls the confirm showed, and no model", () => {
    expect(startRequestOf(SESSION, OVER.estimate)).toEqual({ sessionId: SESSION, confirm: true, expectedCalls: 10 });
    expect(startRequestOf(SESSION, VIEW.estimate)).toEqual({ sessionId: SESSION, confirm: false, expectedCalls: 6 });
  });

  it("R197, R198, R308, R310: a confirm reads its own estimate or preview, and sends what it shows to its own address", () => {
    expect([readPathOf(3, SESSION, null), readPathOf(3, SESSION, RUN)]).toEqual([`/api/workspaces/3/sessions/${SESSION}/estimate`, `/api/analyses/${RUN}/resume`]);
    expect(sendRequestOf(3, SESSION, OVER)).toEqual({ path: "/api/workspaces/3/analyses", body: { sessionId: SESSION, confirm: true, expectedCalls: 10 } });
    expect(sendRequestOf(3, SESSION, resumeView({ codeVersion: "c".repeat(64) }))).toEqual({ path: `/api/analyses/${RUN}/resume`, body: { codeVersion: "c".repeat(64) } });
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
    expect(after(409, { error: "analysis_running", activeRunId: RUN, activeKind: "analysis" })).toEqual({ kind: "blocked", blocker: { runId: RUN, title: null, kind: "analysis" }, refused: "running" });
    expect(after(409, { error: "analysis_running", activeRunId: null, activeKind: null })).toEqual({ kind: "blocked", blocker: { runId: null, title: null, kind: null }, refused: "running" });
    expect(after(409, { error: "confirmation_required", estimate: OVER.estimate })).toEqual({ kind: "ready", view: { ...VIEW, estimate: OVER.estimate }, refreshing: false, refused: "grown" });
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
    expect(afterAnswer(started, true)).toEqual({ navigate: `#/analyses/${RUN}`, close: false, waits: false });
    expect(afterAnswer(started, false)).toEqual({ navigate: `#/analyses/${RUN}`, close: false, waits: false });
  });

  it("R198: a 202 that comes after the user left the screen moves nothing (the screen the confirm sent from is gone)", () => {
    const started = sentActionOf({ ok: true, status: 202, value: { analysis: { id: RUN } } as never });
    expect(afterAnswer(started, false, true)).toEqual({ navigate: null, close: true, waits: false });
    expect(afterAnswer(started, true, true)).toEqual({ navigate: null, close: false, waits: false });
    expect(afterAnswer(started, true, false)).toEqual({ navigate: `#/analyses/${RUN}`, close: false, waits: false });
  });

  it("R198, R391: any other answer to a confirm that is gone waits for it to be drawn again", () => {
    const running = sentActionOf({ ok: false, status: 409, body: { error: "analysis_running", activeRunId: RUN, activeKind: "analysis" } });
    expect(afterAnswer(running, true)).toEqual({ navigate: null, close: false, waits: false });
    expect(afterAnswer(running, false)).toEqual({ navigate: null, close: false, waits: true });
    expect(afterAnswer(sentActionOf({ ok: false, status: null, body: null }), false)).toEqual({ navigate: null, close: false, waits: true });
  });

  const A = "1:a";
  const B = "1:b";
  const slot = (...actions: Parameters<typeof confirmSlotReducer>[1][]) => actions.reduce(confirmSlotReducer, NO_CONFIRM);

  it("R195: one confirm at a time; the button of its row opens and closes it, and an opened one takes the focus once", () => {
    expect(slot({ type: "toggle", key: A, open: true, held: null })).toEqual({ key: A, sending: false, unseen: false, takeFocus: true, held: null });
    expect(slot({ type: "toggle", key: A, open: true, held: null }, { type: "opened", key: A })).toEqual({ key: A, sending: false, unseen: false, takeFocus: false, held: null });
    expect(slot({ type: "toggle", key: A, open: true, held: null }, { type: "toggle", key: B, open: true, held: null })).toEqual({ key: B, sending: false, unseen: false, takeFocus: true, held: null });
    expect(slot({ type: "toggle", key: A, open: true, held: null }, { type: "toggle", key: A, open: false, held: null })).toEqual(NO_CONFIRM);
    expect(slot({ type: "toggle", key: A, open: true, held: null }, { type: "toggle", key: B, open: false, held: null })).toEqual({ key: A, sending: false, unseen: false, takeFocus: true, held: null });
  });

  it("R198: while it sends, its own button, another row's button and the filters do not take it away", () => {
    const sending = slot({ type: "toggle", key: A, open: true, held: null }, { type: "opened", key: A }, { type: "busy", key: A, busy: true, unseen: false });
    expect(sending).toEqual({ key: A, sending: true, unseen: false, takeFocus: false, held: null });
    expect(confirmSlotReducer(sending, { type: "toggle", key: A, open: false, held: null })).toBe(sending);
    expect(confirmSlotReducer(sending, { type: "toggle", key: B, open: true, held: null })).toBe(sending);
    expect(confirmSlotReducer(sending, { type: "filter" })).toEqual(sending);
    // The answer came: it can close again.
    const answered = confirmSlotReducer(sending, { type: "busy", key: A, busy: false, unseen: false });
    expect(confirmSlotReducer(answered, { type: "toggle", key: A, open: false, held: null })).toEqual(NO_CONFIRM);
  });

  it("R195, R198: where the row stood when its confirm opened is held while it is open, also while it sends", () => {
    const held = { row: A, at: "2026-12-16T05:00:00.000Z" };
    const open = slot({ type: "toggle", key: A, open: true, held });
    expect(open.held).toEqual(held);
    const sending = confirmSlotReducer(confirmSlotReducer(open, { type: "opened", key: A }), { type: "busy", key: A, busy: true, unseen: false });
    expect(sending.held).toEqual(held);
    expect(confirmSlotReducer(sending, { type: "toggle", key: B, open: true, held: { row: B, at: null } }).held).toEqual(held);
    expect(confirmSlotReducer(sending, { type: "filter" }).held).toEqual(held);
    // It failed: the confirm stays with what went wrong, and so does its row.
    expect(confirmSlotReducer(sending, { type: "busy", key: A, busy: false, unseen: false }).held).toEqual(held);
    expect(confirmSlotReducer(open, { type: "toggle", key: B, open: true, held: { row: B, at: null } }).held).toEqual({ row: B, at: null });
    expect(confirmSlotReducer(open, { type: "toggle", key: A, open: false, held: null }).held).toBeNull();
    expect(confirmSlotReducer(open, { type: "filter" }).held).toBeNull();
  });

  it("R187, R195: a change of the filters closes a confirm that does not send, so no row comes back with one that takes the focus", () => {
    expect(slot({ type: "toggle", key: A, open: true, held: null }, { type: "filter" })).toEqual(NO_CONFIRM);
    const back = slot({ type: "toggle", key: A, open: true, held: null }, { type: "busy", key: A, busy: true, unseen: false }, { type: "filter" });
    expect(back).toEqual({ key: A, sending: true, unseen: false, takeFocus: false, held: null });
  });

  it("R391: a start that ended while its row was away keeps its place through the filters, and gives way to another one", () => {
    const away = slot({ type: "toggle", key: A, open: true, held: null }, { type: "busy", key: A, busy: true, unseen: false }, { type: "filter" }, { type: "busy", key: A, busy: false, unseen: true });
    expect(away).toEqual({ key: A, sending: false, unseen: true, takeFocus: false, held: null });
    expect(confirmSlotReducer(away, { type: "filter" })).toBe(away);
    expect(confirmSlotReducer(away, { type: "toggle", key: B, open: true, held: null })).toEqual({ key: B, sending: false, unseen: false, takeFocus: true, held: null });
    expect(confirmSlotReducer(away, { type: "toggle", key: A, open: false, held: null })).toEqual(NO_CONFIRM);
    // Sent again and answered in sight, it goes as any other.
    const again = [{ type: "busy", key: A, busy: true, unseen: false }, { type: "busy", key: A, busy: false, unseen: false }] as const;
    expect(again.reduce(confirmSlotReducer, away)).toEqual({ ...away, unseen: false });
    expect(confirmSlotReducer(again.reduce(confirmSlotReducer, away), { type: "filter" })).toEqual(NO_CONFIRM);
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
    renderToStaticMarkup(<StartConfirmView state={state} titleId="c1" title="「검색 결과에 태그 필터 추가」 분석을 시작할까요?" previousFlows={previousFlows} onAction={() => {}} onStart={() => {}} onRestart={null} />);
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
    const unknown = draw({ kind: "blocked", blocker: { runId: null, title: null, kind: null } });
    expect(textOf(unknown)).toContain("지금은 분석을 시작할 수 없습니다. 다른 작업을 시작하는 중입니다. 한 번에 하나만 실행합니다.");
    expect(unknown).not.toContain("진행 보기");
  });

  it("R197: the estimate, the model, and 「분석 시작」 and 「취소」", () => {
    const html = draw(STATES.ready!);
    expect(html).toContain("<p>작업 412개를 100개씩 나눠 모델을 6번 부릅니다. 모델: opus.</p>");
    // 2-14 R485
    expect(html).toContain("<p>분석이 끝나면 단계마다 코드 설명도 씁니다. 모델을 더 부르고, 그 횟수는 흐름을 찾은 뒤에 정해집니다.</p>");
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

  it("R391: a start that another analysis blocked is told to a screen reader; a block that was there on opening is only shown", () => {
    const blocked = run(STATES.sending!, sentActionOf({ ok: false, status: 409, body: { error: "analysis_running", activeRunId: RUN, activeKind: "analysis" } }), { type: "judge", blocker: BLOCKER });
    const text = '<strong>지금은 분석을 시작할 수 없습니다.</strong> 다른 세션을 분석하고 있습니다: 「주문 API에 쿠폰 할인 추가」.';
    expect(draw(blocked)).toContain(`<p role="alert">${text}`);
    expect(draw(open(BLOCKER))).toContain(`<p>${text}`);
  });

  it("R190, R194: no state of the confirm shows 「·」", () => {
    for (const state of Object.values(STATES)) expect(textOf(draw(state, 2))).not.toContain("·");
  });

  it("R195, R196: the component opens blocked or reading, as the screen judges it", () => {
    const at = (blockedBy: Blocker | null) =>
      renderToStaticMarkup(
        <StartConfirm workspaceId={1} session={{ id: SESSION, title: "검색 결과에 태그 필터 추가" }} resume={null} previousFlows={null} blockedBy={blockedBy} judgeKey={0} takeFocus onOpened={() => {}} onBusy={() => {}} onClose={() => {}} onRestart={null} onRunning={() => {}} />,
      );
    expect(at(BLOCKER)).toContain("지금은 분석을 시작할 수 없습니다.");
    expect(at(null)).toContain("예상을 계산하는 중입니다.");
  });
});

describe("R391: a start whose confirm goes and comes back while it is on its way", () => {
  it("R188, R430: a change of the filters goes back to the first page, but shows the row whose start is sent or whose answer waits", () => {
    const items = mergeSessions([{ workspace: SHOP, sessions: { sessions: Array.from({ length: 120 }, (_, i) => session(i + 1)), skippedFiles: 0 }, analyses: [] }]).items;
    const held = { row: rowKeyOf(items[55]!), at: null };
    const opened = confirmSlotReducer(NO_CONFIRM, { type: "toggle", key: confirmKeyOf(held.row, null), open: true, held });
    const sending = confirmSlotReducer(opened, { type: "busy", key: opened.key!, busy: true, unseen: false });
    const [seen, unseen] = [false, true].map((u) => confirmSlotReducer(sending, { type: "busy", key: opened.key!, busy: false, unseen: u }));
    // Also when the row was found by its words on the first page: without them it is on the second.
    expect([NO_CONFIRM, opened, sending, seen!, unseen!].map((slot) => pagesAfterFilter(slot, items))).toEqual([1, 1, 2, 1, 2]);
    const others = items.filter((i) => i !== items[55]);
    expect([49, 50, 99, 100].map((before) => pagesAfterFilter(sending, [...others.slice(0, before), items[55]!]))).toEqual([1, 2, 2, 3]);
    // Not among what the filters leave.
    expect([others, []].map((left) => pagesAfterFilter(sending, left))).toEqual([1, 1]);
  });

  const started = sentActionOf({ ok: true, status: 202, value: { analysis: { id: RUN } } as never });
  const failed = sentActionOf({ ok: false, status: 500, body: null });
  const OF = readPathOf(1, SESSION, null);
  /** A confirm that sent VIEW from this screen and was drawn; `drawAgain` draws it anew, as its row does on coming back. */
  function sent() {
    const start = new StartOnItsWay();
    start.begin(OF, VIEW);
    const drawAgain = () => {
      const drawn = { state: openingState(BLOCKER, start, OF), gone: () => {} };
      drawn.gone = start.show(OF, (answer) => void (drawn.state = startConfirmReducer(drawn.state, answer)));
      return drawn;
    };
    return { start, drawAgain };
  }

  it("R391: drawn anew it says that it is sending, whatever blocks a start now, and offers nothing to press", () => {
    const { start } = sent();
    expect(openingState(null, start, OF)).toEqual({ kind: "sending", view: VIEW, refreshing: true });
    const html = renderToStaticMarkup(
      <StartOfScreen value={start}>
        <StartConfirm workspaceId={1} session={{ id: SESSION, title: "t" }} resume={null} previousFlows={null} blockedBy={BLOCKER} judgeKey={0} takeFocus={false} onOpened={() => {}} onBusy={() => {}} onClose={() => {}} onRestart={null} onRunning={() => {}} />
      </StartOfScreen>,
    );
    expect(textOf(html)).toContain("시작하는 중입니다");
    expect(html).not.toMatch(/<button(?![^>]*aria-disabled="true")/);
  });

  it("R391: how it ended is said in the confirm that is drawn then", () => {
    const { start, drawAgain } = sent();
    const [first, second] = [drawAgain(), drawAgain()];
    first.gone(); // the one before it goes after the new one came
    expect(start.end(failed, false)).toEqual({ navigate: null, close: false, waits: false });
    expect(first.state.kind).toBe("sending");
    expect(second.state).toEqual({ kind: "send_failed", view: VIEW, error: "other", refreshing: true });
    // It is over: another one can be sent, and opens as any other.
    expect(start.sending).toBe(false);
    expect([openingState(null, start, OF).kind, openingState(BLOCKER, start, OF).kind]).toEqual(["loading", "blocked"]);
  });

  it("R198, R391: with none drawn the answer waits and is said by every confirm that is drawn again, unless the run started", () => {
    const answered = (answer: StartConfirmAction) => {
      const { start, drawAgain } = sent();
      drawAgain().gone();
      return { start, drawAgain, then: start.end(answer, false) };
    };
    expect(answered(started).then).toEqual({ navigate: `#/analyses/${RUN}`, close: false, waits: false });
    const { start, drawAgain, then } = answered(failed);
    expect(then).toEqual({ navigate: null, close: false, waits: true });
    // Only the confirm that sent it says so.
    expect(openingState(null, start, readPathOf(1, SESSION, RUN))).toEqual({ kind: "loading" });
    const back = drawAgain();
    expect(back.state).toEqual({ kind: "send_failed", view: VIEW, error: "other", refreshing: true });
    // Each letter of a search may take its row away and bring it back.
    back.gone();
    expect(drawAgain().state).toEqual({ kind: "send_failed", view: VIEW, error: "other", refreshing: true });
    // It is over once the user sends again, or opens this confirm or another one by its button.
    start.begin(OF, VIEW);
    expect(openingState(null, start, OF)).toEqual({ kind: "sending", view: VIEW, refreshing: true });
    // Answered in sight this time, the one before is not said either.
    const gone = start.show(OF, () => {});
    expect(start.end(failed, false).waits).toBe(false);
    gone();
    expect(openingState(null, start, OF)).toEqual({ kind: "loading" });
    const opened = answered(failed);
    expect(openingState(null, opened.start, OF, true)).toEqual({ kind: "loading" });
    const takes: StartConfirmAction[] = [];
    opened.start.show(OF, (answer) => void takes.push(answer), true)();
    expect([takes, openingState(null, opened.start, OF)]).toEqual([[], { kind: "loading" }]);
    // Another confirm is not told how this one ended.
    const other = answered(failed);
    other.start.show(readPathOf(1, SESSION, RUN), (answer) => void takes.push(answer))();
    expect([takes, openingState(null, other.start, OF).kind]).toEqual([[], "send_failed"]);
    // What it has to confirm anew is kept as well.
    const grown = answered(sentActionOf({ ok: false, status: 409, body: { error: "confirmation_required", estimate: OVER.estimate } }));
    expect(grown.drawAgain().state).toEqual({ kind: "ready", view: { ...VIEW, estimate: OVER.estimate }, refreshing: true, refused: "grown" });
  });

  it("R197, R391: drawn anew it reads the estimate again, as the model may have changed while it was away; a resume keeps the model of its run", () => {
    const { drawAgain, start } = sent();
    drawAgain().gone();
    start.end(failed, false);
    expect(awaitsEstimate(drawAgain().state)).toBe(true);
    const resumed = new StartOnItsWay();
    const of = readPathOf(1, SESSION, RUN);
    resumed.begin(of, resumeView());
    expect(openingState(null, resumed, of)).toEqual({ kind: "sending", view: resumeView() });
    resumed.end(failed, false);
    expect(openingState(null, resumed, of)).toEqual({ kind: "send_failed", view: resumeView(), error: "other" });
  });

  it("R391: an answer that comes between the drawing of a confirm and its taking answers is given to it", () => {
    const { start } = sent();
    const drawn = { state: openingState(BLOCKER, start, OF) };
    expect(start.end(failed, false).waits).toBe(true);
    expect(drawn.state.kind).toBe("sending");
    start.show(OF, (answer) => void (drawn.state = startConfirmReducer(drawn.state, answer)));
    expect(drawn.state).toEqual({ kind: "send_failed", view: VIEW, error: "other", refreshing: true });
  });

  it("R198, R391: a confirm that shows an estimate again says why the start before was not begun, until it is pressed", () => {
    const running = run(STATES.sending!, sentActionOf({ ok: false, status: 409, body: { error: "analysis_running", activeRunId: RUN, activeKind: "analysis" } }));
    // The other analysis ended by now: the estimate is read anew.
    const read = run(running, { type: "judge", blocker: BLOCKER }, { type: "judge", blocker: null }, { type: "estimate_loaded", view: VIEW });
    expect(read).toEqual({ kind: "ready", view: VIEW, refreshing: false, refused: "running" });
    const grown = run(STATES.sending!, sentActionOf({ ok: false, status: 409, body: { error: "confirmation_required", estimate: OVER.estimate } }), { type: "refresh" }, { type: "estimate_loaded", view: OVER });
    expect(grown).toEqual({ kind: "ready", view: OVER, refreshing: false, refused: "grown" });
    for (const [state, text] of [[read, "그때 다른 작업을 하고 있어 시작하지 않았습니다."], [grown, "그사이 세션이 길어져 시작하지 않았습니다."]] as const) {
      const html = renderToStaticMarkup(<StartConfirmView state={state} titleId="c1" title="t" previousFlows={null} onAction={() => {}} onStart={() => {}} onRestart={null} />);
      expect(html).toContain(`</h4><p role="alert">${text}`);
      expect(run(state, { type: "start" })).not.toHaveProperty("refused");
    }
    // A block that was there when the confirm opened refused nothing.
    expect(run(open(BLOCKER), { type: "judge", blocker: null }, { type: "estimate_loaded", view: VIEW })).toEqual({ kind: "ready", view: VIEW, refreshing: false });
  });

  it("R391: the reason is kept when the estimate after it could not be read and is computed again", () => {
    const running = run(STATES.sending!, sentActionOf({ ok: false, status: 409, body: { error: "analysis_running", activeRunId: RUN, activeKind: "analysis" } }));
    const failedOnce = run(running, { type: "judge", blocker: null }, { type: "estimate_failed", error: "other" });
    expect(failedOnce.kind).toBe("estimate_failed");
    expect(run(failedOnce, { type: "retry_estimate" }, { type: "estimate_loaded", view: VIEW })).toEqual({ kind: "ready", view: VIEW, refreshing: false, refused: "running" });
  });

  it("R198, R391: a user who left the screen is not taken anywhere, also when back at the same address", () => {
    for (const [left, address] of [[true, false], [false, true]] as const) {
      const { start } = sent();
      start.left = left;
      expect(start.end(started, address)).toEqual({ navigate: null, close: true, waits: false });
    }
  });
});

const PREVIEW: ResumePreview = { runId: RUN, doneCalls: 2, remainingCalls: 3, model: "opus", estimatedMs: 4 * 60_000, newActivities: 0, changedFiles: [], codeVersion: "a".repeat(64) };
const resumeView = (over: Partial<ResumePreview> = {}, login = MAX): ResumeView => ({ kind: "resume", resume: { ...PREVIEW, ...over }, login });
const changed = (path: string, state: "changed" | "missing" = "changed") => ({ repoKey: "example.com/acme/shop", displayName: "shop", path, state });

describe("R318: the confirm of a resume is the same machine", () => {
  it("R308, R318: the preview is read like an estimate; a run that cannot be resumed says so", () => {
    expect(previewActionOf({ ok: true, status: 200, value: { resume: PREVIEW, login: MAX } })).toEqual({ type: "estimate_loaded", view: resumeView() });
    const no = (status: number | null, error?: string) => run(STATES.loading!, previewActionOf({ ok: false, status, body: error === undefined ? null : { error } }));
    expect(no(409, "resume_unavailable")).toEqual({ kind: "unavailable" });
    expect(no(404, "analysis_not_found")).toEqual({ kind: "unavailable" });
    expect(no(503, "server_stopping")).toEqual({ kind: "estimate_failed" });
    expect(no(null)).toEqual({ kind: "estimate_failed" });
    expect(no(401)).toEqual({ kind: "no_session" });
    expect(run({ kind: "unavailable" }, { type: "cancel" })).toEqual({ kind: "closed", returnFocus: true, reloadList: false });
  });

  it("R310, R320: files that changed meanwhile show the confirm again with what is new; a run gone meanwhile says so", () => {
    expect(resumeRequestOf(PREVIEW)).toEqual({ codeVersion: PREVIEW.codeVersion });
    const sending: StartConfirmState = { kind: "sending", view: resumeView() };
    const after = (status: number, body: Record<string, unknown>) => run(sending, sentActionOf({ ok: false, status, body }));
    const next = { ...PREVIEW, changedFiles: [changed("src/app.ts")], codeVersion: "b".repeat(64) };
    const again = after(409, { error: "resume_changed", resume: next });
    expect(again).toEqual({ kind: "ready", view: { kind: "resume", resume: next, login: MAX }, refreshing: false, refused: "files" });
    // Pressed again, the notice goes and the new version is sent.
    expect(run(again, { type: "start" })).toEqual({ kind: "sending", view: resumeView(next) });
    expect(after(409, { error: "resume_unavailable" })).toEqual({ kind: "unavailable" });
    expect(after(404, { error: "analysis_not_found" })).toEqual({ kind: "unavailable" });
    expect(after(409, { error: "analysis_running", activeRunId: RUN, activeKind: "analysis" })).toEqual({ kind: "blocked", blocker: { runId: RUN, title: null, kind: "analysis" }, refused: "running" });
    expect(after(503, { error: "server_stopping" })).toEqual({ kind: "send_failed", view: resumeView(), error: "server_stopping" });
    // An answer of the other kind of confirm is no answer to this one.
    expect(after(409, { error: "confirmation_required", estimate: OVER.estimate })).toEqual({ kind: "send_failed", view: resumeView(), error: "other" });
    expect(run(STATES.sending!, sentActionOf({ ok: false, status: 409, body: { error: "resume_changed", resume: next } }))).toEqual({ kind: "send_failed", view: VIEW, error: "other" });
    expect(after(409, { error: "resume_changed" })).toEqual({ kind: "send_failed", view: resumeView(), error: "other" });
  });

  it("R228, R319: 「처음부터 분석」 going with a new preview gives the focus to the title", () => {
    const withIt: StartConfirmState = { kind: "ready", view: resumeView({ newActivities: 2 }), refreshing: false };
    const without: StartConfirmState = { kind: "ready", view: resumeView(), refreshing: false };
    expect(focusAfter(withIt, without, true)).toBe("title");
    expect(focusAfter(withIt, { kind: "sending", view: withIt.view }, true)).toBeNull();
  });

  it("R195, R318: a row's two confirms share its one slot, and the run stays in the key", () => {
    expect([confirmKeyOf("1:a", null), confirmKeyOf("1:a", RUN)]).toEqual(["1:a", `1:a#${RUN}`]);
    // What is open says the slot's own key: what the confirm says (it sends, it closed) goes back under it.
    expect(openConfirmOf("1:a", "1:a")).toEqual({ key: "1:a", resume: null });
    expect(openConfirmOf(`1:a#${RUN}`, "1:a")).toEqual({ key: `1:a#${RUN}`, resume: RUN });
    for (const other of [null, "1:b", `1:b#${RUN}`, "1:ab"]) expect(openConfirmOf(other, "1:a")).toBeNull();
    // 「처음부터 분석」 of a resume opens the other one in its place, which takes the focus.
    const opened = confirmSlotReducer(NO_CONFIRM, { type: "toggle", key: confirmKeyOf("1:a", RUN), open: true, held: null });
    expect(confirmSlotReducer(opened, { type: "toggle", key: "1:a", open: true, held: null })).toEqual({ key: "1:a", sending: false, unseen: false, takeFocus: true, held: null });
  });
});

describe("R195, R318, decision 1: the confirm of a resume and the one of a new analysis are two", () => {
  it("R318: going from one to the other mounts another confirm, so that nothing the first one showed can be sent", () => {
    const props: StartConfirmProps = { workspaceId: 1, session: { id: SESSION, title: "t" }, resume: RUN, previousFlows: null, blockedBy: null, judgeKey: 0, takeFocus: true, onOpened: () => {}, onBusy: () => {}, onClose: () => {}, onRestart: null, onRunning: () => {} };
    const keys = [RUN, "a0a00000-0000-4000-8000-000000000008", null].map((resume) => StartConfirm({ ...props, resume }).key);
    expect(new Set(keys).size).toBe(3);
  });
});

describe("R312, R315, R319, R320: what the confirm says", () => {
  const draw = (state: StartConfirmState, onRestart: (() => void) | null = () => {}, previousFlows: number | null = null) =>
    renderToStaticMarkup(<StartConfirmView state={state} titleId="c1" title={resumeTitleText("태그 필터")} previousFlows={previousFlows} onAction={() => {}} onStart={() => {}} onRestart={onRestart} />);
  const ready = (view: ConfirmView): StartConfirmState => ({ kind: "ready", view, refreshing: false });

  it("R319: the title, the calls made and left, the time and the login", () => {
    const html = draw(ready(resumeView()));
    expect(textOf(html)).toBe(
      "「태그 필터」 분석을 이어서 할까요? 모델 호출 5번 가운데 2번을 마쳤습니다. 남은 3번만 부릅니다. 모델: opus. 약 4분 걸릴 것으로 보입니다. 이 모델의 지난 호출 시간으로 어림했습니다. 분석이 끝나면 단계마다 코드 설명도 씁니다. 모델을 더 부르고, 그 횟수는 흐름을 찾은 뒤에 정해집니다. 분석기 로그인: Claude 구독(Max) 이어서 분석 취소",
    );
    expect(html).not.toContain("note-warn");
    expect(resumeTitleText(null)).toBe("분석을 이어서 할까요?");
  });

  it("R319: with no call left it says so, and neither a time nor a login", () => {
    const text = textOf(draw(ready(resumeView({ doneCalls: 5, remainingCalls: 0, estimatedMs: 0 }))));
    expect(text).toContain("모델 호출 5번을 모두 마쳤습니다. 모델을 더 부르지 않고 결과를 합치고 확인합니다.");
    expect(text).not.toMatch(/걸릴|로그인/);
  });

  it("R312: the time is said in minutes, or that there is no record to go by", () => {
    const at = (estimatedMs: number | null) => timeText({ ...VIEW, estimate: estimate({ estimatedMs }) });
    expect(at(59_999)).toBe("1분 안에 끝날 것으로 보입니다. 이 모델의 지난 호출 시간으로 어림했습니다.");
    expect(at(60_000)).toMatch(/^약 1분 걸릴 것으로 보입니다\./);
    expect(at(11.6 * 60_000)).toMatch(/^약 12분 걸릴 것으로 보입니다\./);
    expect(at(null)).toBe("이 모델로 분석한 기록이 없어 걸리는 시간은 어림하지 못했습니다.");
  });

  it("R319: over 10 minutes, or over the threshold of calls, it says that a stop on the way loses nothing", () => {
    const KEPT = "도중에 사용 한도에 걸려도 마친 결과는 남습니다. 나중에 이어서 분석할 수 있습니다.";
    const says = (view: ConfirmView) => draw(ready(view)).includes(KEPT);
    expect(says({ ...VIEW, estimate: estimate({ estimatedMs: 10 * 60_000 }) })).toBe(false);
    expect(says({ ...VIEW, estimate: estimate({ estimatedMs: 10 * 60_000 + 1 }) })).toBe(true);
    expect(says(OVER)).toBe(true);
    expect(says(resumeView({ estimatedMs: 11 * 60_000 }))).toBe(true);
    expect(says(resumeView({ estimatedMs: 10 * 60_000 }))).toBe(false);
    // No time to go by, and a resume has no threshold: said while a call is left.
    expect(says(resumeView({ estimatedMs: null }))).toBe(true);
    expect(says(resumeView({ estimatedMs: null, remainingCalls: 0 }))).toBe(false);
  });

  it("R319: later activities and changed files are warned of, five by name, and 「처음부터 분석」 comes", () => {
    const files = [changed("src/a.ts"), changed("src/b.ts", "missing"), ...["c", "d", "e", "f", "g"].map((n) => changed(`src/${n}.ts`))];
    expect(changedFileNames(files)).toEqual({ names: ["shop/src/a.ts", "shop/src/b.ts (지금 없거나 읽을 수 없음)", "shop/src/c.ts", "shop/src/d.ts", "shop/src/e.ts"], more: "그 밖에 2개" });
    expect(changedFileNames(files.slice(0, 5)).more).toBeNull();
    const html = draw(ready(resumeView({ changedFiles: files, newActivities: 4 })));
    expect(html.match(/<p class="note-warn">/g)).toHaveLength(2);
    expect(textOf(html)).toContain("앞 분석 뒤에 이어진 작업 4개는 들어가지 않습니다. 함께 분석하려면 처음부터 분석하세요.");
    expect(textOf(html)).toContain("앞 분석 뒤에 바뀐 파일이 7개 있습니다.");
    expect(html).toContain('<li class="mono">shop/src/a.ts</li>');
    expect(html).toContain('<button type="button">이어서 분석</button><button class="secondary" type="button">처음부터 분석</button><button class="secondary" type="button">취소</button>');
    // Nothing left out, or no session to start over with: no such button.
    expect(draw(ready(resumeView()))).not.toContain("처음부터 분석</button>");
    expect(draw(ready(resumeView({ newActivities: 1 })), null)).not.toContain("처음부터 분석</button>");
    // While sending it keeps its place, unpressable.
    expect(draw({ kind: "sending", view: resumeView({ newActivities: 1 }) })).toContain('<button class="secondary" type="button" aria-disabled="true">처음부터 분석</button>');
  });

  it("R320: files that changed meanwhile are said first, as an alert; a run that cannot be resumed offers to start over", () => {
    expect(draw({ kind: "ready", view: resumeView({ changedFiles: [changed("src/a.ts")] }), refreshing: false, refused: "files" })).toContain(
      '</h4><p role="alert">그사이 파일이 달라져 시작하지 않았습니다. 내용을 확인하고 다시 누르세요.</p>',
    );
    expect(draw({ kind: "unavailable" })).toContain(
      '<p role="alert">이 분석은 이어서 할 수 없습니다. 처음부터 분석하세요.</p><div class="actions"><button type="button">처음부터 분석</button><button class="secondary" type="button">취소</button></div>',
    );
    // Without the session nothing can start over, and it does not say to.
    expect(draw({ kind: "unavailable" }, null)).toContain(
      '<p role="alert">이 분석은 이어서 할 수 없고, 세션 기록을 찾지 못해 처음부터 분석할 수도 없습니다.</p><div class="actions"><button class="secondary" type="button">취소</button></div>',
    );
  });

  it("R195, R319: 「처음부터 분석」 starts over, but not while the resume is being sent", () => {
    let pressed = 0;
    const press = (state: StartConfirmState) => {
      const view = <StartConfirmView state={state} titleId="c1" title="t" previousFlows={null} onAction={() => {}} onStart={() => {}} onRestart={() => pressed++} />;
      const button = elementsOf<{ children: string; onClick?: () => void }>(view, "button").find((b) => b.props.children === "처음부터 분석");
      expect(button).toBeDefined();
      button!.props.onClick?.();
      return pressed;
    };
    expect(press(ready(resumeView({ newActivities: 1 })))).toBe(1);
    expect(press({ kind: "sending", view: resumeView({ newActivities: 1 }) })).toBe(1);
    expect(press({ kind: "unavailable" })).toBe(2);
  });

  it("R315: signed out is a warning, never a block; another way in and not knowing are said plainly", () => {
    const login = (l: AnalyzerLogin) => draw(ready({ ...VIEW, login: l }));
    expect(login({ state: "signed_out" })).toMatch(/<p class="note-warn"><svg.*?<\/svg>분석기가 로그인되어 있지 않습니다\. 터미널에서 claude를 열어 로그인하세요\.<\/p>.*<button type="button">분석 시작<\/button>/);
    expect(login({ state: "signed_in", subscription: true, plan: null })).toContain('<p class="note">분석기 로그인: Claude 구독</p>');
    expect(login({ state: "signed_in", subscription: false, plan: null })).toContain('<p class="note">분석기 로그인: Claude 구독이 아닌 방식</p>');
    expect(login({ state: "unknown" })).toContain('<p class="note">분석기 로그인을 확인하지 못했습니다.</p>');
  });
});
