// R209, R228: the cancel confirm of the progress screen as a state machine, tested without a DOM.
import { describe, it, expect } from "vitest";
import { CANCEL_CLOSED, cancelAnswerOf, cancelEscape, cancelReducer, type CancelAction, type CancelState } from "../../src/web/progress/cancel";
import { runDetail as detail } from "./sessionFixtures";

describe("R209: the cancel confirm", () => {
  const go = (state: CancelState, ...actions: CancelAction[]) => actions.reduce(cancelReducer, state);

  it("R209: 「분석 취소」 opens it; 「계속 분석」 and Escape close it, giving the focus back", () => {
    expect(go(CANCEL_CLOSED, { type: "open" })).toEqual({ kind: "open" });
    expect(go(CANCEL_CLOSED, { type: "open" }, { type: "close" })).toEqual({ kind: "closed", returnFocus: true });
    expect(go({ kind: "failed" }, { type: "close" })).toEqual({ kind: "closed", returnFocus: true });
  });

  it("R209, R228: sending, a second press sends nothing and neither Escape nor 「계속 분석」 closes it", () => {
    const sending = go(CANCEL_CLOSED, { type: "open" }, { type: "send" });
    expect(sending).toEqual({ kind: "sending" });
    expect(go(sending, { type: "send" })).toBe(sending);
    expect(go(sending, { type: "close" })).toBe(sending);
    expect(go(sending, { type: "open" })).toBe(sending);
  });

  it("R209: 200 and 409 analysis_not_running read the run again; anything else asks to press again", () => {
    expect(cancelAnswerOf({ ok: true, status: 200, value: { analysis: detail("cancelled") } })).toEqual({ type: "answer", outcome: "reread" });
    expect(cancelAnswerOf({ ok: false, status: 409, body: { error: "analysis_not_running" } })).toEqual({ type: "answer", outcome: "reread" });
    expect(cancelAnswerOf({ ok: false, status: 409, body: { error: "other" } })).toEqual({ type: "answer", outcome: "failed" });
    expect(cancelAnswerOf({ ok: false, status: 500, body: null })).toEqual({ type: "answer", outcome: "failed" });
    expect(cancelAnswerOf({ ok: false, status: null, body: null })).toEqual({ type: "answer", outcome: "failed" });
    // A run that is gone and a lost session are said by reading again (「이 분석을 찾을 수 없습니다.」, R176).
    expect(cancelAnswerOf({ ok: false, status: 404, body: { error: "analysis_not_found" } })).toEqual({ type: "answer", outcome: "reread" });
    expect(cancelAnswerOf({ ok: false, status: 401, body: null })).toEqual({ type: "answer", outcome: "reread" });

    const sending: CancelState = { kind: "sending" };
    expect(go(sending, { type: "answer", outcome: "reread" })).toEqual({ kind: "answered" });
    expect(go(sending, { type: "answer", outcome: "failed" })).toEqual({ kind: "failed" });
    expect(go({ kind: "failed" }, { type: "send" })).toEqual({ kind: "sending" });
    // An answer comes only to a confirm that sent.
    expect(go({ kind: "open" }, { type: "answer", outcome: "reread" })).toEqual({ kind: "open" });
  });

  it("R228: Escape closes it, but not a key of an input method's composition", () => {
    expect(cancelEscape({ key: "Escape", isComposing: false, keyCode: 27 })).toEqual({ type: "close" });
    expect(cancelEscape({ key: "Escape", isComposing: true, keyCode: 27 })).toBeNull();
    expect(cancelEscape({ key: "Escape", isComposing: false, keyCode: 229 })).toBeNull();
    expect(cancelEscape({ key: "Enter", isComposing: false, keyCode: 13 })).toBeNull();
  });
});
