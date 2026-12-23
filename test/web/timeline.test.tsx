import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { FlowActivityDetail, FlowGraph, SessionViewResponse } from "../../src/shared/api";
import { NO_TIME } from "../../src/shared/noTime";
import type { Selection } from "../../src/web/flow/FlowScreen";
import { buildFlowModel } from "../../src/web/flow/model";
import { selectionOf, timeLabels, Timeline, type TimelineProps } from "../../src/web/flow/Timeline";
import { activity, entry, flowGraph, shopGraph, step } from "../helpers/flowGraph";
import { keyedButton, textOf } from "../helpers/html";
import { detail, sessionView } from "../helpers/sessionView";
import { FAILED_AT, triedHtml, triedText } from "./readFailure";

/** A session view that came. */
const came = (activities: FlowActivityDetail[], o: Partial<SessionViewResponse> = {}): TimelineProps["sessionView"] => ({ kind: "ok", value: sessionView({ activities, ...o }) });
const draw = (flow: FlowGraph, o: Partial<TimelineProps> = {}): string =>
  renderToStaticMarkup(
    <Timeline flow={flow} items={buildFlowModel(flow, null).timeline} sessionView={null} onRetrySessionView={() => {}} selection={null} onSelect={() => {}} {...o} />,
  );
/** The data-keys of the items, left to right. */
const keys = (html: string): string[] => [...html.matchAll(/data-key="([^"]*)"/g)].map((m) => m[1]!);
/** The data-keys of the pressed items. */
const pressed = (html: string): string[] => keys(html).filter((k) => keyedButton(html, k).tag.includes('aria-pressed="true"'));

/** Sequence numbers with gaps, so that they differ from the numbers shown. */
const flow = flowGraph({
  steps: [step(1, "api", { name: "OrderService.pay" }), step(2, "worker", { name: "parseGatewayResponse", error: true })],
  entries: [entry(1, "main")],
  activities: [
    activity(12, null, "match", { kind: "external", summary: "이슈 조회" }),
    activity(15, 2, "match", { kind: "read", summary: "응답 해석 함수 읽기" }),
    activity(19, 1, "guess", { kind: "search", summary: "결제 검색" }),
    activity(23, 2, "match", { kind: "run", summary: "테스트 실행" }),
  ],
});

describe("R152: items", () => {
  it("R152: the symptom comes first, then every activity in order", () => {
    expect(keys(draw(flow))).toEqual(["symptom", "activity:12", "activity:15", "activity:19", "activity:23"]);
  });

  it("R152: the symptom is the error's type, count and source", () => {
    expect(textOf(keyedButton(draw(flow), "symptom").content)).toBe("ParseError 12회 , errtrack");
    const { symptom, ...debug } = flow.debug!;
    const { count: _, ...uncounted } = symptom;
    expect(textOf(keyedButton(draw({ ...flow, debug: { ...debug, symptom: uncounted } }), "symptom").content)).toBe("ParseError errtrack");
  });

  it("R152: an activity has its number, summary, kind and step", () => {
    const html = draw(flow);
    expect(textOf(keyedButton(html, "activity:15").content)).toBe("2 응답 해석 함수 읽기 읽기 , parseGatewayResponse");
    expect(keyedButton(html, "activity:15").content).toContain("icon-read");
    expect(textOf(keyedButton(html, "activity:12").content)).toBe("1 이슈 조회 외부 조회 , 단계 없음");
  });

  it("R152: a guessed step has the dashed circle and the word", () => {
    const html = draw(flow);
    expect(textOf(keyedButton(html, "activity:19").content)).toBe("3 결제 검색 검색 , 추정 , OrderService.pay");
    expect(keyedButton(html, "activity:19").content).toContain("is-guess");
    for (const key of ["activity:12", "activity:15", "activity:23"]) expect(keyedButton(html, key).content).not.toMatch(/is-guess|추정/);
  });

  it("R152: only the name of the step may be cut, and it comes last, after the words that say what is known of it", () => {
    const html = draw(flow, { sessionView: came([detail(19, { result: "error" }), detail(12)]) });
    /** The pieces of the line under the summary, each with whether it may be cut. */
    const pieces = (key: string) => [...keyedButton(html, key).content.split('class="activity-meta">')[1]!.matchAll(/<span( class="may-cut")?>(.*?)<\/span>/g)].map((m) => [textOf(m[2]!), m[1] !== undefined]);
    expect(pieces("activity:19")).toEqual([["검색 실패", false], [expect.stringMatching(/^\d\d:\d\d$/), false], ["추정", false], ["OrderService.pay", true]]);
    expect(pieces("activity:12")).toEqual([["외부 조회", false], [expect.stringMatching(/^\d\d:\d\d$/), false], ["단계 없음", false]]);
    expect(pieces("symptom")).toEqual([["12회", false], ["errtrack", true]]);
  });

  it("R152: a guess keeps its own circle when it is selected", () => {
    const html = draw(flow, { selection: { kind: "step", stepId: 1 } });
    expect(pressed(html)).toEqual(["activity:19"]);
    expect(keyedButton(html, "activity:19").content).toContain('class="dot is-guess"');
  });

  it("R152: the name of a group step is its group's name", () => {
    const shop = shopGraph({ activities: [activity(40, 4)] });
    expect(textOf(keyedButton(draw(shop), "activity:40").content)).toContain(", 필터");
  });

  it("R152: without a debug path there is no symptom", () => {
    const html = draw(flowGraph({ steps: [step(1)], entries: [entry(1, "main")], activities: [activity(3, 1)] }));
    expect(keys(html)).toEqual(["activity:3"]);
    expect(html).not.toContain("이 흐름과 이어진 세션 작업이 없습니다.");
  });

  it("R152: without an activity it says so, after the symptom when there is one", () => {
    const EMPTY = "이 흐름과 이어진 세션 작업이 없습니다.";
    const bare = draw(flowGraph({ steps: [step(1)], entries: [entry(1, "main")] }));
    expect(textOf(bare)).toBe(`세션이 한 일 ${EMPTY}`);
    expect(bare).not.toContain("<ol");
    const symptomOnly = draw({ ...flow, activities: [] });
    expect(keys(symptomOnly)).toEqual(["symptom"]);
    expect(textOf(symptomOnly)).toContain(EMPTY);
  });
});

describe("R152: what the session view adds", () => {
  it("R130: before it comes there is no time and no result", () => {
    expect(draw(flow)).not.toMatch(/<time|실패/);
  });

  it("R152: the time sits between the kind and the step, and a failed activity says so", () => {
    const html = draw(flow, { sessionView: came([detail(12), detail(15), detail(19, { result: "missing" }), detail(23, { result: "error" })]) });
    const { content } = keyedButton(html, "activity:15");
    expect(content).toContain('<time dateTime="2026-07-03T05:15:00.000Z">');
    expect(textOf(content)).toMatch(/^2 응답 해석 함수 읽기 읽기 , \d\d:\d\d , parseGatewayResponse$/);
    expect(textOf(keyedButton(html, "activity:23").content)).toMatch(/^4 테스트 실행 실행 실패 , \d\d:\d\d , parseGatewayResponse$/);
    for (const key of ["activity:12", "activity:15", "activity:19"]) expect(keyedButton(html, key).content).not.toContain("실패");
  });

  it("R152: an activity the session view does not have stays without a time", () => {
    const html = draw(flow, { sessionView: came([detail(12)]) });
    expect(keyedButton(html, "activity:12").content).toContain("<time");
    expect(keyedButton(html, "activity:15").content).not.toContain("<time");
  });

  it("R152: beside the title, what is not shown", () => {
    const text = textOf(draw(flow, { sessionView: came([], { otherActivities: 3, unmappedEdits: 2 }) }));
    expect(text).toContain("이 흐름과 이어지지 않은 작업 3개");
    expect(text).toContain("이 분석에 쓰지 않은 폴더의 수정 2개는 보이지 않음");
    expect(textOf(draw(flow, { sessionView: came([]) }))).not.toMatch(/이어지지 않은 작업|쓰지 않은 폴더/);
  });
});

describe("R130: a session view that could not be read", () => {
  const SENTENCE = "세션 기록을 불러오지 못했습니다.";
  const RETRY = "다시 시도</button>";

  it("R130: says so beside the title, with a button to read it again, whatever the reason", () => {
    for (const sessionView of [{ kind: "error", at: FAILED_AT }, { kind: "no_session" }, { kind: "not_found" }] as const) {
      const html = draw(flow, { sessionView });
      // R323: a read that failed says when it was tried.
      const said = sessionView.kind === "error" ? `${SENTENCE} ${triedText()}` : SENTENCE;
      expect(textOf(html)).toMatch(new RegExp(`^세션이 한 일 ${said} 다시 시도 `));
      expect(html).toMatch(/<button type="button"[^>]*aria-label="다시 시도: 세션 기록"[^>]*>다시 시도<\/button>/);
      expect(html).not.toMatch(/<time|실패</);
    }
  });

  it("R130: nothing of it while the session view is on its way and once it came", () => {
    for (const sessionView of [null, came([detail(12)])]) {
      const html = draw(flow, { sessionView });
      expect(html).not.toContain(SENTENCE);
      expect(html).not.toContain(RETRY);
    }
  });

  it("R130: the place of the sentence is a status that can announce it", () => {
    expect(draw(flow)).toMatch(/<p[^>]*role="status"[^>]*><\/p>/);
    expect(draw(flow, { sessionView: { kind: "error", at: FAILED_AT } })).toMatch(new RegExp(`<p[^>]*role="status"[^>]*>${SENTENCE}${triedHtml()}</p>`));
  });
});

describe("R152: times", () => {
  const items = (...seqs: number[]) => seqs.map((seq) => ({ seq }));
  const labels = (details: FlowActivityDetail[], timeZone: string, shown = details.map((d) => d.seq)) => [...timeLabels(items(...shown), details, timeZone)];

  it("R152: hours and minutes of the given zone, on a 24-hour clock", () => {
    const at = [detail(1, { at: "2026-07-03T05:02:00.000Z" }), detail(2, { at: "2026-07-03T05:06:59.000Z" })];
    expect(labels(at, "Asia/Seoul")).toEqual([[1, "14:02"], [2, "14:06"]]);
    expect(labels(at, "UTC")).toEqual([[1, "05:02"], [2, "05:06"]]);
    expect(labels([detail(1, { at: "2026-07-03T00:00:00.000Z" })], "UTC")).toEqual([[1, "00:00"]]);
  });

  it("R152: an activity without a time in the session's records has none, and the next one does not count as another day", () => {
    const at = [detail(1, { at: NO_TIME }), detail(2, { at: "2026-07-03T05:02:00.000Z" }), detail(3, { at: NO_TIME }), detail(4, { at: "2026-07-03T05:06:00.000Z" })];
    expect(labels(at, "UTC")).toEqual([[2, "05:02"], [4, "05:06"]]);
    const flow = flowGraph({ steps: [step(1)], entries: [entry(1, "main")], activities: [activity(12, 1)] });
    expect(textOf(keyedButton(draw(flow, { sessionView: came([detail(12, { at: NO_TIME })]) }), "activity:12").content)).toBe("1 activity 12 읽기 , f1");
  });

  it("R152: the date stands where the day changes in that zone", () => {
    const at = [detail(1, { at: "2026-07-03T14:50:00.000Z" }), detail(2, { at: "2026-07-03T15:07:00.000Z" }), detail(3, { at: "2026-07-03T15:20:00.000Z" })];
    expect(labels(at, "Asia/Seoul")).toEqual([[1, "23:50"], [2, "7월 4일 00:07"], [3, "00:20"]]);
    expect(labels(at, "UTC")).toEqual([[1, "14:50"], [2, "15:07"], [3, "15:20"]]);
  });

  it("R152: only the items shown decide where the day changes", () => {
    const at = [detail(1, { at: "2026-07-03T10:00:00.000Z" }), detail(2, { at: "2026-07-04T10:00:00.000Z" }), detail(3, { at: "2026-07-04T11:00:00.000Z" })];
    expect(labels(at, "UTC", [1, 3])).toEqual([[1, "10:00"], [3, "7월 4일 11:00"]]);
  });

  it("R152: an item without a readable time has none, and the day before it still counts", () => {
    const at = [detail(1, { at: "2026-07-03T10:00:00.000Z" }), detail(2, { at: "soon" }), detail(3, { at: "2026-07-04T10:00:00.000Z" })];
    expect(labels(at, "UTC", [1, 2, 3, 4])).toEqual([[1, "10:00"], [3, "7월 4일 10:00"]]);
  });
});

describe("R156: selection", () => {
  it("R156: an item with a step selects the step, a guessed one too, and one without selects the activity", () => {
    const [none, match, guess] = buildFlowModel(flow, null).timeline;
    expect(selectionOf(match!)).toEqual({ kind: "step", stepId: 2 });
    expect(selectionOf(guess!)).toEqual({ kind: "step", stepId: 1 });
    expect(selectionOf(none!)).toEqual({ kind: "activity", seq: 12 });
  });

  it.each<[string, Selection | null, string[]]>([
    ["nothing", null, []],
    ["the error step", { kind: "step", stepId: 2 }, ["symptom", "activity:15", "activity:23"]],
    ["another step", { kind: "step", stepId: 1 }, ["activity:19"]],
    ["an activity without a step", { kind: "activity", seq: 12 }, ["activity:12"]],
    ["an activity that has a step, as the panel of the step can", { kind: "activity", seq: 15 }, ["activity:15"]],
    ["a link", { kind: "wire", wireId: "1>2" }, []],
  ])("R156: with %s selected the items that stand for it are pressed", (_, selection, expected) => {
    expect(pressed(draw(flow, { selection }))).toEqual(expected);
  });
});

describe("R156: selected group", () => {
  const shop = (errorStepId?: number): FlowGraph => {
    const graph = shopGraph({ activities: [activity(40, 4), activity(41, 5), activity(42, 7, "guess"), activity(43, 8)] });
    return errorStepId === undefined ? graph : { ...graph, debug: { ...graph.debug!, errorStepId } };
  };

  it("R156: the items of its steps are pressed with its own, as their numbers are on its card", () => {
    expect(pressed(draw(shop(), { selection: { kind: "step", stepId: 4 } }))).toEqual(["activity:40", "activity:41", "activity:42"]);
  });

  it("R156: so is the symptom when the error is in the group", () => {
    expect(pressed(draw(shop(6), { selection: { kind: "step", stepId: 4 } }))).toContain("symptom");
  });

  it("R156: a step inside the group stands for itself alone", () => {
    expect(pressed(draw(shop(), { selection: { kind: "step", stepId: 5 } }))).toEqual(["activity:41"]);
  });
});

describe("R164: title", () => {
  it("R164: the title names the section and can take the focus", () => {
    const html = draw(flow);
    expect(html).toMatch(/<section[^>]*aria-labelledby="timeline-title"/);
    expect(html).toMatch(/<h2[^>]*id="timeline-title"[^>]*tabindex="-1"[^>]*>세션이 한 일<\/h2>/i);
  });
});
