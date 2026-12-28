import { describe, it, expect } from "vitest";
import type { CauseLine, CodeStatusFile, FlowGraph, FlowGraphLink, SessionViewResponse } from "../../src/shared/api";
import type { ReasonCode } from "../../src/shared/verdicts";
import type { DetailPanelProps } from "../../src/web/flow/DetailPanel";
import { stepCode } from "../../src/web/flow/StepPanel";
import { activity, cause, child, entry, flowGraph, group, link, shopGraph, step, type StepOptions } from "../helpers/flowGraph";
import { textOf } from "../helpers/html";
import { change, detail, editLine, fileEdit, hunk, sessionView } from "../helpers/sessionView";
import { buttons, codeNames, drawContent, headings, section } from "./drawPanel";
import { FAILED_AT, triedText } from "./readFailure";

type Cause = NonNullable<FlowGraph["debug"]>["causes"][number];
const draw = (flow: FlowGraph, stepId: number, o: Partial<DetailPanelProps> = {}) => drawContent(flow, { kind: "step", stepId }, o);
const came = (o: Partial<SessionViewResponse> = {}): DetailPanelProps["sessionView"] => ({ kind: "ok", value: sessionView(o) });
const SENTENCE = "세션 기록을 불러오지 못했습니다.";
/** R323: a read that failed says when it was tried. */
const FAILED_THEN = `${SENTENCE} ${triedText()}`;
const FAILED = FAILED_THEN;
const RETRY = "다시 시도";
const NOT_CHECKED = "코드가 바뀌었는지 확인하지 못함";

/** One step, an error with everything a step can have, at src/a.ts:10-20 in api. Activities 12, 15 and 19 have the numbers 1 to 3. */
function errorFlow(causes: Cause[] = [], o: Partial<FlowGraph> = {}): FlowGraph {
  const flow = flowGraph({
    steps: [
      step(1, "web", { kind: "send", name: "POST /pay" }),
      step(2, "api", { name: "parse", path: "src/a.ts", lines: [10, 20], error: true, seen: true, inputs: ["body.status"], outputs: ["approved", "declined"] }),
      step(3, "api", { name: "other", path: "src/b.ts" }),
    ],
    links: [link(1, 2), link(2, 3)],
    entries: [entry(1, "main")],
    activities: [activity(12), activity(15, 2, "match", { summary: "읽기 작업" }), activity(19, 2, "guess", { summary: "검색 작업", kind: "search" })],
    causes,
  });
  return { ...flow, ...o };
}
const named = (c: Cause, name: string, activitySeqs: number[] = []): Cause => ({ ...c, name, activitySeqs });

describe("R157: step panel", () => {
  it("R235, R254: the name, the repo and the kind, the verdict and who put it there, and then the sections from the most important one", () => {
    const html = draw(errorFlow([named(cause(2, editLine(0, 12)), "비교 오류", [15])]), 2);
    expect(textOf(html)).toMatch(/^parse repo-api의 함수 , 확인됨 , 세션이 본 단계 에러 /);
    expect(headings(html, 2)).toEqual(["parse"]);
    expect(headings(html)).toEqual(["에러", "원인과 수정", "코드", "다음 단계", "앞 단계", "입력", "출력", "세션이 본 순서"]);
  });

  it("R157: a section without content is not drawn", () => {
    const bare = flowGraph({ steps: [step(1)], entries: [entry(1, "main")] });
    expect(headings(draw(bare, 1))).toEqual(["코드"]);
    expect(headings(draw(bare, 1, { sessionView: came() }))).toEqual(["코드"]);
  });

  it("R157: the panel is named by its title, which can take the focus, and has a button that closes it", () => {
    const html = draw(errorFlow(), 2);
    expect(html).toMatch(/^<aside[^>]*aria-labelledby="panel-title"/);
    expect(html).toMatch(/<h2[^>]*id="panel-title"[^>]*tabindex="-1"[^>]*><span class="code-name">parse<\/span><\/h2>/i);
    expect(html).toMatch(/<button[^>]*aria-label="세부 닫기"/);
  });

  it("R157, R235: the error has its type, message, count, source and request path, parted for a screen reader too", () => {
    const flow = errorFlow();
    flow.debug!.symptom.requestPath = "/orders/42/pay";
    expect(textOf(section(draw(flow, 2), "에러"))).toBe("에러 ParseError gateway status was not recognized 12회 , errtrack , /orders/42/pay");
    delete flow.debug!.symptom.count;
    delete flow.debug!.symptom.requestPath;
    expect(textOf(section(draw(flow, 2), "에러"))).toBe("에러 ParseError gateway status was not recognized errtrack");
    expect(headings(draw(flow, 1))).not.toContain("에러");
  });

  it("R157: a cause on another step is a button to that step in the error section, and its text stands on that step", () => {
    const flow = errorFlow([named(cause(1, editLine(0, 12)), "값이 비어 있음"), named(cause(2, editLine(0, 12)), "비교 오류")]);
    const html = draw(flow, 2);
    expect(buttons(section(html, "에러"))).toEqual(["원인: 값이 비어 있음 → POST /pay"]);
    expect(section(html, "원인과 수정")).not.toContain("값이 비어 있음");
    expect(section(draw(flow, 1), "원인과 수정")).toContain("값이 비어 있음");
    expect(buttons(section(draw(errorFlow([cause(2, editLine(0, 12))]), 2), "에러"))).toEqual([]);
  });

  it("R157: a cause on another step that is not confirmed says so in its button", () => {
    const flow = errorFlow([named(cause(1, editLine(0, 12)), "첫째"), named(cause(3, { kind: "state", repoKey: "api", path: "src/b.ts", line: 900 }, "line_out_of_range"), "둘째")]);
    expect(buttons(section(draw(flow, 2), "에러"))).toEqual(["원인: 첫째 → POST /pay", "원인: 둘째 → other 확인 안 됨"]);
    expect(codeNames(section(draw(flow, 2), "에러"))).toEqual(["POST /pay", "other"]);
  });

  it("R157: a cause has its name and the numbers, not the sequence numbers, of the activities that found it", () => {
    const of = (seqs: number[]) => textOf(section(draw(errorFlow([named(cause(2, editLine(0, 12)), "비교 오류", seqs)]), 2), "원인과 수정"));
    expect(of([15])).toContain("비교 오류 작업 2번에서 찾음");
    expect(of([19, 12])).toContain("비교 오류 작업 1번, 3번에서 찾음");
    expect(of([])).not.toContain("찾음");
    // An activity of another flow has no number here.
    expect(of([15, 99])).toContain("비교 오류 작업 2번, 이 흐름과 이어지지 않은 작업 1개에서 찾음");
    expect(of([98, 99])).toContain("비교 오류 이 흐름과 이어지지 않은 작업 2개에서 찾음");
  });

  it("R157, R280: input and output values are chips, with a sentence at the end of the panel that nobody checked them", () => {
    const CHECK = "입력과 출력은 분석기가 적은 값이며 코드와 대조하지 않았습니다.";
    const html = draw(errorFlow(), 2);
    expect(textOf(section(html, "출력"))).toBe("출력 approved declined");
    expect(textOf(html).endsWith(CHECK)).toBe(true);
    expect(section(html, "입력")).toContain('<li class="code-name">body.status</li>');
    const send = (inputs: string[]) => flowGraph({ steps: [step(1, "r", { kind: "send", inputs, outputs: ["orderId"] })], entries: [entry(1, "main")] });
    expect(headings(draw(send(["id"]), 1))).toEqual(["코드", "입력", "보내는 값"]);
    expect(textOf(draw(send([]), 1))).toContain(`보내는 값 orderId ${CHECK}`);
    expect(draw(flowGraph({ steps: [step(1)], entries: [entry(1, "main")] }), 1)).not.toContain(CHECK);
  });

  describe("the analyzer's own words (2-9)", () => {
    const at = (line: number, path = "src/f1.ts") => ({ repoKey: "r", path, line });
    /** Step 1 at src/f1.ts:10-20 with the given options and one link to step 2. */
    const told = (o: StepOptions, l: Partial<FlowGraphLink> = {}) =>
      flowGraph({ steps: [step(1, "r", { lines: [10, 20], ...o }), step(2, "r", { name: "next" })], links: [{ ...link(1, 2), ...l }], entries: [entry(1, "main")] });

    it("R277: what the step does stands in front of everything, also in front of why it is not confirmed", () => {
      const html = draw(told({ role: "주문 하나를 결제한다", reason: "symbol_missing" }), 1);
      expect(html).toContain('<div class="panel-body"><p class="panel-role">주문 하나를 결제한다</p><div class="panel-reasons"><p>적힌 위치에 이름이 없음</p>');
      expect(draw(told({}), 1)).not.toContain("panel-role");
    });

    it("R277: neither the panel of a group nor its list of steps tells it", () => {
      const flow = flowGraph({ steps: [step(1, "r", { role: "first" }), group(2, 1), child(3, 2, 0, "r", { role: "inside" })], links: [link(1, 3)], entries: [entry(1, "main")] });
      expect(draw(flow, 2)).not.toMatch(/first|inside|대조하지/);
      expect(draw(flow, 3)).toContain('<p class="panel-role">inside</p>');
    });

    it("R278: why the next step is called stands in the list, wherever its line is: the panel cannot tell whether the code above shows it", () => {
      const why = "결제를 요청하려고";
      const list = (l: Partial<FlowGraphLink>, o: StepOptions = {}) => buttons(section(draw(told(o, { why, ...l }), 1), "다음 단계"));
      expect(list({})).toEqual([`next , ${why}`]);
      expect(list({ evidence: at(12, "src/other.ts") })).toEqual([`next , ${why}`]);
      expect(list({ evidence: at(40) })).toEqual([`next , 40번 줄 , ${why}`]);
      expect(list({ evidence: at(12) }, { reason: "path_outside_copy" })).toEqual([`next , 12번 줄 , ${why}`]);
      // In the lines of the step, where the code can be folded, not read or no longer the analyzed one.
      for (const line of [10, 20]) expect(list({ evidence: at(line) })).toEqual([`next , ${line}번 줄 , ${why}`]);
      expect(list({ verdict: { confirmed: false, reason: "string_missing" } })).toEqual(["next , 확인 안 됨"]);
    });

    it("R280: what nobody checked is said once, at the end, by what the panel has", () => {
      const end = "코드와 대조하지 않았습니다.";
      const texts = `역할과 설명은 분석기가 적은 글이며 ${end}`;
      const all = `역할과 설명, 입력과 출력은 분석기가 적은 글이며 ${end}`;
      const of = (o: StepOptions, l: Partial<FlowGraphLink> = {}) => textOf(draw(told(o, l), 1));
      const cases: [string, string][] = [
        [of({ role: "r" }), texts],
        [of({ notes: [{ line: 12, text: "n" }] }), texts],
        [of({}, { why: "w" }), texts],
        [of({ role: "r", outputs: ["o"] }), all],
        [of({ inputs: ["i"] }, { why: "w" }), all],
        [of({ inputs: ["i"] }), `입력과 출력은 분석기가 적은 값이며 ${end}`],
      ];
      for (const [text, sentence] of cases) {
        expect(text.endsWith(sentence)).toBe(true);
        expect(text.split("대조하지")).toHaveLength(2);
      }
      expect(of({})).not.toContain("대조하지");
      // Without a place for the code there are no lines, so nothing below them either.
      expect(of({ reason: "path_outside_copy", notes: [{ line: 12, text: "n" }] })).not.toContain("대조하지");
      expect(of({}, { why: "w", verdict: { confirmed: false, reason: "string_missing" } })).not.toContain("대조하지");
    });

    it("R280: a line that no diff of the panel holds is not told, and so is not counted", () => {
      // The step has no code of its own to show: only the diff of its file can hold the line.
      const flow = (line: number): FlowGraph => ({
        ...flowGraph({ steps: [step(1, "api", { path: "src/a.ts", lines: [10, 200], reason: "locator_invalid", notes: [{ line, text: "설명 하나" }] })], entries: [entry(1, "main")] }),
        codeBasis: "session_copy",
      });
      const at = (line: number, edit = fileEdit(0, [change(12)])) => textOf(draw(flow(line), 1, { sessionView: came({ edits: [edit] }) }));
      const told = (text: string) => [text.includes("설명 하나"), text.includes("대조하지")];
      for (const line of [9, 12, 15]) expect([line, told(at(line))]).toEqual([line, [true, true]]);
      for (const line of [8, 16, 150]) expect([line, told(at(line))]).toEqual([line, [false, false]]);
      // A diff that was cut, or that is not there, holds no more than it shows.
      const cut = { ...change(12), lines: change(12).lines.slice(0, 3) };
      expect(told(at(15, fileEdit(0, [cut], { omittedLines: 5 })))).toEqual([false, false]);
      expect(told(at(12, fileEdit(0, null, { activitySeqs: [1], afterRanges: [{ start: 12, end: 12 }] })))).toEqual([false, false]);
    });

    it("R279: what the lines do goes to the code with their numbers", () => {
      const node = step(1, "r", { notes: [{ line: 3, text: "금액을 다시 계산한다" }] }).node!;
      expect(stepCode(node, node.notes, [], [], null)!.marks).toEqual([{ kind: "text", line: 3, text: "금액을 다시 계산한다" }]);
    });
  });

  it("R254: the code and what is wrong with it are apart from the rest, which stands beside them when the panel is opened to the full", () => {
    const [code, more] = draw(errorFlow([named(cause(2, editLine(0, 12)), "비교 오류")]), 2).split('<div class="panel-more">');
    expect(code).toContain('<div class="panel-code">');
    expect(headings(code!)).toEqual(["에러", "원인과 수정", "코드"]);
    expect(headings(more!)).toEqual(["다음 단계", "앞 단계", "입력", "출력", "세션이 본 순서"]);
  });

  it("R253: a next step is a button with its name, its repo when that is another one, the line that leads there and the verdict", () => {
    const flow = flowGraph({
      steps: [step(1, "r", { lines: [10, 20] }), step(2, "r", { name: "near" }), step(3, "far", { name: "away" }), step(4)],
      links: [link(1, 2, "string_missing", "call", { repoKey: "r", path: "src/f1.ts", line: 14 }), link(1, 3), link(2, 4)],
      entries: [entry(1, "main")],
    });
    const html = section(draw(flow, 1), "다음 단계");
    expect(buttons(html)).toEqual(["near , 14번 줄 , 확인 안 됨", "away , repo-far"]);
    expect(codeNames(html.replaceAll("panel-name", "code-name"))).toEqual(["near", "away"]);
    expect(headings(draw(flow, 4))).not.toContain("다음 단계");
  });

  it("R157, R253: a step in front is a button to it, and beside it one to the link, with its kind and the verdict", () => {
    expect(buttons(section(draw(shopGraph(), 7), "앞 단계"))).toEqual(["POST /orders/:id/pay", "등록 연결 확인 안 됨"]);
    expect(section(draw(shopGraph(), 13), "앞 단계")).toContain('aria-label="호출 연결, 확인됨, PaymentGateway.charge에서"');
  });

  it("R157: a step in front that is outside the calculation says 「다른 진입 경로」 in place of the kind and comes last", () => {
    const flow = shopGraph();
    const html = section(draw({ ...flow, links: flow.links.toReversed() }, 10), "앞 단계");
    expect(buttons(html)).toEqual(["paymentRequested", "서비스 경계 연결", "paymentRequested", "다른 진입 경로 연결"]);
  });

  it("R140: a link of a step to itself is in the list, with its reason, but opens nothing: it has no line", () => {
    const html = section(draw(flowGraph({ steps: [step(1)], links: [link(1, 1, "no_evidence")], entries: [entry(1, "main")] }), 1), "앞 단계");
    expect(textOf(html)).toBe("앞 단계 f1 호출 확인 안 됨 분석기가 근거를 대지 않음");
    expect(html).not.toContain("<button");
  });

  it("R157: every activity of the step is a button, a guessed one with the word", () => {
    const html = draw(errorFlow(), 2);
    expect(buttons(section(html, "세션이 본 순서"))).toEqual(["2 읽기 작업", "3 검색 작업 추정"]);
    expect(section(html, "세션이 본 순서")).toContain("is-guess");
    const after = draw(errorFlow(), 2, { sessionView: came({ activities: [detail(15, { result: "error" }), detail(19)] }) });
    expect(buttons(section(after, "세션이 본 순서"))).toEqual([expect.stringMatching(/^2 읽기 작업 실패 \d\d:\d\d$/), expect.stringMatching(/^3 검색 작업 추정 \d\d:\d\d$/)]);
  });
});

describe("R150: verdict of a step", () => {
  /** What stands between the repo and the kind and the first section. */
  const top = (flow: FlowGraph, stepId: number, o: Partial<DetailPanelProps> = {}) => textOf(draw(flow, stepId, o).split("</h2>")[1]!.split("<h3")[0]!).replace(/^\S+의 \S+ , /, "");

  it("R150: an unconfirmed step has its reason, whoever filled it in", () => {
    expect(top(shopGraph(), 7)).toBe("확인 안 됨 , 분석기가 채운 단계 들어오는 연결: 근거 줄에 문자열 없음");
  });

  it("R150: a detached step says why, and the reason of its place once", () => {
    const flow = shopGraph({ steps: [step(20, "api"), step(21, "api", { reason: "symbol_missing" })] });
    expect(top(flow, 20)).toBe("떨어진 단계 , 분석기가 채운 단계 시작점에서 이어지지 않음");
    expect(top(flow, 21)).toBe("떨어진 단계 , 분석기가 채운 단계 시작점에서 이어지지 않음 적힌 위치에 이름이 없음");
  });

  const files = (state: CodeStatusFile["state"], path = "src/f1.ts"): DetailPanelProps["codeStatus"] => ({ kind: "ok", value: { comparedWithDefault: false, files: [{ repoKey: "r", path, state }] } });
  const one = flowGraph({ steps: [step(1)], entries: [entry(1, "main")] });

  it.each<[string, DetailPanelProps["codeStatus"], string]>([
    ["the same file", files("same"), ""],
    ["a changed file", files("changed"), " , 코드 바뀜"],
    ["a deleted file", files("missing"), " , 지금 파일 없음"],
    ["a repo that is gone", files("repo_missing"), " , 지금 레포 없음"],
    ["a file that could not be compared", files("unknown"), ` , ${NOT_CHECKED}`],
    ["a file the answer does not have", files("same", "src/other.ts"), ` , ${NOT_CHECKED}`],
    ["an answer that did not come yet", null, ""],
    ["a request that failed", { kind: "error", at: FAILED_AT }, ` , ${NOT_CHECKED}`],
  ])("R151: the code status of %s", (_, codeStatus, text) => {
    expect(top(one, 1, { codeStatus })).toBe(`확인됨 , 분석기가 채운 단계${text}`);
  });
});

/** The group 2 of step 1 with the child 3. Activity 10 is told of the group itself and activity 11 of the child. */
const seenGroup = flowGraph({
  steps: [step(1), group(2, 1), child(3, 2, 0)],
  links: [link(1, 3)],
  entries: [entry(1, "main")],
  activities: [activity(10, 2, "guess", { summary: "필터 묶음 읽기" }), activity(11, 3, "match", { summary: "필터 하나 읽기" })],
});

describe("R157: group panel", () => {
  const flow = shopGraph();

  it("R157: the verdict and the steps inside, in order, and nothing else", () => {
    const html = draw(flow, 4, { sessionView: came() });
    expect(html).toMatch(/<h2[^>]*>필터 3개<\/h2>/); // no name from the code
    expect(textOf(html)).toMatch(/^필터 3개 repo-api의 묶음 , 확인 안 됨 , 분석기가 채운 단계 하위 단계 1개가 확인 안 됨 하위 단계 /);
    expect(headings(html)).toEqual(["하위 단계"]);
    expect(buttons(section(html, "하위 단계"))).toEqual(["requireUser 필터", "rateLimit 필터", "requireAdmin 필터 확인 안 됨"]);
  });

  it("R165: the name of a step inside is the one it has in the diagram", () => {
    expect(draw(flow, 4)).toContain('aria-label="필터 requireUser, repo-api, 확인됨, 분석기가 채운 단계"');
  });

  it("R157: an error and a changed file inside are told, and a file that could not be compared counts for the group", () => {
    const steps = [step(1), group(2, 1), child(3, 2, 0, "r", { error: true }), child(4, 2, 1)];
    const inner = flowGraph({ steps, links: [link(1, 3), link(1, 4)], entries: [entry(1, "main")] });
    const status = (a: CodeStatusFile["state"], b: CodeStatusFile["state"]): DetailPanelProps["codeStatus"] => ({
      kind: "ok", value: { comparedWithDefault: false, files: [{ repoKey: "r", path: "src/f3.ts", state: a }, { repoKey: "r", path: "src/f4.ts", state: b }] },
    });
    const html = draw(inner, 2, { codeStatus: status("changed", "same") });
    expect(textOf(html)).toContain("분석기가 채운 단계 , 코드 바뀜");
    expect(buttons(section(html, "하위 단계"))).toEqual(["에러 f3 함수 코드 바뀜", "f4 함수"]);
    expect(textOf(draw(inner, 2, { codeStatus: status("same", "unknown") }))).toContain(`분석기가 채운 단계 , ${NOT_CHECKED}`);
  });

  it("R157: the activities of the group itself come below the steps inside, as guesses; those of a step inside are in its own panel", () => {
    const html = draw(seenGroup, 2, { sessionView: came({ activities: [detail(10, { at: "2026-07-01T00:30:00Z" })] }) });
    expect(headings(html)).toEqual(["하위 단계", "세션이 본 순서"]);
    expect(buttons(section(html, "세션이 본 순서"))).toEqual([expect.stringMatching(/^1 필터 묶음 읽기 추정 \d\d:30$/)]);
    expect(buttons(section(draw(seenGroup, 3), "세션이 본 순서"))).toEqual(["2 필터 하나 읽기"]);
  });

  it("R157: a group without steps has no list", () => {
    expect(headings(draw(flowGraph({ steps: [step(1), group(2, 1)], entries: [entry(1, "main")] }), 2))).toEqual([]);
  });
});

describe("R160: causes and edits", () => {
  const causesOf = (flow: FlowGraph, o: Partial<DetailPanelProps> = {}) => textOf(section(draw(flow, 2, o), "원인과 수정"));
  const one = (line: CauseLine, reason?: ReasonCode) => errorFlow([named(cause(2, line, reason), "비교 오류")]);

  it.each<[string, CauseLine, ReasonCode | undefined, string]>([
    ["a line of the code", { kind: "state", repoKey: "api", path: "src/a.ts", line: 12 }, undefined, "src/a.ts 12번 줄 확인됨"],
    ["a line of the code outside the file", { kind: "state", repoKey: "api", path: "src/a.ts", line: 900 }, "line_out_of_range", "src/a.ts 900번 줄 확인 안 됨 줄 범위 밖"],
    ["a line outside the step's own lines", { kind: "state", repoKey: "api", path: "src/a.ts", line: 2 }, undefined, "src/a.ts 2번 줄 확인됨"],
    ["a line of another file", { kind: "state", repoKey: "api", path: "src/b.ts", line: 12 }, undefined, "src/b.ts 12번 줄 확인됨"],
    ["a line in another repo", { kind: "state", repoKey: "web", path: "src/a.ts", line: 12 }, undefined, "repo-web의 src/a.ts 12번 줄 확인됨"],
    ["a line before an edit nobody found", { kind: "unresolved", repoKey: "api", path: "src/a.ts", beforeLine: 12 }, "edit_not_found", "src/a.ts 수정 전 12번 줄 확인 안 됨 수정 기록에 없음"],
    ["a line before an edit outside the copy", { kind: "unresolved", repoKey: "api", path: "../x.ts", beforeLine: 12 }, "path_outside_copy", "../x.ts 수정 전 12번 줄 확인 안 됨 파일 경로가 레포 밖"],
  ])("R160: %s is told with its verdict", (_, line, reason, text) => {
    for (const view of [null, came(), { kind: "error", at: FAILED_AT } as const]) expect(causesOf(one(line, reason), { sessionView: view })).toContain(`비교 오류 ${text}`);
  });

  it("R160: the file of a line before an edit is known from the edit, and the diff stands under the text of its cause", () => {
    const view = came({ edits: [fileEdit(0, [change(12)])] });
    expect(causesOf(one(editLine(0, 12)), { sessionView: view })).toMatch(/^원인과 수정 비교 오류 src\/a\.ts 수정 전 12번 줄 확인됨 src\/a\.ts .*- old 원인/);
  });

  it("R160: the edit of another file is there when a cause points at it, with its path; in another repo with that too", () => {
    const of = (o: Parameters<typeof fileEdit>[2]) => causesOf(one(editLine(0, 12)), { sessionView: came({ edits: [fileEdit(0, [change(12)], o)] }) });
    expect(of({ path: "src/z.ts" })).toContain("비교 오류 src/z.ts 수정 전 12번 줄 확인됨 src/z.ts ");
    expect(of({ repoKey: "web" })).toContain("비교 오류 repo-web의 src/a.ts 수정 전 12번 줄 확인됨 repo-web의 src/a.ts ");
  });

  it("R160: causes keep their order, two of one edit stand over one diff, and an edit without a cause comes last", () => {
    const flow = errorFlow([
      named(cause(2, editLine(1, 12)), "첫째"),
      named(cause(2, { kind: "state", repoKey: "api", path: "src/a.ts", line: 12 }), "둘째"),
      named(cause(2, editLine(1, 13)), "셋째"),
    ]);
    const html = draw(flow, 2, { sessionView: came({ edits: [fileEdit(0, [hunk(14, "+own")]), fileEdit(1, [hunk(11, " a", "-b", "-c", "+d")])] }) });
    const text = textOf(section(html, "원인과 수정"));
    const at = ["첫째", "셋째", "- b 원인", "- c 원인", "둘째", "+ own"].map((t) => text.indexOf(t));
    expect(at).toEqual(at.toSorted((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(0);
    expect(html.match(/<figcaption/g)).toHaveLength(3); // two diffs and the code
  });

  it("R160: only activities that match the step bring an edit, and only its own causes", () => {
    // Activity 19 is a guess, and the cause that names the edit is on step 1.
    const flow = errorFlow([cause(1, editLine(0, 50))]);
    const view = came({ edits: [fileEdit(0, [change(50)], { activitySeqs: [19] })] });
    expect(headings(draw(flow, 2, { sessionView: view }))).not.toContain("원인과 수정");
    const matched = came({ edits: [fileEdit(0, [change(50)], { activitySeqs: [15] })] });
    expect(causesOf(flow, { sessionView: matched })).toContain("- old");
  });

  it("R160: on current code the lines of the step bring no edit", () => {
    const view = came({ edits: [fileEdit(0, [change(15)])] });
    expect(causesOf(errorFlow(), { sessionView: view })).toContain("- old");
    expect(headings(draw(errorFlow([], { codeBasis: "current_fallback" }), 2, { sessionView: view }))).not.toContain("원인과 수정");
  });
});

describe("R130: session view in the step panel", () => {
  const flow = errorFlow([named(cause(2, editLine(0, 12)), "비교 오류", [15])]);
  // Whose line it is: only the session view knows the file of the edit.
  const CAUSE = "원인과 수정 비교 오류 작업 2번에서 찾음 수정한 파일의 수정 전 12번 줄 확인됨";
  const LOST = "세션 기록에 이 수정이 없어 diff를 보이지 못함";

  it("R130: until it comes the text of the causes stands and nothing is said about edits, times and results", () => {
    const html = draw(flow, 2);
    expect(textOf(section(html, "원인과 수정"))).toBe(CAUSE);
    expect(html).not.toMatch(/<time|실패/);
    expect(html).not.toContain(FAILED);
    expect(headings(draw(flow, 1))).not.toContain("원인과 수정");
  });

  it.each([{ kind: "error", at: FAILED_AT }, { kind: "no_session" }, { kind: "not_found" }] as const)("R130: when it failed ($kind) the sentence and the button stand in the place of the edits and of the times", (sessionView) => {
    const html = draw(flow, 2, { sessionView });
    const FAILED = sessionView.kind === "error" ? FAILED_THEN : SENTENCE;
    expect(textOf(section(html, "원인과 수정"))).toBe(`${CAUSE} ${FAILED} ${RETRY}`);
    // The end of the panel comes after the last section.
    expect(textOf(section(html, "세션이 본 순서").split('<p class="panel-note">')[0]!)).toBe(`세션이 본 순서 2 읽기 작업 3 검색 작업 추정 ${FAILED} ${RETRY}`);
  });

  it("R160: when it came without the edit a cause names, that stands under the cause", () => {
    const html = draw(flow, 2, { sessionView: came() });
    expect(textOf(section(html, "원인과 수정"))).toBe(`${CAUSE} ${LOST}`);
    const two = errorFlow([named(cause(2, editLine(0, 12)), "첫째"), named(cause(2, editLine(1, 12)), "둘째"), named(cause(2, { kind: "unresolved", repoKey: "api", path: "src/a.ts", beforeLine: 3 }, "edit_not_found"), "셋째")]);
    const text = textOf(section(draw(two, 2, { sessionView: came({ edits: [fileEdit(1, [change(12)])] }) }), "원인과 수정"));
    expect(text).toMatch(new RegExp(`^원인과 수정 첫째 수정한 파일의 수정 전 12번 줄 확인됨 ${LOST} 둘째 src/a.ts 수정 전 12번 줄 확인됨 src/a.ts `));
    expect(text.split(LOST)).toHaveLength(2);
    for (const sessionView of [null, { kind: "error", at: FAILED_AT } as const]) expect(draw(flow, 2, { sessionView })).not.toContain(LOST);
  });

  it("R130: when it failed a step without a cause says so too: whether it was edited is not known", () => {
    const html = draw(flow, 1, { sessionView: { kind: "error", at: FAILED_AT } });
    expect(textOf(section(html, "원인과 수정"))).toBe(`원인과 수정 ${FAILED} ${RETRY}`);
    expect(headings(html)).not.toContain("세션이 본 순서");
    expect(draw(flow, 1, { sessionView: came() })).not.toContain(FAILED);
  });

  it("R130: a group without an activity of its own shows nothing of the session view, so its panel does not mind the failure", () => {
    expect(draw(shopGraph(), 4, { sessionView: { kind: "error", at: FAILED_AT } })).not.toContain(FAILED);
  });

  it("R130: a group with an activity of its own says in the place of the times that the session view failed", () => {
    expect(textOf(section(draw(seenGroup, 2, { sessionView: { kind: "error", at: FAILED_AT } }), "세션이 본 순서"))).toBe(`세션이 본 순서 1 필터 묶음 읽기 추정 ${FAILED} ${RETRY}`);
  });
});

describe("R257: the code of a step below its edits", () => {
  const SIDE = "이 단계의 코드 보기";
  const READING = "코드를 불러오는 중입니다.";
  /** Step 2 is at src/a.ts:10-20 in api. */
  const edited = (o: Partial<Parameters<typeof fileEdit>[2]> = {}, hunks: Parameters<typeof fileEdit>[1] = [change(12)]) => ({ sessionView: came({ edits: [fileEdit(0, hunks, { activitySeqs: [15], ...o })] }) });

  it("R257: it is folded, and not read before it is opened", () => {
    const html = draw(errorFlow(), 2, edited());
    expect(headings(html)).not.toContain("코드");
    expect(html).toMatch(new RegExp(`<details class="code-fold"><summary>${SIDE}`));
    expect(html).not.toContain(READING);
    expect(html.indexOf(SIDE)).toBeGreaterThan(html.indexOf("원인과 수정"));
  });

  it("R257: opened to the full it is the whole file", () => {
    expect(draw(errorFlow(), 2, { ...edited(), full: true })).toContain("<summary>파일 전체 보기");
    expect(textOf(section(draw(errorFlow(), 2, { full: true }), "코드"))).toBe(`코드 src/a.ts , 이 단계는 10–20번 줄 ${READING}`);
  });

  it("R257: it starts open when a cause is told in it", () => {
    const at = (path: string) => errorFlow([cause(2, { kind: "state", repoKey: "api", path, line: 12 })]);
    const html = draw(at("src/a.ts"), 2, edited());
    expect(html).toContain('<details class="code-fold" open="">');
    expect(html).toContain(READING);
    expect(draw(at("src/b.ts"), 2, edited())).toContain('<details class="code-fold"><summary>');
  });

  it("R257: it is not folded without lines of an edit in its own file", () => {
    const folded = (o: Partial<DetailPanelProps>, causes: Cause[] = []) => draw(errorFlow(causes), 2, o).includes("code-fold");
    expect(folded(edited())).toBe(true);
    expect(folded(edited({}, []))).toBe(false); // undone
    expect(folded(edited({ noDiff: "other_tool" }, null))).toBe(false);
    expect(folded(edited({ path: "src/b.ts" }), [cause(2, editLine(0, 12))])).toBe(false);
    expect(folded({ sessionView: { kind: "error", at: FAILED_AT } })).toBe(false);
    expect(folded({ sessionView: came() })).toBe(false);
  });
});

describe("R161: code of a step", () => {
  it("R161: the place, and that the lines are on their way", () => {
    expect(textOf(section(draw(errorFlow(), 2), "코드"))).toBe("코드 src/a.ts:10–20 코드를 불러오는 중입니다.");
    const oneLine = flowGraph({ steps: [step(1, "r", { lines: [6, 6] })], entries: [entry(1, "main")] });
    expect(textOf(section(draw(oneLine, 1), "코드"))).toContain("src/f1.ts:6 ");
  });

  describe("R161: what the code block of a step gets", () => {
    const { node } = step(1, "api", { path: "src/a.ts", lines: [10, 20] });
    const state = (line: number, path = "src/a.ts", repoKey = "api") => cause(1, { kind: "state", repoKey, path, line });
    const status: DetailPanelProps["codeStatus"] = { kind: "ok", value: { comparedWithDefault: false, files: [{ repoKey: "web", path: "src/a.ts", state: "same" }, { repoKey: "api", path: "src/a.ts", state: "changed" }] } };

    it("R161: its lines, one more around them, and the state of its file", () => {
      expect(stepCode(node!, [], [], [], status)).toEqual({
        file: { repoKey: "api", path: "src/a.ts" }, place: "src/a.ts", range: { from: 10, to: 20 }, around: 1, marks: [], fileState: "changed",
      });
      expect(stepCode(node!, [], [], [], null)!.fileState).toBeNull();
    });

    it("R160: the causes that point at a line of the step's own file", () => {
      const causes = [state(3), state(12), state(4, "src/b.ts"), state(5, "src/a.ts", "web"), cause(1, editLine(0, 6)), cause(1, { kind: "unresolved", repoKey: "api", path: "src/a.ts", beforeLine: 7 })];
      expect(stepCode(node!, [], causes, [], null)!.marks).toEqual([3, 12].map((line) => ({ kind: "cause", line, name: "cause 1", confirmed: true })));
    });

    it("R161: nothing for a step without a place in the repo", () => {
      const of = (reason: ReasonCode) => stepCode(step(1, "api", { reason }).node!, [], [], [], null);
      expect([of("path_outside_copy"), of("locator_invalid"), of("repo_missing")]).toEqual([null, null, null]);
      expect(of("symbol_missing")).not.toBeNull();
    });
  });

  it("R161: one line more is read in front and behind, but none in front of the first", () => {
    // The place kept free while the code is read is as high as the lines asked for.
    expect(draw(errorFlow(), 2)).toContain("min-height:13lh"); // 9 to 21
    expect(draw(errorFlow(), 1)).toContain("min-height:6lh"); // 1 to 6
  });

  it.each<[ReasonCode, string]>([["path_outside_copy", "파일 경로가 레포 밖"], ["locator_invalid", "위치 표기 형식이 틀림"], ["repo_missing", "레포를 찾을 수 없음"]])(
    "R161: with the reason %s the code is not asked for",
    (reason, text) => {
      const html = draw(flowGraph({ steps: [step(1, "r", { reason })], entries: [entry(1, "main")] }), 1);
      expect(textOf(section(html, "코드"))).toBe(`코드 ${text}`);
    },
  );

  it("R161: with another reason it is", () => {
    expect(draw(flowGraph({ steps: [step(1, "r", { reason: "file_missing" })], entries: [entry(1, "main")] }), 1)).toContain("코드를 불러오는 중입니다.");
  });
});
