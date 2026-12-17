import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { FlowActivityDetail, FlowGraph } from "../../src/shared/api";
import type { Selection } from "../../src/web/flow/FlowScreen";
import { buildFlowModel } from "../../src/web/flow/model";
import { selectionOf, timeLabels, Timeline, type TimelineProps } from "../../src/web/flow/Timeline";
import { activity, entry, flowGraph, shopGraph, step } from "../helpers/flowGraph";
import { keyedButton, textOf } from "../helpers/html";

const detail = (seq: number, o: Partial<FlowActivityDetail> = {}): FlowActivityDetail => ({
  seq, at: `2026-07-03T05:${String(seq).padStart(2, "0")}:00.000Z`, actor: { kind: "main" }, toolName: "Read", inputPreview: "", result: "ok", ...o,
});
const draw = (flow: FlowGraph, o: Partial<TimelineProps> = {}): string =>
  renderToStaticMarkup(
    <Timeline flow={flow} items={buildFlowModel(flow, null).timeline} details={null} otherActivities={0} unmappedEdits={0} selection={null} onSelect={() => {}} {...o} />,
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
    expect(textOf(keyedButton(draw(flow), "symptom").content)).toBe("ParseError 12회 · errtrack");
    const { symptom, ...debug } = flow.debug!;
    const { count: _, ...uncounted } = symptom;
    expect(textOf(keyedButton(draw({ ...flow, debug: { ...debug, symptom: uncounted } }), "symptom").content)).toBe("ParseError errtrack");
  });

  it("R152: an activity has its number, summary, kind and step", () => {
    const html = draw(flow);
    expect(textOf(keyedButton(html, "activity:15").content)).toBe("2 응답 해석 함수 읽기 읽기 · parseGatewayResponse");
    expect(keyedButton(html, "activity:15").content).toContain("icon-read");
    expect(textOf(keyedButton(html, "activity:12").content)).toBe("1 이슈 조회 외부 조회 · 단계 없음");
  });

  it("R152: a guessed step has the dashed circle and the word", () => {
    const html = draw(flow);
    expect(textOf(keyedButton(html, "activity:19").content)).toBe("3 결제 검색 검색 · 추정 · OrderService.pay");
    expect(keyedButton(html, "activity:19").content).toContain("is-guess");
    for (const key of ["activity:12", "activity:15", "activity:23"]) expect(keyedButton(html, key).content).not.toMatch(/is-guess|추정/);
  });

  it("R152: the name of a group step is its group's name", () => {
    const shop = shopGraph({ activities: [activity(40, 4)] });
    expect(textOf(keyedButton(draw(shop), "activity:40").content)).toContain("· 필터");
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
    const html = draw(flow, { details: [detail(12), detail(15), detail(19, { result: "missing" }), detail(23, { result: "error" })] });
    const { content } = keyedButton(html, "activity:15");
    expect(content).toContain('<time dateTime="2026-07-03T05:15:00.000Z">');
    expect(textOf(content)).toMatch(/^2 응답 해석 함수 읽기 읽기 · \d\d:\d\d · parseGatewayResponse$/);
    expect(textOf(keyedButton(html, "activity:23").content)).toMatch(/^4 테스트 실행 실행 실패 · \d\d:\d\d · parseGatewayResponse$/);
    for (const key of ["activity:12", "activity:15", "activity:19"]) expect(keyedButton(html, key).content).not.toContain("실패");
  });

  it("R152: an activity the session view does not have stays without a time", () => {
    const html = draw(flow, { details: [detail(12)] });
    expect(keyedButton(html, "activity:12").content).toContain("<time");
    expect(keyedButton(html, "activity:15").content).not.toContain("<time");
  });

  it("R152: beside the title, what is not shown", () => {
    const text = textOf(draw(flow, { otherActivities: 3, unmappedEdits: 2 }));
    expect(text).toContain("이 흐름과 이어지지 않은 작업 3개");
    expect(text).toContain("이 분석에 쓰지 않은 폴더의 수정 2개는 보이지 않음");
    expect(textOf(draw(flow))).not.toMatch(/이어지지 않은 작업|쓰지 않은 폴더/);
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
    ["a link", { kind: "wire", wireId: "1>2" }, []],
  ])("R156: with %s selected the items that stand for it are pressed", (_, selection, expected) => {
    expect(pressed(draw(flow, { selection }))).toEqual(expected);
  });
});

describe("R164: title", () => {
  it("R164: the title names the section and can take the focus", () => {
    const html = draw(flow);
    expect(html).toMatch(/<section[^>]*aria-labelledby="timeline-title"/);
    expect(html).toMatch(/<h2[^>]*id="timeline-title"[^>]*tabindex="-1"[^>]*>세션이 한 일<\/h2>/i);
  });
});
