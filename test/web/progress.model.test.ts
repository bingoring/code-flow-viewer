// R203-R209: the progress of an analysis as data (2-6 domain-entities §2.8), tested without a DOM.
import { describe, it, expect } from "vitest";
import type { AnalysisRunDetail, AnalysisRunStatus, RepoCodeState } from "../../src/shared/api";
import { ELAPSED_TICK_MS } from "../../src/web/format";
import {
  CANCEL_CLOSED,
  cancelAnswerOf,
  cancelEscape,
  cancelReducer,
  codeBasisText,
  factsOf,
  focusAfter,
  headingText,
  leadText,
  PHASE_SHORT,
  STATUS_TEXT,
  statusTextOf,
  STEP_LABELS,
  stepsOf,
  stoppedStepOf,
  stoppedWordOf,
  warningBandOf,
  type CancelAction,
  type CancelState,
  type FocusView,
  type StepState,
} from "../../src/web/progress/model";
import { runDetail } from "./sessionFixtures";

const TZ = "Asia/Seoul";
type Phase = NonNullable<AnalysisRunDetail["stoppedPhase"]>;

const detail = runDetail;

const repo = (over: Partial<RepoCodeState>): RepoCodeState => ({
  repoKey: "github.com/example/shop-api",
  displayName: "api",
  copyPath: "/home/dev/projects/shop/api",
  baseCopyPath: "/home/dev/projects/shop/api",
  usedTempWorktree: false,
  commit: "0123456789abcdef",
  branch: "main",
  targetBranch: "main",
  dirty: false,
  ...over,
});

const statesOf = (r: AnalysisRunDetail): StepState[] => stepsOf(r).map((s) => s.state);

describe("R205: the steps of a run", () => {
  it("R205: four steps in order with their names", () => {
    expect(stepsOf(detail("queued")).map((s) => STEP_LABELS[s.name])).toEqual(["세션 읽기", "코드 준비", "코드 분석", "단계 확인"]);
  });

  it("R205: running, the steps before the current one are done and those after wait; queued waits on all; completed is all done", () => {
    expect(statesOf(detail("queued"))).toEqual(["waiting", "waiting", "waiting", "waiting"]);
    expect(statesOf(detail("reading_session"))).toEqual(["current", "waiting", "waiting", "waiting"]);
    expect(statesOf(detail("preparing_code"))).toEqual(["done", "current", "waiting", "waiting"]);
    expect(statesOf(detail("analyzing"))).toEqual(["done", "done", "current", "waiting"]);
    expect(statesOf(detail("verifying"))).toEqual(["done", "done", "done", "current"]);
    expect(statesOf(detail("completed"))).toEqual(["done", "done", "done", "done"]);
  });

  it("R205: a failed or cancelled run stops at the step its recorded phase names (queued is 「세션 읽기」), never guessed", () => {
    const cases: [Phase, string, StepState[]][] = [
      ["queued", "read", ["stopped", "waiting", "waiting", "waiting"]],
      ["reading_session", "read", ["stopped", "waiting", "waiting", "waiting"]],
      ["preparing_code", "prepare", ["done", "stopped", "waiting", "waiting"]],
      ["analyzing", "analyze", ["done", "done", "stopped", "waiting"]],
      ["verifying", "verify", ["done", "done", "done", "stopped"]],
    ];
    for (const status of ["failed", "cancelled"] as const) {
      for (const [phase, step, states] of cases) {
        const r = detail(status, { stoppedPhase: phase });
        expect([status, phase, stoppedStepOf(r)]).toEqual([status, phase, step]);
        expect([status, phase, statesOf(r)]).toEqual([status, phase, states]);
      }
    }
  });

  it("R205: without a recorded phase (a run from before migration 6) there is no step list", () => {
    for (const status of ["failed", "cancelled"] as const) {
      expect(stoppedStepOf(detail(status))).toBeNull();
      expect(stepsOf(detail(status))).toEqual([]);
    }
    // A running or completed run has no stopped step.
    expect(stoppedStepOf(detail("analyzing"))).toBeNull();
    expect(stoppedStepOf(detail("completed"))).toBeNull();
  });

  it("R205: the stopped step says 「멈춤」 when the run failed and 「취소됨」 when it was cancelled", () => {
    expect(stoppedWordOf(detail("failed"))).toBe("멈춤");
    expect(stoppedWordOf(detail("cancelled"))).toBe("취소됨");
  });
});

describe("R206: what each step says", () => {
  const detailOf = (r: AnalysisRunDetail, name: string) => stepsOf(r).find((s) => s.name === name)!;

  it("R206: the three kinds of copy once 「코드 준비」 is done; a temporary worktree names its first repo's target branch, else 7 of its commit", () => {
    const temp = { codeBasis: "temp_worktree" as const, codeState: { basis: "temp_worktree" as const, repos: [repo({}), repo({ usedTempWorktree: true, branch: null, targetBranch: "feature/coupon" })], missingEditFiles: [], skippedEditFiles: [] } };
    expect(codeBasisText(detail("analyzing", { codeBasis: "session_copy" }))).toBe("세션 때의 사본");
    expect(codeBasisText(detail("analyzing", temp))).toBe("임시 worktree(feature/coupon)");
    const noTarget = { ...temp, codeState: { ...temp.codeState, repos: [repo({ usedTempWorktree: true, branch: null, targetBranch: null, commit: "abcdef0123456789" })] } };
    expect(codeBasisText(detail("analyzing", noTarget))).toBe("임시 worktree(abcdef0)");
    expect(codeBasisText(detail("analyzing", { codeBasis: "current_fallback" }))).toBe("지금 코드");
    // Nothing to name: no basis yet, or a temporary worktree whose repos are not known.
    expect(codeBasisText(detail("preparing_code"))).toBeNull();
    expect(codeBasisText(detail("analyzing", { codeBasis: "temp_worktree", codeState: null }))).toBeNull();

    expect(detailOf(detail("analyzing", temp), "prepare").detail).toBe("임시 worktree(feature/coupon)");
    expect(detailOf(detail("completed", { codeBasis: "session_copy" }), "prepare").detail).toBe("세션 때의 사본");
    // Not before it is done.
    expect(detailOf(detail("preparing_code", { codeBasis: "session_copy" }), "prepare").detail).toBeNull();
    expect(detailOf(detail("failed", { codeBasis: "session_copy", stoppedPhase: "preparing_code" }), "prepare").detail).toBeNull();
  });

  it("R206: the current 「코드 분석」 says its calls and draws them as progress; before they are counted, neither", () => {
    const step = detailOf(detail("analyzing", { totalCalls: 7, completedCalls: 3, toolCalls: 42 }), "analyze");
    expect(step.detail).toBe("모델 호출 7번 중 3번, 도구 호출 42번");
    expect(step.progress).toEqual({ value: 3, max: 7 });
    const early = detailOf(detail("analyzing"), "analyze");
    expect(early.detail).toBeNull();
    expect(early.progress).toBeNull();
    // Waiting or done steps draw no progress.
    expect(stepsOf(detail("verifying", { totalCalls: 7, completedCalls: 7 })).every((s) => s.progress === null)).toBe(true);
  });

  it("R206: a stopped 「코드 분석」 says where it stopped, with no progress", () => {
    const step = detailOf(detail("failed", { stoppedPhase: "analyzing", totalCalls: 7, completedCalls: 1 }), "analyze");
    expect(step.detail).toBe("모델 호출 7번 중 1번에서 멈춤");
    expect(step.progress).toBeNull();
    expect(detailOf(detail("cancelled", { stoppedPhase: "analyzing" }), "analyze").detail).toBeNull();
  });

  it("R206: completed, 「세션 읽기」 says the work and the edited files of the summary", () => {
    const summary = { flowCount: 3, activityCount: 412, fileEditCount: 9, truncatedFieldCount: 0 };
    expect(detailOf(detail("completed", { summary }), "read").detail).toBe("작업 412개, 수정한 파일 9개");
    // Only a completed run has a summary.
    expect(detailOf(detail("analyzing"), "read").detail).toBeNull();
    expect(detailOf(detail("completed"), "read").detail).toBeNull();
  });
});

describe("R203: the status sentence", () => {
  it("R203: one sentence for each status", () => {
    expect(STATUS_TEXT).toEqual({
      queued: "분석을 준비하고 있습니다.",
      reading_session: "세션 기록을 읽고 있습니다.",
      preparing_code: "분석할 코드를 준비하고 있습니다.",
      analyzing: "코드를 분석하고 있습니다.",
      verifying: "분석 결과를 코드와 대조하고 있습니다.",
      failed: "분석하지 못했습니다.",
      cancelled: "분석을 취소했습니다.",
    });
    for (const [status, text] of Object.entries(STATUS_TEXT)) expect(statusTextOf(detail(status as AnalysisRunStatus))).toBe(text);
  });

  it("R203: completed is built from the flows it saved: some, none, or none because it was not verified", () => {
    expect(statusTextOf(detail("completed", { verified: true, flowCount: 3 }))).toBe("분석을 마쳤습니다. 흐름 3개를 찾았습니다.");
    expect(statusTextOf(detail("completed", { verified: true, flowCount: 0 }))).toBe("분석을 마쳤지만 흐름을 찾지 못했습니다.");
    expect(statusTextOf(detail("completed", { verified: false, flowCount: 0 }))).toBe("분석을 마쳤습니다. 단계를 확인하기 전 버전이라 흐름이 없습니다.");
    // The saved count, not the analyzer's own count in the summary.
    const summary = { flowCount: 5, activityCount: 1, fileEditCount: 1, truncatedFieldCount: 0 };
    expect(statusTextOf(detail("completed", { verified: true, flowCount: 3, summary }))).toBe("분석을 마쳤습니다. 흐름 3개를 찾았습니다.");
  });

  it("R203: a detail where only the calls changed reads the same sentence: it changes with the status alone", () => {
    const before = detail("analyzing", { totalCalls: 7, completedCalls: 3, toolCalls: 40 });
    const after = detail("analyzing", { totalCalls: 7, completedCalls: 4, toolCalls: 44 });
    expect(statusTextOf(after)).toBe(statusTextOf(before));
    expect(statusTextOf(detail("verifying"))).not.toBe(statusTextOf(before));
  });

  it("R192, R194: the short step names stay those of the running statuses", () => {
    expect(PHASE_SHORT).toEqual({ queued: "시작 준비", reading_session: "세션 읽기", preparing_code: "코드 준비", analyzing: "코드 분석", verifying: "단계 확인" });
  });
});

describe("R202, R208: the head and the facts", () => {
  it("R202: the h1 names the session once it is known, and the lead says where and when it started", () => {
    expect(headingText(null)).toBe("분석");
    expect(headingText("주문 API에 쿠폰 할인 추가")).toBe("분석: 주문 API에 쿠폰 할인 추가");
    expect(leadText("shop", "2026-12-18T00:40:00.000Z", TZ)).toBe("shop 작업 폴더에서 12월 18일 09:40에 시작한 세션");
    expect(leadText("shop", null, TZ)).toBeNull();
  });

  const facts = (r: AnalysisRunDetail, now = Date.parse("2026-12-18T05:06:30.000Z")) => factsOf(r, { now, timeZone: TZ });

  it("R208: running, the model, the start and the time gone by; the model is a machine string, the account's default is not", () => {
    expect(facts(detail("analyzing", { model: "opus" }))).toEqual([
      { term: "모델", value: "opus", mono: true },
      { term: "시작", value: "12월 18일 14:02", mono: false },
      { term: "지난 시간", value: "4분째", mono: false },
      { term: "Claude Code", value: "2.4.1", mono: false },
    ]);
    expect(facts(detail("queued", { claudeVersion: null }), Date.parse("2026-12-18T05:02:20.000Z"))).toEqual([
      { term: "모델", value: "계정 기본 모델", mono: false },
      { term: "시작", value: "12월 18일 14:02", mono: false },
      { term: "지난 시간", value: "1분 안", mono: false },
    ]);
  });

  it("R208: ended, the time it took; completed, the work it analyzed; no time taken (server_restart), no such row", () => {
    const summary = { flowCount: 3, activityCount: 412, fileEditCount: 9, truncatedFieldCount: 0 };
    expect(facts(detail("completed", { model: "opus", durationMs: 400_000, summary }))).toEqual([
      { term: "모델", value: "opus", mono: true },
      { term: "시작", value: "12월 18일 14:02", mono: false },
      { term: "걸린 시간", value: "6분 40초", mono: false },
      { term: "분석한 작업", value: "412개", mono: false },
      { term: "Claude Code", value: "2.4.1", mono: false },
    ]);
    expect(facts(detail("failed", { failureCode: "auth_failed", durationMs: 72_000 })).map((f) => [f.term, f.value])).toContainEqual(["걸린 시간", "1분 12초"]);
    const restarted = facts(detail("failed", { failureCode: "server_restart", durationMs: null }));
    expect(restarted.map((f) => f.term)).toEqual(["모델", "시작", "Claude Code"]);
  });

  it("R230: the time gone by is computed again every 30 s", () => {
    expect(ELAPSED_TICK_MS).toBe(30_000);
  });
});

describe("R207: the copy warning", () => {
  it("R207: no warning and a copy of the session: no band", () => {
    expect(warningBandOf(detail("analyzing", { codeBasis: "session_copy" }))).toBeNull();
  });

  it("R207: the server's warnings as they are", () => {
    expect(warningBandOf(detail("analyzing", { codeBasis: "temp_worktree", warnings: ["세션 브랜치의 임시 worktree에서 분석합니다."] }))).toEqual({
      lead: null,
      items: ["세션 브랜치의 임시 worktree에서 분석합니다."],
    });
  });

  it("R207: the current code leads, in the present while it runs and in the past once it ended, before the warnings", () => {
    const strong = "세션의 수정이 이 코드에 없습니다.";
    expect(warningBandOf(detail("analyzing", { codeBasis: "current_fallback", warnings: ["w"] }))).toEqual({ lead: { strong, text: "지금 코드로 분석합니다." }, items: ["w"] });
    for (const status of ["completed", "failed", "cancelled"] as const) {
      expect(warningBandOf(detail(status, { codeBasis: "current_fallback" }))).toEqual({ lead: { strong, text: "지금 코드로 분석했습니다." }, items: [] });
    }
  });
});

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

describe("R209, R228, WCAG 2.4.3: where the focus goes", () => {
  const view = (over: Partial<FocusView> = {}): FocusView => ({ load: "ok", running: true, cancel: CANCEL_CLOSED, flowsFailed: false, again: false, ...over });

  it("R209: opening the confirm moves the focus to its title; closing it by the user gives it back to 「분석 취소」", () => {
    expect(focusAfter(view(), view({ cancel: { kind: "open" } }), false)).toBe("cancel_title");
    expect(focusAfter(view({ cancel: { kind: "open" } }), view({ cancel: { kind: "closed", returnFocus: true } }), true)).toBe("cancel_trigger");
    expect(focusAfter(view({ cancel: { kind: "failed" } }), view({ cancel: { kind: "closed", returnFocus: true } }), true)).toBe("cancel_trigger");
  });

  it("R209: the answer of the cancel (200, 409) takes the confirm away: the focus goes to the status sentence", () => {
    expect(focusAfter(view({ cancel: { kind: "sending" } }), view({ cancel: { kind: "answered" } }), true)).toBe("status");
  });

  it("WCAG 2.4.3: the run ending takes 「분석 취소」 or the open confirm away: the focus goes to the status sentence", () => {
    expect(focusAfter(view(), view({ running: false }), true)).toBe("status");
    expect(focusAfter(view({ cancel: { kind: "open" } }), view({ running: false, cancel: { kind: "open" } }), true)).toBe("status");
    expect(focusAfter(view({ cancel: { kind: "sending" } }), view({ running: false, cancel: { kind: "sending" } }), true)).toBe("status");
  });

  it("WCAG 2.4.3: 「분석 정보 다시 읽기」 going takes the focus to the h1; one for the flows, to the status sentence", () => {
    expect(focusAfter(view({ load: "failed", running: false }), view({ load: "loading", running: false }), true)).toBe("heading");
    expect(focusAfter(view({ load: "failed", running: false }), view({ load: "ok", running: false }), true)).toBe("heading");
    expect(focusAfter(view({ running: false, flowsFailed: true }), view({ running: false }), true)).toBe("status");
    // 「다시 분석」 and its open start confirm going (its session gone from a read of the workspace) leave the status sentence.
    expect(focusAfter(view({ running: false, again: true }), view({ running: false, again: false }), true)).toBe("status");
    // A run that is gone meanwhile leaves only the h1.
    expect(focusAfter(view(), view({ load: "not_found", running: false }), true)).toBe("heading");
  });

  it("WCAG 2.4.3: a change that took nothing with the focus moves nothing", () => {
    expect(focusAfter(view(), view({ running: false }), false)).toBeNull();
    expect(focusAfter(view({ cancel: { kind: "sending" } }), view({ cancel: { kind: "answered" } }), false)).toBeNull();
    expect(focusAfter(view({ cancel: { kind: "open" } }), view({ cancel: { kind: "sending" } }), false)).toBeNull();
    expect(focusAfter(view({ load: "loading", running: false }), view(), false)).toBeNull();
  });
});
