import { describe, it, expect } from "vitest";
import type { FlowActivityDetail } from "../../src/shared/api";
import { NO_TIME } from "../../src/shared/noTime";
import type { DetailPanelProps } from "../../src/web/flow/DetailPanel";
import { activity, entry, flowGraph, group, step } from "../helpers/flowGraph";
import { textOf } from "../helpers/html";
import { detail, sessionView } from "../helpers/sessionView";
import { buttons, codeNames, drawContent, section } from "./drawPanel";
import { FAILED_AT, triedText } from "./readFailure";

const LONG = "에러 추적 서비스에서 결제 요청의 이슈를 찾아 첫 발생 시각까지 확인";
const flow = flowGraph({ steps: [step(1), group(2, 1, "필터")], entries: [entry(1, "main")], activities: [activity(12, 1), activity(13, 1, "guess"), activity(14, 2, "guess"), activity(15, null, "match", { kind: "external", summary: LONG })] });
const draw = (view: DetailPanelProps["sessionView"], seq = 15) => drawContent(flow, { kind: "activity", seq }, { sessionView: view });
const came = (o: Partial<FlowActivityDetail>): DetailPanelProps["sessionView"] => ({ kind: "ok", value: sessionView({ activities: [detail(12), detail(15, { at: "2026-07-03T05:02:00.000Z", toolName: "mcp__errors__search", inputPreview: '{"query":"<b>pay</b>"}', ...o })] }) });

describe("R159: activity panel", () => {
  it("R159, R235: the whole summary, the number and the kind, then the time, the tool, who did it, the result and the input", () => {
    const html = draw(came({}));
    expect(textOf(html)).toMatch(new RegExp(`^${LONG} 작업 4번 , 외부 조회 시각 7월 \\d일 \\d\\d:\\d\\d 도구 mcp__errors__search 행위자 본 세션 결과 성공 입력 미리보기 `));
    expect(html).toContain('<time dateTime="2026-07-03T05:02:00.000Z">');
    expect(html).toContain("{&quot;query&quot;:&quot;&lt;b&gt;pay&lt;/b&gt;&quot;}");
  });

  it("R159: an activity without a time in the session's records says so in the place of the time", () => {
    const html = draw(came({ at: NO_TIME }));
    expect(textOf(html)).toContain("시각 세션 기록에 시각이 없음 도구 mcp__errors__search");
    expect(html).not.toContain("<time");
  });

  it("R159: an activity of a subagent names its type", () => {
    expect(textOf(draw(came({ actor: { kind: "subagent", agentType: "general-purpose" } })))).toContain("행위자 서브에이전트(general-purpose) 결과");
    expect(textOf(draw(came({ actor: { kind: "subagent", agentType: null } })))).toContain("행위자 서브에이전트(세션 기록에 종류가 없음) 결과");
  });

  it("R159: every result has a name", () => {
    expect(textOf(draw(came({ result: "error" })))).toContain("결과 실패 입력");
    expect(textOf(draw(came({ result: "missing" })))).toContain("결과 세션 기록에 결과가 없음 입력");
  });

  it("R159: an activity of a step has a button to it, a guessed one with the word, in front of the rest", () => {
    expect(textOf(draw(came({}), 12))).toMatch(/^activity 12 작업 1번 , 읽기 단계 f1 시각 /);
    expect(buttons(section(draw(came({}), 12), "단계"))).toEqual(["f1"]);
    expect(buttons(section(draw(came({}), 13), "단계"))).toEqual(["f1 추정"]);
    expect(buttons(section(draw(came({}), 14), "단계"))).toEqual(["필터 0개 추정"]);
    expect(codeNames(draw(came({}), 13))).toEqual(["f1"]);
    expect(draw(came({}))).not.toContain(">단계<");
  });

  it("R159: the session view came without the activity", () => {
    const LOST = "세션 기록에 이 작업이 없음";
    expect(textOf(draw({ kind: "ok", value: sessionView() }))).toBe(`${LONG} 작업 4번 , 외부 조회 ${LOST}`);
    for (const view of [null, { kind: "error", at: FAILED_AT } as const, came({})]) expect(draw(view)).not.toContain(LOST);
  });

  it("R130: until the session view comes there are the summary, the kind and the step alone", () => {
    expect(textOf(draw(null))).toBe(`${LONG} 작업 4번 , 외부 조회`);
    expect(textOf(draw(null, 12))).toBe("activity 12 작업 1번 , 읽기 단계 f1");
  });

  it("R130: when it failed the sentence and the button stand in the place of the rest", () => {
    const html = draw({ kind: "error", at: FAILED_AT });
    expect(textOf(html)).toBe(`${LONG} 작업 4번 , 외부 조회 세션 기록을 불러오지 못했습니다. ${triedText()} 다시 시도`);
    expect(buttons(html)).toEqual(["", "다시 시도"]);
    expect(html).toContain('aria-label="다시 시도: 세션 기록"');
    expect(buttons(draw({ kind: "error", at: FAILED_AT }, 12))).toEqual(["", "f1", "다시 시도"]);
  });
});
