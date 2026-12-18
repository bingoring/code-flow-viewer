// What a panel hands to its code block (2-5 R158, R160). Static HTML has no effects, so the block would stay empty: here
// its lines are there at once, and the rest of it is the real one.
import { describe, it, expect, vi } from "vitest";
import type { CodeBlockProps } from "../../src/web/flow/CodeBlock";
import { cause, entry, flowGraph, link, step } from "../helpers/flowGraph";
import { codeLines } from "../helpers/html";
import { drawPanel, section } from "./drawPanel";

vi.mock("../../src/web/flow/CodeBlock", async (original) => {
  const real = await original<typeof import("../../src/web/flow/CodeBlock")>();
  function CodeBlock({ file, around, readSnippet, ...view }: CodeBlockProps) {
    const span = { from: view.range.from - around, to: view.range.to + around };
    const lines = Array.from({ length: span.to - span.from + 1 }, (_, i) => `line ${span.from + i}`);
    return <real.CodeBlockView {...view} span={span} onRead={() => {}} read={{ status: "read", parts: [{ ...file, content: "analyzed", from: span.from, totalLines: 900, lines, cutLines: false }] }} />;
  }
  return { ...real, CodeBlock };
});

const at = (line: number) => ({ repoKey: "r", path: "src/f1.ts", line });
const marked = (html: string) => codeLines(html).filter(([classes]) => classes.includes("is-marked"));

describe("R158: the line of a link", () => {
  const drawLink = (l: { evidence?: ReturnType<typeof at>; claimed?: ReturnType<typeof at> }) =>
    drawPanel(flowGraph({ steps: [step(1), step(2)], links: [{ ...link(1, 2), ...l }], entries: [entry(1, "main")] }), { kind: "wire", wireId: "1>2" });

  it("R158: evidence has the word", () => {
    expect(marked(section(drawLink({ evidence: at(14), claimed: at(3) }), "근거 줄"))).toEqual([["is-marked is-evidence", "14 line 14 근거"]]);
  });

  it("R158: a line the analyzer only named does not", () => {
    expect(marked(section(drawLink({ claimed: at(14) }), "분석기가 근거로 댄 줄"))).toEqual([["is-marked is-evidence", "14 line 14"]]);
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
    expect(marked(section(drawPanel(flow, { kind: "step", stepId: 1 }), "코드"))).toEqual([["is-marked is-cause", "12 line 12 원인"]]);
  });
});
