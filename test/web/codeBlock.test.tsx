import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CodeSnippetResponse } from "../../src/shared/api";
import { CodeBlockView, CodeView, nextRange, withAnswer, type CodeBlockViewProps, type CodeViewProps, type SnippetRead } from "../../src/web/flow/CodeBlock";
import { causeMarks } from "../../src/web/flow/StepPanel";
import { cause, step } from "../helpers/flowGraph";
import { codeLines, textOf } from "../helpers/html";

type Lines = Extract<CodeSnippetResponse, { lines: string[] }>;
/** Lines 9 to 12 of a file of 40. */
const snippet = (o: Partial<Lines> = {}): Lines => ({ repoKey: "api", path: "src/a.ts", content: "analyzed", from: 9, totalLines: 40, lines: ["// before", "function a() {", "}", "// after"], cutLines: false, ...o });
const draw = (o: Partial<CodeViewProps> = {}) => renderToStaticMarkup(<CodeView snippet={snippet()} marks={[]} tone="cause" range={{ from: 10, to: 11 }} fileState="same" {...o} />);

const ANALYZED = "분석할 때의 코드입니다. 지금 파일과 다릅니다.";
const CURRENT = "지금 파일입니다. 분석 뒤에 바뀌어 줄이 다를 수 있습니다.";
const LONG = "긴 줄은 500자까지 보임";

describe("R161: lines of code", () => {
  it("R161: each with its number; the lines around the step are muted", () => {
    expect(codeLines(draw())).toEqual([["is-context", "9 // before"], ["", "10 function a() {"], ["", "11 }"], ["is-context", "12 // after"]]);
  });

  it("R161: a marked line of the analyzed code has the color of its tone and the word", () => {
    expect(codeLines(draw({ marks: [{ line: 11, label: "원인" }] }))[2]).toEqual(["is-marked is-cause", "11 } 원인"]);
    expect(codeLines(draw({ marks: [{ line: 10, label: "근거" }], tone: "evidence" }))[1]).toEqual(["is-marked is-evidence", "10 function a() { 근거"]);
  });

  it("R160: a mark outside the lines shown is not drawn", () => {
    expect(draw({ marks: [{ line: 8, label: "원인" }, { line: 13, label: "원인" }] })).not.toMatch(/원인|is-marked/);
  });

  it("R161: code that changed since is told by the file's state now", () => {
    for (const fileState of ["changed", "missing"] as const) expect(textOf(draw({ fileState }))).toMatch(new RegExp(`^${ANALYZED}`));
    for (const fileState of ["same", "unknown", "repo_missing", null] as const) expect(draw({ fileState })).not.toContain(ANALYZED);
  });

  it("R161: the file as it is now says so, and nothing in it is marked: its lines may be other ones", () => {
    const html = draw({ snippet: snippet({ content: "current" }), marks: [{ line: 11, label: "원인" }], fileState: "changed" });
    expect(textOf(html)).toMatch(new RegExp(`^${CURRENT}`));
    expect(html).not.toContain(ANALYZED);
    expect(codeLines(html).map(([classes]) => classes)).toEqual(["", "", "", ""]);
    expect(html).not.toContain("원인");
  });

  it("R161: cut lines are told", () => {
    expect(textOf(draw({ snippet: snippet({ cutLines: true }) }))).toContain(LONG);
    expect(draw()).not.toContain(LONG);
  });

  it("R161: code is text, never markup", () => {
    const html = draw({ snippet: snippet({ lines: ['<img src=x onerror="alert(1)">', "a && b"] }) });
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).not.toContain("<img");
  });

  it("R161: the lines scroll by keyboard and have a name", () => {
    expect(draw()).toMatch(/<pre[^>]*tabindex="0"[^>]*aria-label="src\/a\.ts 코드"/i);
  });

  it("R161: an empty file, and lines behind the end of a file, which are not the same", () => {
    expect(textOf(draw({ snippet: snippet({ lines: [], totalLines: 0 }) }))).toBe("파일이 비어 있습니다.");
    expect(textOf(draw({ snippet: snippet({ lines: [], totalLines: 5 }) }))).toBe("줄 범위 밖");
  });

  it.each([["missing", "파일이 없음"], ["repo_missing", "레포가 없음"], ["unreadable", "파일을 읽지 못함"], ["too_large_or_binary", "파일이 너무 크거나 글이 아님"]] as const)("R161: unavailable code (%s) has its reason", (reason, text) => {
    expect(textOf(draw({ snippet: { repoKey: "api", path: "src/a.ts", content: "unavailable", reason } }))).toBe(text);
  });
});

/** The block of the lines 10 and 11, read with one line around them. */
const block = (o: Partial<CodeBlockViewProps> = {}) =>
  renderToStaticMarkup(
    <CodeBlockView place="src/a.ts" range={{ from: 10, to: 11 }} read={{ status: "reading", parts: [] }} span={{ from: 9, to: 12 }} marks={[]} tone="cause" fileState="same" onRead={() => {}} {...o} />,
  );

describe("R161: code block", () => {
  it("R161: while it is read the place and the sentence stand, as high as the lines will be", () => {
    expect(textOf(block())).toBe("src/a.ts:10–11 코드를 불러오는 중입니다.");
    expect(block()).toContain("min-height:4lh");
  });

  it("R161: a failed read can be tried again", () => {
    const html = block({ read: { status: "failed", parts: [] } });
    expect(textOf(html)).toBe("src/a.ts:10–11 코드를 불러오지 못했습니다. 다시 시도");
    expect(html).toMatch(/<button[^>]*>다시 시도<\/button>/);
  });

  it("R161: a file that is not one of the flow says so and has nothing to try again", () => {
    const html = block({ read: { status: "not_in_flow", parts: [] } });
    expect(textOf(html)).toBe("src/a.ts:10–11 이 흐름의 파일 목록에 없는 파일");
    expect(html).not.toContain("<button");
  });

  it("R161: more lines than one answer holds go on with a button, until the last line is there", () => {
    const MORE = "다음 줄 더 보기";
    expect(block({ read: { status: "read", parts: [snippet()] } })).not.toContain(MORE);
    const part: SnippetRead = { status: "read", parts: [snippet()] };
    expect(block({ read: part, span: { from: 9, to: 13 } })).toContain(`${MORE}</button>`);
    // The step ends behind the end of the file.
    expect(block({ read: { status: "read", parts: [snippet({ totalLines: 12 })] }, span: { from: 9, to: 13 } })).not.toContain(MORE);
    const reading = block({ read: { ...part, status: "reading" }, span: { from: 9, to: 13 } });
    expect(textOf(reading)).toContain("// after 코드를 불러오는 중입니다.");
    expect(reading).not.toContain(MORE);
    expect(textOf(block({ read: { ...part, status: "failed" }, span: { from: 9, to: 13 } }))).toContain("// after 코드를 불러오지 못했습니다. 다시 시도");
  });
});

describe("R161: reading in parts", () => {
  it("R161: at most 400 lines at a time, from the first line that is missing", () => {
    expect(nextRange({ from: 9, to: 12 }, [])).toEqual({ from: 9, to: 12 });
    expect(nextRange({ from: 1, to: 1000 }, [])).toEqual({ from: 1, to: 400 });
    expect(nextRange({ from: 9, to: 1000 }, [snippet()])).toEqual({ from: 13, to: 412 });
    expect(nextRange({ from: 9, to: 1000 }, [snippet(), snippet({ from: 13 })])).toEqual({ from: 17, to: 416 });
  });

  it("R161: the next lines come behind the ones that are there and say for themselves what they are: the file may have changed in between", () => {
    const now = snippet({ from: 13, content: "current" });
    const read = withAnswer([snippet()], { kind: "ok", value: now });
    expect(read).toEqual({ status: "read", parts: [snippet(), now] });
    expect(textOf(block({ read }))).toContain(`// after ${CURRENT} 13 // before`);
  });

  it("R161: a failure keeps what is there", () => {
    expect(withAnswer([], { kind: "error" })).toEqual({ status: "failed", parts: [] });
    expect(withAnswer([snippet()], { kind: "no_session" })).toEqual({ status: "failed", parts: [snippet()] });
    expect(withAnswer([], { kind: "not_found" })).toEqual({ status: "not_in_flow", parts: [] });
  });
});

describe("R160: causes in the code of a step", () => {
  it("R160: those that point at a line of the step's own file", () => {
    const s = step(1, "api", { path: "src/a.ts" });
    const state = (line: number, path = "src/a.ts", repoKey = "api") => cause(1, { kind: "state", repoKey, path, line });
    expect(causeMarks(s.node!, [state(3), state(9), state(4, "src/b.ts"), state(5, "src/a.ts", "web"), cause(1, { kind: "edit", fileEditIndex: 0, beforeLine: 6 }), cause(1, { kind: "unresolved", repoKey: "api", path: "src/a.ts", beforeLine: 7 })])).toEqual([
      { line: 3, label: "원인" },
      { line: 9, label: "원인" },
    ]);
  });
});
