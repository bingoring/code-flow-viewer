// What a panel hands to its code block (2-5 R158, R160). Static HTML has no effects, so the block would stay empty: here
// its lines are there at once, and the rest of it is the real one.
import { describe, it, expect, vi } from "vitest";
import type { FlowEdit, FlowGraph } from "../../src/shared/api";
import type { CodeBlockProps } from "../../src/web/flow/CodeBlock";
import { activity, cause, entry, flowGraph, link, step } from "../helpers/flowGraph";
import { codeLines, textOf } from "../helpers/html";
import { change, fileEdit, sessionView } from "../helpers/sessionView";
import { drawPanel, section } from "./drawPanel";

vi.mock("../../src/web/flow/CodeBlock", async (original) => {
  const real = await original<typeof import("../../src/web/flow/CodeBlock")>();
  function CodeBlock({ file, around, whole, readSnippet, ...view }: CodeBlockProps) {
    const span = { from: view.range.from - around, to: view.range.to + around };
    const lines = Array.from({ length: span.to - span.from + 1 }, (_, i) => `line ${span.from + i}`);
    return <real.CodeBlockView {...view} span={span} onRead={() => {}} read={{ status: "read", side: "after", parts: [{ ...file, content: "analyzed", from: span.from, totalLines: 900, lines, cutLines: false }] }} />;
  }
  return { ...real, CodeBlock };
});

const at = (line: number) => ({ repoKey: "r", path: "src/f1.ts", line });
const marked = (html: string) => codeLines(html).filter(([classes]) => /is-(cause|evidence|next)/.test(classes));

describe("R158: the line of a link", () => {
  const drawLink = (l: { evidence?: ReturnType<typeof at>; claimed?: ReturnType<typeof at> }) =>
    drawPanel(flowGraph({ steps: [step(1), step(2)], links: [{ ...link(1, 2), ...l }], entries: [entry(1, "main")] }), { kind: "wire", wireId: "1>2" });

  it("R158: evidence has the word", () => {
    expect(marked(section(drawLink({ evidence: at(14), claimed: at(3) }), "근거 줄"))).toEqual([["is-evidence", "14 line 14 근거"]]);
  });

  it("R158: a line the analyzer only named does not", () => {
    expect(marked(section(drawLink({ claimed: at(14) }), "분석기가 근거로 댄 줄"))).toEqual([["is-evidence", "14 line 14"]]);
  });
});

describe("R160: the causes of a step", () => {
  it("R160: those that point at a line of its file are marked in its code, those of another step are not", () => {
    const flow = flowGraph({
      steps: [step(1, "r", { path: "src/f1.ts", lines: [10, 20], error: true }), step(2, "r", { path: "src/f1.ts", lines: [30, 40] })],
      links: [link(1, 2)],
      entries: [entry(1, "main")],
      causes: [cause(1, { kind: "state", ...at(12) }), cause(2, { kind: "state", ...at(14) })],
    });
    expect(marked(section(drawPanel(flow, { kind: "step", stepId: 1 }), "코드"))).toEqual([["is-cause", "12 line 12 원인 cause 1"]]);
  });
});

describe("R249, R252: the next steps of a step", () => {
  const flow = flowGraph({
    steps: [step(1, "r", { path: "src/f1.ts", lines: [10, 20] }), step(2), step(3)],
    links: [{ ...link(1, 2), evidence: at(12) }, { ...link(1, 3, "string_missing"), claimed: at(14) }],
    entries: [entry(1, "main")],
    activities: [activity(100, 1)],
  });
  const selection = { kind: "step", stepId: 1 } as const;

  it("R249: the lines that lead there are told in the code", () => {
    expect(marked(section(drawPanel(flow, selection), "코드"))).toEqual([["can-press is-next", "12 line 12 다음 단계 f2"]]);
    expect(textOf(section(drawPanel(flow, selection), "코드"))).toContain("14 line 14 다음 단계 f3 확인 안 됨: 근거 줄에 문자열 없음");
  });

  it("R278, R279: why the step is called and what a line does stand below their lines, in the code and in the diff", () => {
    const told: FlowGraph = {
      ...flow,
      steps: [step(1, "r", { path: "src/f1.ts", lines: [10, 20], notes: [{ line: 12, text: "금액을 다시 계산한다" }, { line: 14, text: "보낸다" }] }), ...flow.steps.slice(1)],
      links: flow.links.map((l) => ({ ...l, why: "결제를 요청하려고" })),
    };
    const code = section(drawPanel(told, selection), "코드");
    expect(marked(code)).toEqual([["can-press is-next", "12 line 12 다음 단계 f2 , 결제를 요청하려고 설명 금액을 다시 계산한다"]]);
    expect(textOf(code)).toContain("14 line 14 다음 단계 f3 확인 안 됨: 근거 줄에 문자열 없음 설명 보낸다 15 line 15");
    expect(marked(inDiff(told))).toEqual([["is-add can-press is-next", "12 + new 다음 단계 f2 , 결제를 요청하려고 설명 금액을 다시 계산한다"]]);
    expect(inDiff({ ...told, codeBasis: "current_fallback" })).not.toContain("설명");
  });

  it("R280: a step without a place for its code has its notes in the diff alone, and the panel still says that nobody checked them", () => {
    const only = flowGraph({ steps: [step(1, "r", { path: "src/f1.ts", lines: [10, 20], reason: "locator_invalid", notes: [{ line: 12, text: "보낸다" }] })], entries: [entry(1, "main")] });
    const withEdit = textOf(drawPanel(only, selection, edits()));
    expect(withEdit).toContain("설명 보낸다");
    expect(withEdit).toMatch(/설명은 분석기가 적은 글이며 코드와 대조하지 않았습니다\.$/);
    expect(textOf(drawPanel(only, selection))).not.toContain("대조하지");
  });

  const edits = (o: Partial<FlowEdit> = {}) => ({ sessionView: { kind: "ok", value: sessionView({ edits: [fileEdit(0, [change(12)], { repoKey: "r", path: "src/f1.ts", ...o })] }) } }) as const;
  const inDiff = (f: FlowGraph, o: Partial<FlowEdit> = {}) => section(drawPanel(f, selection, edits(o)), "원인과 수정");

  it("R252: an edit of the step's own file tells them too, by the numbers after the edit; the changed line keeps its color", () => {
    const html = inDiff(flow);
    expect(marked(html)).toEqual([["is-add can-press is-next", "12 + new 다음 단계 f2"]]);
    expect(codeLines(html).filter(([, text]) => text.includes("f3"))).toEqual([["", "14 14 e 다음 단계 f3 확인 안 됨: 근거 줄에 문자열 없음"]]);
  });

  it("R252: not when the lines after the edit may not be those of the analyzed code", () => {
    for (const html of [inDiff({ ...flow, codeBasis: "current_fallback" }), inDiff(flow, { shellMentionAfterLastEdit: true })]) expect(html).not.toContain("다음 단계");
  });
});
