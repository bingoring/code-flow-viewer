// R202-R209, R230: the progress screen drawn without a DOM (renderToStaticMarkup). What it reads: progressData.test.ts.
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnalysisRunDetail, FailureCode, FlowListItem } from "../../src/shared/api";
import { EXPLAIN_FAILURE_TEXT, FAILURE_TEXT } from "../../src/shared/labels";
import { hasProbeLink } from "../../src/web/Failure";
import { CANCEL_CLOSED, type CancelState } from "../../src/web/progress/cancel";
import { INITIAL_PROGRESS, type FlowsLoad, type ProgressLoad, type ProgressState } from "../../src/web/progress/data";
import { NO_STOPPED_PHASE_TEXT } from "../../src/web/progress/model";
import { ProgressScreenView, type ProgressScreenViewProps } from "../../src/web/progress/ProgressScreen";
import { StartConfirm, type StartConfirmProps } from "../../src/web/sessions/StartConfirm";
import { NO_CONFIRM } from "../../src/web/sessions/startConfirmState";
import { NO_SESSION_TEXT } from "../../src/web/format";
import { elementsOf } from "../helpers/elements";
import { textOf } from "../helpers/html";
import { item, run, runDetail, session, SHOP, uuid } from "./sessionFixtures";
import { FAILED_AT, triedHtml } from "./readFailure";

const RUN = uuid(7, "a0a0");
const NOW = Date.parse("2026-12-18T05:06:30.000Z");
const TITLE = "주문 API에 쿠폰 할인 추가";
const ACTIONS: ProgressScreenViewProps["on"] = {
  retry: () => {},
  cancel: () => {},
  sendCancel: () => {},
  stopExplaining: () => {},
  toggleAgain: () => {},
  againOpened: () => {},
  againBusy: () => {},
  againClosed: () => {},
  running: () => {},
  focusIn: () => {},
};
const SUMMARY = { flowCount: 3, activityCount: 412, fileEditCount: 9, truncatedFieldCount: 0 };

/** The screen once its run, its session and the status are read (or, `context: false`, without its workspace read). */
function shown(r: AnalysisRunDetail, flows: FlowsLoad = { kind: "none" }, opts: { context?: boolean } = {}): ProgressState {
  const known = opts.context !== false;
  const over = { title: TITLE, startedAt: "2026-12-18T00:40:00.000Z" };
  return {
    load: { kind: "ok", run: r, flows },
    head: known ? { workspace: SHOP, session: session(1, over) } : null,
    items: known ? [item(1, [r], over)] : null,
    contextFailedAt: null,
    status: { activeRun: null, judgeKey: 1 },
  };
}
const draw = (state: ProgressState, over: Partial<ProgressScreenViewProps> = {}) =>
  renderToStaticMarkup(<ProgressScreenView state={state} cancel={CANCEL_CLOSED} again={NO_CONFIRM} explainStop="none" now={NOW} timeZone="Asia/Seoul" on={ACTIONS} {...over} />);
const loadOnly = (load: ProgressLoad): ProgressState => ({ ...INITIAL_PROGRESS, load });

/** The live region of the status sentence and what it holds. */
const statusOf = (html: string): string => {
  const m = /<p class="run-status[^"]*" role="status" tabindex="-1">(.*?)<\/p>/.exec(html);
  if (!m) throw new Error("no status region");
  return textOf(m[1]!);
};
const asideOf = (html: string): string => html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
/** What is seen: the text without the parts moved off the screen. */
const seen = (html: string) => textOf(html.replace(/<span class="visually-hidden">[^<]*<\/span>/g, ""));

const flow = (id: number, title: string, counted: number, confirmed: number): FlowListItem => ({
  id,
  runId: RUN,
  sessionId: uuid(1),
  title,
  sessionTaskIndex: null,
  status: "latest",
  stepCount: counted,
  confirmedSteps: confirmed,
  countedSteps: counted,
});

describe("R173, R202: the head of the progress screen", () => {
  it("R202, R173: 「세션 목록」 above an h1 that takes the focus and names the session, and where and when it started", () => {
    const html = draw(shown(runDetail("analyzing")));
    expect(html).toContain('<a class="crumb" href="#/">세션 목록</a><h1 tabindex="-1">분석: 주문 API에 쿠폰 할인 추가</h1>');
    expect(html).toContain('<p class="lead">shop 작업 폴더에서 12월 18일 09:40에 시작한 세션</p>');
  });

  it("R202: without its session (its workspace could not be read), the h1 is 「분석」 and there is no lead", () => {
    const html = draw(shown(runDetail("analyzing"), { kind: "none" }, { context: false }));
    expect(html).toContain('<h1 tabindex="-1">분석</h1>');
    expect(html).not.toContain('class="lead"');
  });

  it("R173, R228: the h1 and the status region are there in every state, the region drawn before it says anything", () => {
    const states: [ProgressState, string][] = [
      [INITIAL_PROGRESS, "분석 정보를 불러오는 중입니다."],
      [loadOnly({ kind: "not_found" }), ""],
      [loadOnly({ kind: "failed", at: FAILED_AT }), ""],
      [loadOnly({ kind: "no_session" }), NO_SESSION_TEXT],
      [shown(runDetail("analyzing")), "코드를 분석하고 있습니다."],
    ];
    for (const [state, text] of states) {
      const html = draw(state);
      expect([state.load.kind, html.includes('<h1 tabindex="-1">')]).toEqual([state.load.kind, true]);
      expect([state.load.kind, statusOf(html)]).toEqual([state.load.kind, text]);
    }
  });

  it("R202: a run that is not there says so, with 「세션 목록으로」; any other failure can be read again", () => {
    const missing = draw(loadOnly({ kind: "not_found" }));
    expect(missing).toContain('<p role="alert">이 분석을 찾을 수 없습니다.</p>');
    expect(missing).toContain('<a href="#/">세션 목록으로</a>');
    expect(missing).not.toContain("<aside");
    const failed = draw(loadOnly({ kind: "failed", at: FAILED_AT }));
    expect(failed).toContain(`<p role="alert" class="problem">분석 정보를 불러오지 못했습니다.${triedHtml("Asia/Seoul")}</p>`);
    expect(failed).toMatch(/<button type="button">분석 정보 다시 읽기<\/button>/);
  });
});

describe("R203, R230: the status sentence and the time gone by", () => {
  it("R203: the sentence of the status, with its mark, in the live region", () => {
    const html = draw(shown(runDetail("analyzing")));
    expect(html).toMatch(/<p class="run-status" role="status" tabindex="-1"><span class="mark mark-run" aria-hidden="true"><\/span>코드를 분석하고 있습니다.<\/p>/);
    expect(statusOf(draw(shown(runDetail("completed", { verified: true, flowCount: 3 }))))).toBe("분석을 마쳤습니다. 흐름 3개를 찾았습니다.");
    const failed = draw(shown(runDetail("failed", { failureCode: "auth_failed" })));
    expect(failed).toContain('<p class="run-status is-problem" role="status" tabindex="-1"><span class="mark mark-fail" aria-hidden="true">');
    expect(statusOf(failed)).toBe("분석하지 못했습니다.");
  });

  it("R230: the time gone by is outside the live region, in the facts", () => {
    const html = draw(shown(runDetail("analyzing")));
    expect(statusOf(html)).not.toContain("분째");
    expect(asideOf(html)).toContain("<dt>지난 시간</dt><dd>4분째</dd>");
  });

  it("R203: only the calls changing leaves the live region as it was", () => {
    const before = draw(shown(runDetail("analyzing", { totalCalls: 7, completedCalls: 3 })));
    const after = draw(shown(runDetail("analyzing", { totalCalls: 7, completedCalls: 4 })));
    expect(statusOf(after)).toBe(statusOf(before));
    expect(after).not.toBe(before);
  });
});

describe("R205, R206: the step list", () => {
  it("R205: an ol of the four steps: done ones say so off the screen, the current one is the current step, the rest wait", () => {
    const html = draw(shown(runDetail("analyzing", { totalCalls: 7, completedCalls: 3, toolCalls: 42 })));
    expect(html).toContain('<ol class="steps">');
    expect(html).toContain('<li class="done"><span class="mark mark-done" aria-hidden="true">');
    expect(html).toContain('<span class="step-name">세션 읽기<span class="visually-hidden"> (끝남)</span></span>');
    expect(html).toContain('<li class="current" aria-current="step"><span class="mark mark-run" aria-hidden="true"></span><span class="step-name">코드 분석<span class="visually-hidden"> (진행 중)</span></span>');
    expect(html).toContain('<li class="waiting"><span class="mark" aria-hidden="true"></span><span class="step-name">단계 확인<span class="visually-hidden"> (기다림)</span></span></li>');
  });

  it("R206: the current 「코드 분석」 says its calls and draws a named progress bar", () => {
    const html = draw(shown(runDetail("analyzing", { totalCalls: 7, completedCalls: 3, toolCalls: 42 })));
    expect(html).toContain('<p class="step-detail">모델 호출 7번 중 3번, 도구 호출 42번</p><progress max="7" value="3" aria-label="코드 분석 진행">3/7</progress>');
  });

  it("R205: the stopped step has the failure mark and a visible 「(멈춤)」, or 「(취소됨)」 for a cancel", () => {
    const failed = draw(shown(runDetail("failed", { failureCode: "auth_failed", stoppedPhase: "analyzing", totalCalls: 7, completedCalls: 1 })));
    expect(failed).toContain('<li class="failed"><span class="mark mark-fail" aria-hidden="true">');
    expect(failed).toContain('<span class="step-name">코드 분석 (멈춤)</span><p class="step-detail">모델 호출 7번 중 1번에서 멈춤</p>');
    const cancelled = draw(shown(runDetail("cancelled", { failureCode: "cancelled", stoppedPhase: "preparing_code" })));
    expect(cancelled).toContain('<span class="step-name">코드 준비 (취소됨)</span>');
  });

  it("R205: a run from before the phase was recorded has a note instead of the list", () => {
    const html = draw(shown(runDetail("failed", { failureCode: "server_restart" })));
    expect(html).not.toContain('<ol class="steps">');
    expect(html).toContain('<p class="steps-note">멈춘 단계를 기록하기 전의 분석입니다.</p>');
  });

  it("R206: the temporary worktree is named by its target branch once the code is prepared", () => {
    const html = draw(
      shown(
        runDetail("analyzing", {
          codeBasis: "temp_worktree",
          codeState: {
            basis: "temp_worktree",
            repos: [{ repoKey: "github.com/example/shop-api", displayName: "api", copyPath: "/c", baseCopyPath: "/b", usedTempWorktree: true, commit: "0123456789", branch: null, targetBranch: "feature/coupon", dirty: false }],
            missingEditFiles: [],
            skippedEditFiles: [],
          },
        }),
      ),
    );
    expect(html).toContain('<span class="step-name">코드 준비<span class="visually-hidden"> (끝남)</span></span><p class="step-detail">임시 worktree(feature/coupon)</p>');
  });
});

describe("R204: the failure", () => {
  const CODES = Object.keys(FAILURE_TEXT) as FailureCode[];
  const PROBE = new Set(["auth_failed", "start_check_failed", "schema_mismatch", "process_exit"]);

  it("R204: each of the ten codes: its short sentence in bold and what to do, in the problem band", () => {
    expect(CODES).toHaveLength(10);
    for (const code of CODES) {
      const html = draw(shown(runDetail("failed", { failureCode: code, stoppedPhase: "analyzing" })));
      const { short, next } = FAILURE_TEXT[code];
      expect([code, html.includes(`<div class="reason"><strong>${short}</strong>${next ?? ""}</div>`)]).toEqual([code, true]);
    }
  });

  it("R204: four codes add 「설정에서 분석기 점검」 beside 「다시 분석」; the others do not", () => {
    for (const code of CODES) {
      const aside = asideOf(draw(shown(runDetail("failed", { failureCode: code, stoppedPhase: "analyzing" }))));
      expect([code, aside.includes('<a href="#/settings">설정에서 분석기 점검</a>')]).toEqual([code, PROBE.has(code)]);
      expect([code, hasProbeLink(code)]).toEqual([code, PROBE.has(code)]);
      expect([code, aside.includes('<button type="button" aria-expanded="false">다시 분석</button>')]).toEqual([code, true]);
    }
  });

  it("R204: what the analyzer left is in a disclosure, as text", () => {
    const html = draw(shown(runDetail("failed", { failureCode: "auth_failed", stoppedPhase: "analyzing", failureDetail: "Invalid API key\n<b>Please run /login</b>" })));
    expect(html).toContain('<details class="detail"><summary>분석기가 남긴 내용<svg');
    expect(html).toContain("<pre>Invalid API key\n&lt;b&gt;Please run /login&lt;/b&gt;</pre></details>");
    // The disclosure comes after the steps (the approved design), and there is none without a detail.
    expect(html.indexOf("<details")).toBeGreaterThan(html.indexOf('<ol class="steps">'));
    expect(draw(shown(runDetail("failed", { failureCode: "auth_failed", stoppedPhase: "analyzing" })))).not.toContain("<details");
  });

  it("R204, R317: a cancelled run has no failure band, and offers 「다시 분석」", () => {
    const html = draw(shown(runDetail("cancelled", { failureCode: "cancelled", stoppedPhase: "analyzing" })));
    expect(html).not.toContain('class="reason"');
    expect(asideOf(html)).toContain('<button type="button" aria-expanded="false">다시 분석</button>');
    expect(html).not.toContain("이어서 분석");
    expect(statusOf(html)).toBe("분석을 취소했습니다.");
  });
});

describe("R207: the copy warning", () => {
  it("R207: one warning of the server is said as it came, with the warning icon", () => {
    const html = draw(shown(runDetail("analyzing", { codeBasis: "temp_worktree", warnings: ["세션 브랜치의 임시 worktree에서 분석합니다."] })));
    expect(html).toMatch(/<p class="warn-band"><svg class="icon icon-warning"[^>]*>.*?<\/svg>세션 브랜치의 임시 worktree에서 분석합니다.<\/p>/);
  });

  it("R207: the current code leads in bold, then the server's warnings as a list", () => {
    const html = draw(shown(runDetail("analyzing", { codeBasis: "current_fallback", warnings: ["첫 경고", "둘째 경고"] })));
    expect(html).toMatch(/<div class="warn-band"><svg class="icon icon-warning"[^>]*>.*?<\/svg><div><p><strong>세션의 수정이 이 코드에 없습니다.<\/strong> 지금 코드로 분석합니다.<\/p><ul><li>첫 경고<\/li><li>둘째 경고<\/li><\/ul><\/div><\/div>/);
    expect(draw(shown(runDetail("completed", { codeBasis: "current_fallback", verified: true, flowCount: 0 })))).toContain("<strong>세션의 수정이 이 코드에 없습니다.</strong> 지금 코드로 분석했습니다.");
  });

  it("R207: a copy of the session and no warning: no band", () => {
    expect(draw(shown(runDetail("analyzing", { codeBasis: "session_copy" })))).not.toContain("warn-band");
  });
});

describe("R208: the facts", () => {
  it("R208: an aside named 「분석 정보」 with the model in the monospaced face, the start, the time and Claude Code", () => {
    const aside = asideOf(draw(shown(runDetail("analyzing", { model: "opus" }))));
    expect(aside).toContain('<aside class="run-aside" aria-label="분석 정보"><dl class="facts">');
    expect(aside).toContain('<div><dt>모델</dt><dd class="mono">opus</dd></div><div><dt>시작</dt><dd>12월 18일 14:02</dd></div><div><dt>지난 시간</dt><dd>4분째</dd></div><div><dt>Claude Code</dt><dd>2.4.1</dd></div></dl>');
  });

  it("R208: a run stopped by a restart has no time it took", () => {
    const aside = asideOf(draw(shown(runDetail("failed", { failureCode: "server_restart", durationMs: null }))));
    expect(aside).not.toContain("걸린 시간");
    expect(aside).not.toContain("지난 시간");
  });
});

describe("R209: what can be done", () => {
  it("R209: running, a secondary 「분석 취소」 that opens the confirm", () => {
    const aside = asideOf(draw(shown(runDetail("analyzing"))));
    expect(aside).toContain('<div class="actions"><button class="secondary" type="button" aria-expanded="false">분석 취소</button></div>');
    expect(aside).not.toContain('class="confirm"');
  });

  it("R209, R228: the open confirm: its h4 title takes the focus, what a cancel loses, a danger 「분석 취소」 and 「계속 분석」", () => {
    const aside = asideOf(draw(shown(runDetail("analyzing")), { cancel: { kind: "open" } }));
    expect(aside).toContain('<button class="secondary" type="button" aria-expanded="true">분석 취소</button>');
    expect(aside).toMatch(/<section class="confirm" aria-labelledby="([^"]+)"><h4 id="\1" tabindex="-1">분석을 취소할까요\?<\/h4>/);
    expect(aside).toContain("<p>아직 마친 호출이 없어 이 분석에서 남는 결과는 없습니다.</p>");
    expect(aside).toContain('<div class="actions"><button class="danger" type="button">분석 취소</button><button class="secondary" type="button">계속 분석</button></div></section>');
  });

  it("R317: a cancel after a call is done says that its result is kept", () => {
    const aside = asideOf(draw(shown(runDetail("analyzing", { totalCalls: 7, completedCalls: 1 })), { cancel: { kind: "open" } }));
    expect(aside).toContain("<p>마친 호출의 결과는 남습니다. 나중에 이어서 분석할 수 있습니다.</p>");
    expect(aside).not.toContain("남는 결과는 없습니다");
  });

  it("R209, R228: sending, both buttons keep their place and the focus, unpressable; a failure asks to press again", () => {
    const sending = asideOf(draw(shown(runDetail("analyzing")), { cancel: { kind: "sending" } }));
    expect(sending).toContain('<button class="secondary" type="button" aria-expanded="true" aria-disabled="true">분석 취소</button>');
    expect(sending).toContain('<button class="danger" type="button" aria-disabled="true">분석 취소</button><button class="secondary" type="button" aria-disabled="true">계속 분석</button>');
    const failed = asideOf(draw(shown(runDetail("analyzing")), { cancel: { kind: "failed" } }));
    expect(failed).toContain('<p role="alert">분석을 취소하지 못했습니다. 다시 누르세요.</p>');
    expect(failed).toContain('<button class="danger" type="button">분석 취소</button>');
  });

  it("R209: answered, 「분석 취소」 does not come back while the run is read again; an ended run has no cancel at all", () => {
    expect(asideOf(draw(shown(runDetail("analyzing")), { cancel: { kind: "answered" } }))).not.toContain("분석 취소");
    const ended: CancelState = { kind: "open" };
    expect(asideOf(draw(shown(runDetail("cancelled", { stoppedPhase: "analyzing" })), { cancel: ended }))).not.toContain("분석 취소");
  });

  it("R209, R196: failed, 「다시 분석」 opens the start confirm in this screen, named after the session", () => {
    const aside = asideOf(draw(shown(runDetail("failed", { failureCode: "usage_limit", stoppedPhase: "analyzing" })), { again: { key: "again", sending: false, unseen: false, takeFocus: false, held: null } }));
    expect(aside).toContain('<button type="button" aria-expanded="true">다시 분석</button>');
    expect(aside).toContain(">「주문 API에 쿠폰 할인 추가」 분석을 시작할까요?</h4>");
    expect(aside).toContain("예상을 계산하는 중입니다.");
  });

  it("R196: a run in progress elsewhere opens it blocked, naming that session when the screen knows it", () => {
    const failed = runDetail("failed", { failureCode: "usage_limit", stoppedPhase: "analyzing" });
    const other = run(8, 2, "analyzing");
    const state: ProgressState = {
      ...shown(failed),
      items: [item(1, [failed], { title: TITLE }), item(2, [other], { title: "다른 세션" })],
      status: { activeRun: { runId: other.id, workspaceId: 1, sessionId: uuid(2), kind: "analysis" as const }, judgeKey: 2 },
    };
    const aside = asideOf(draw(state, { again: { key: "again", sending: false, unseen: false, takeFocus: false, held: null } }));
    expect(aside).toContain("지금은 분석을 시작할 수 없습니다.");
    expect(aside).toContain("다른 세션을 분석하고 있습니다: 「다른 세션」.");
  });

  it("R209: without its session, the screen offers no start (the confirm needs its title), and no empty row of actions", () => {
    const html = draw(shown(runDetail("failed", { failureCode: "usage_limit", stoppedPhase: "analyzing" }), { kind: "none" }, { context: false }));
    expect(html).not.toContain("다시 분석</button>");
    expect(html).not.toContain('<div class="actions"></div>');
  });

  it("R209: completed, the flows with their verified steps, and 「세션 목록으로」; nothing moves to another screen by itself", () => {
    const flows: FlowsLoad = { kind: "ok", flows: [flow(21, "쿠폰 코드 검증과 할인 계산", 7, 6), flow(22, "주문 저장 때 할인 금액 기록", 5, 5)] };
    const html = draw(shown(runDetail("completed", { verified: true, flowCount: 2, summary: SUMMARY }), flows));
    expect(html).toContain(
      '<ul class="result-flows"><li><a href="#/flows/21">쿠폰 코드 검증과 할인 계산</a><span class="confirmed">단계 7개 중 6개 확인됨</span></li><li><a href="#/flows/22">주문 저장 때 할인 금액 기록</a><span class="confirmed">단계 5개 중 5개 확인됨</span></li></ul>',
    );
    expect(asideOf(html)).toContain('<div class="actions"><a href="#/">세션 목록으로</a></div>');
    expect(asideOf(html)).toContain("<dt>분석한 작업</dt><dd>412개</dd>");
    // The flows in place of the steps, as the approved design draws a completed run (the model keeps their R206 values).
    expect(html).not.toContain('<ol class="steps">');
    expect(html).not.toContain("steps-note");
  });

  describe("R486: the explanations of a completed run", () => {
    const flows: FlowsLoad = { kind: "ok", flows: [flow(21, "쿠폰 코드 검증과 할인 계산", 7, 6)] };
    const completed = (explain: AnalysisRunDetail["explain"]) => shown(runDetail("completed", { verified: true, flowCount: 1, summary: SUMMARY, explain }), flows);
    const part = (html: string) => /<div class="run-explained">.*?<\/div>/.exec(html)![0];
    const RUNNING = { status: "running", done: 4, total: 12, failureCode: null, failureDetail: null } as const;

    it("R486: while they are written: how far they are, above the flows, which can be opened now, and 「설명 멈추기」", () => {
      const html = draw(completed(RUNNING));
      expect(part(html)).toBe(
        '<div class="run-explained"><p role="status">코드 설명을 쓰는 중입니다. 단계 12개 가운데 4개를 마쳤습니다. 흐름은 지금 열어 볼 수 있습니다.</p><button class="secondary" type="button">설명 멈추기</button></div>',
      );
      expect(html.indexOf("run-explained")).toBeLessThan(html.indexOf("result-flows"));
    });

    it("R486: asked, it cannot be pressed again but stays; a failure to stop says so", () => {
      expect(part(draw(completed(RUNNING), { explainStop: "asked" }))).toContain('<button class="secondary" type="button" aria-disabled="true">설명 멈추기</button>');
      const failed = part(draw(completed(RUNNING), { explainStop: "failed" }));
      expect(failed).toContain('<p role="alert">코드 설명을 멈추지 못했습니다. 다시 누르세요.</p>');
      expect(failed).not.toContain("aria-disabled");
    });

    it("R486: ended before all were there: why, and where the rest can be made", () => {
      const text = (explain: AnalysisRunDetail["explain"]) => textOf(part(draw(completed(explain), { explainStop: "failed" })));
      const rest = "흐름을 열어 나머지를 만들 수 있습니다.";
      expect(text({ ...RUNNING, status: "failed", failureCode: "usage_limit" })).toBe(`코드 설명을 마치지 못했습니다: ${EXPLAIN_FAILURE_TEXT.usage_limit}. ${rest}`);
      const detail = "claude: <usage> resets at 5";
      const failed = part(draw(completed({ ...RUNNING, status: "failed", failureCode: "usage_limit", failureDetail: detail })));
      expect(failed).toContain("분석기가 남긴 내용");
      expect(failed).toContain("<pre>claude: &lt;usage&gt; resets at 5</pre>");
      expect(text({ ...RUNNING, status: "stopped" })).toBe(`코드 설명을 도중에 멈췄습니다. ${rest}`);
      expect(text({ ...RUNNING, status: "stopped", failureCode: "server_restart" })).toBe(`서버가 다시 시작되어 코드 설명을 멈췄습니다. ${rest}`);
    });

    it("R486: with nothing to say its place is empty, so that what comes there is read", () => {
      const EMPTY = '<div class="run-explained"><p role="status"></p></div>';
      expect(part(draw(completed(null)))).toBe(EMPTY);
      expect(part(draw(completed({ ...RUNNING, status: "done", done: 12 })))).toBe(EMPTY);
      // The rest was made from the flow after the job had failed.
      expect(part(draw(completed({ ...RUNNING, status: "failed", done: 12, failureCode: "usage_limit", failureDetail: "x" })))).toBe(EMPTY);
      expect(part(draw(shown(runDetail("analyzing", { explain: RUNNING }))))).toBe(EMPTY);
    });
  });

  it("R205, R209, R192: a completed run with no flows to show draws no steps, says why as its row in the list does, and offers 「다시 분석」", () => {
    const cases: [AnalysisRunDetail, string][] = [
      [runDetail("completed", { verified: true, flowCount: 0 }), "코드를 바꾸지 않은 세션이면 흐름이 없을 수 있습니다."],
      [runDetail("completed", { verified: false }), "다시 분석하면 흐름을 만들고 단계마다 확인합니다."],
    ];
    for (const [r, note] of cases) {
      const html = draw(shown(r, { kind: "ok", flows: [] }));
      expect(html).not.toContain('<ol class="steps">');
      expect(html).not.toContain(NO_STOPPED_PHASE_TEXT);
      expect(html).toContain(`<p class="steps-note">${note}</p>`);
      expect(asideOf(html)).toContain('<div class="actions"><button type="button" aria-expanded="false">다시 분석</button><a href="#/">세션 목록으로</a></div>');
      // The same start confirm as after a failure (R195-R198).
      const open = asideOf(draw(shown(r, { kind: "ok", flows: [] }), { again: { key: "again", sending: false, unseen: false, takeFocus: false, held: null } }));
      expect(open).toContain(">「주문 API에 쿠폰 할인 추가」 분석을 시작할까요?</h4>");
    }
  });

  it("R209: a completed run with flows has no note and no 「다시 분석」 (the list offers it)", () => {
    const html = draw(shown(runDetail("completed", { verified: true, flowCount: 1 }), { kind: "ok", flows: [flow(21, "쿠폰 코드 검증과 할인 계산", 7, 6)] }));
    expect(html).not.toContain("steps-note");
    expect(html).not.toContain("다시 분석</button>");
  });

  it("R202, R209: flows that could not be read can be read again; no flows, no list", () => {
    const failed = draw(shown(runDetail("completed", { verified: true, flowCount: 2 }), { kind: "failed", at: FAILED_AT }));
    expect(failed).toContain(`<div class="run-problem"><p role="alert" class="problem">분석 정보를 불러오지 못했습니다.${triedHtml("Asia/Seoul")}</p><button class="secondary" type="button">분석 정보 다시 읽기</button></div>`);
    const none = draw(shown(runDetail("completed", { verified: true, flowCount: 0 }), { kind: "ok", flows: [] }));
    expect(none).not.toContain("result-flows");
  });
});

describe("R317, R325: 「이어서 분석」 on the progress screen", () => {
  const kept = { resume: { doneCalls: 3, remainingCalls: 4 } };
  const failed = runDetail("failed", { failureCode: "usage_limit", stoppedPhase: "analyzing", ...kept });
  const slot = (key: string, sending = false) => ({ key, sending, unseen: false, takeFocus: false, held: null });

  it("R317: a stopped run that kept results offers it first, and 「다시 분석」 beside; the reason points at it", () => {
    for (const r of [failed, runDetail("cancelled", { failureCode: "cancelled", stoppedPhase: "analyzing", ...kept })]) {
      expect(asideOf(draw(shown(r)))).toContain('<div class="actions"><button type="button" aria-expanded="false">이어서 분석</button><button class="secondary" type="button" aria-expanded="false">다시 분석</button></div>');
    }
    expect(draw(shown(failed))).toContain("</strong>한도가 풀린 뒤 「이어서 분석」을 누르면 마친 데서 계속합니다.</div>");
  });

  it("R317: it resumes the session's run that kept results, also from the screen of a later one that kept none", () => {
    const earlier = run(3, 1, "failed", kept);
    const later = runDetail("failed", { failureCode: "usage_limit", stoppedPhase: "analyzing" });
    const state: ProgressState = { ...shown(later), items: [item(1, [later, earlier], { title: TITLE })] };
    const aside = asideOf(draw(state, { again: slot(`again#${earlier.id}`) }));
    expect(aside).toContain('<button type="button" aria-expanded="true">이어서 분석</button><button class="secondary" type="button" aria-expanded="false">다시 분석</button>');
    expect(aside).toContain(`>「${TITLE}」 분석을 이어서 할까요?</h4>`);
  });

  it("R317: a run that ended before a newer one that runs or completed offers none", () => {
    for (const status of ["analyzing", "completed"] as const) {
      const state: ProgressState = { ...shown(failed), items: [item(1, [run(9, 1, status, { verified: true, flowCount: 1 }), failed], { title: TITLE })] };
      expect(asideOf(draw(state))).not.toContain("이어서 분석");
    }
  });

  it("R317: without its session (its file is gone) it can still be resumed, and nothing can start over", () => {
    const aside = asideOf(draw(shown(failed, { kind: "none" }, { context: false }), { again: slot(`again#${failed.id}`) }));
    expect(aside).toContain('<button type="button" aria-expanded="true">이어서 분석</button>');
    expect(aside).not.toContain("다시 분석</button>");
    expect(aside).toContain(">분석을 이어서 할까요?</h4>");
  });

  it("R325: while a confirm sends, both buttons say they cannot be pressed", () => {
    const aside = asideOf(draw(shown(failed), { again: slot("again", true) }));
    expect(aside).toContain('<button type="button" aria-expanded="false" aria-disabled="true">이어서 분석</button><button class="secondary" type="button" aria-expanded="true" aria-disabled="true">다시 분석</button>');
  });

  it("R195, R318, R319: what the open confirm says goes to its own place in the slot, and 「처음부터 분석」 opens the other one", () => {
    const said: unknown[] = [];
    const on: ProgressScreenViewProps["on"] = {
      ...ACTIONS,
      toggleAgain: (...a) => said.push(["toggle", ...a]),
      againOpened: (...a) => said.push(["opened", ...a]),
      againBusy: (...a) => said.push(["busy", ...a]),
      againClosed: (...a) => said.push(["closed", ...a]),
    };
    const confirmIn = (state: ProgressState, key: string) =>
      elementsOf<StartConfirmProps>(<ProgressScreenView state={state} cancel={CANCEL_CLOSED} again={slot(key)} explainStop="none" now={NOW} on={on} />, StartConfirm)[0]!.props;
    const how = { returnFocus: true, reloadList: false };
    const say = (p: StartConfirmProps) => {
      said.length = 0;
      p.onOpened();
      p.onBusy(true, false);
      p.onClose(how);
      p.onRestart?.();
      return [p.resume, ...said];
    };
    const resume = { key: `again#${failed.id}`, resume: failed.id };
    expect(say(confirmIn(shown(failed), resume.key))).toEqual([failed.id, ["opened", resume], ["busy", resume, true, false], ["closed", resume, how], ["toggle", null, true]]);
    const start = { key: "again", resume: null };
    expect(say(confirmIn(shown(failed), "again")).slice(0, 4)).toEqual([null, ["opened", start], ["busy", start, true, false], ["closed", start, how]]);
    // Without the session nothing can start over.
    expect(confirmIn(shown(failed, { kind: "none" }, { context: false }), resume.key).onRestart).toBeNull();
  });

  it("R317: a run that took calls over says how many", () => {
    expect(asideOf(draw(shown(runDetail("completed", { verified: true, flowCount: 1, resumedCalls: 3, resumedFrom: RUN }))))).toContain("<dt>이어받은 호출</dt><dd>3번</dd>");
    expect(asideOf(draw(shown(runDetail("completed", { verified: true, flowCount: 1 }))))).not.toContain("이어받은 호출");
  });
});

describe("R202, R209: the run's workspace could not be read", () => {
  const failedRun = runDetail("failed", { failureCode: "usage_limit", stoppedPhase: "analyzing" });
  const REREAD = `<div class="run-problem"><p role="alert" class="problem">분석 정보를 불러오지 못했습니다.${triedHtml("Asia/Seoul")}</p><button class="secondary" type="button">분석 정보 다시 읽기</button></div>`;

  it("R202, R209: nothing of it known, a failed run offers to read it again where 「다시 분석」 would come", () => {
    const html = draw({ ...shown(failedRun, { kind: "none" }, { context: false }), contextFailedAt: FAILED_AT });
    expect(html).toContain('<h1 tabindex="-1">분석</h1>');
    expect(html).not.toContain("다시 분석</button>");
    expect(html).toContain(REREAD);
    // After the bands, before the steps.
    expect(html.indexOf(REREAD)).toBeGreaterThan(html.indexOf('class="reason"'));
    expect(html.indexOf(REREAD)).toBeLessThan(html.indexOf('<ol class="steps">'));
  });

  it("R202, R209: the session known but not its runs (the analyses failed): the title, the lead and 「다시 분석」 stay, with the way to read again", () => {
    const html = draw({ ...shown(failedRun), items: null, contextFailedAt: FAILED_AT });
    expect(html).toContain('<h1 tabindex="-1">분석: 주문 API에 쿠폰 할인 추가</h1>');
    expect(html).toContain('<p class="lead">');
    expect(asideOf(html)).toContain('<button type="button" aria-expanded="false">다시 분석</button>');
    expect(html).toContain(REREAD);
  });

  it("R196: its runs unknown, the start confirm judges its block by the status alone", () => {
    const activeRun = { runId: uuid(8, "a0a0"), workspaceId: 1, sessionId: uuid(2), kind: "analysis" as const };
    const state: ProgressState = { ...shown(failedRun), items: null, contextFailedAt: FAILED_AT, status: { activeRun, judgeKey: 2 } };
    const aside = asideOf(draw(state, { again: { key: "again", sending: false, unseen: false, takeFocus: false, held: null } }));
    expect(aside).toContain("지금은 분석을 시작할 수 없습니다.");
  });

  it("R202: with flows that failed too, one way to read again, not two", () => {
    const done = runDetail("completed", { verified: true, flowCount: 2 });
    const html = draw({ ...shown(done, { kind: "failed", at: FAILED_AT }), contextFailedAt: FAILED_AT });
    expect(html.split("분석 정보 다시 읽기").length - 1).toBe(1);
  });

  it("R202: read again and known, the way to read again goes", () => {
    expect(draw(shown(failedRun))).not.toContain("분석 정보 다시 읽기");
  });
});

describe("F7: no 「·」 on the progress screen", () => {
  it("F7, R202, R206: the head, the steps, the band, the facts and the confirms say nothing with 「·」", () => {
    const flows: FlowsLoad = { kind: "ok", flows: [flow(21, "흐름", 7, 6)] };
    const pages = [
      draw(INITIAL_PROGRESS),
      draw(loadOnly({ kind: "not_found" })),
      draw(loadOnly({ kind: "failed", at: FAILED_AT })),
      draw(shown(runDetail("analyzing", { codeBasis: "current_fallback", warnings: ["w"], totalCalls: 7, completedCalls: 3 })), { cancel: { kind: "failed" } }),
      draw(shown(runDetail("failed", { failureCode: "auth_failed", stoppedPhase: "analyzing", failureDetail: "detail" })), { again: { key: "again", sending: false, unseen: false, takeFocus: false, held: null } }),
      draw(shown(runDetail("completed", { verified: true, flowCount: 1, summary: SUMMARY }), flows)),
      draw(shown(runDetail("cancelled", { stoppedPhase: "queued" }))),
    ];
    for (const html of pages) {
      expect(html).not.toContain("·");
      expect(seen(html)).not.toContain("·");
    }
  });
});
