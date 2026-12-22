import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { CodeSnippetResponse } from "../../src/shared/api";
import { CodeBlockView, CodeView, type CodeBlockViewProps, type CodeViewProps } from "../../src/web/flow/CodeBlock";
import { NOTHING_READ, withAnswer, type SnippetRead } from "../../src/web/flow/codeReader";
import type { CodeMark } from "../../src/web/flow/lineMarks";
import { NO_SESSION_TEXT } from "../../src/web/format";
import { codeLines, textOf } from "../helpers/html";

type Lines = Extract<CodeSnippetResponse, { lines: string[] }>;
/** Lines 9 to 12 of a file of 40. */
const snippet = (o: Partial<Lines> = {}): Lines => ({ repoKey: "api", path: "src/a.ts", content: "analyzed", from: 9, totalLines: 40, lines: ["// before", "function a() {", "}", "// after"], cutLines: false, ...o });
const wrong = (line: number): CodeMark => ({ kind: "cause", line, name: "비교 오류", confirmed: true });
const draw = (o: Partial<CodeViewProps> = {}) => renderToStaticMarkup(<CodeView snippet={snippet()} marks={[]} range={{ from: 10, to: 11 }} last={12} fileState="same" {...o} />);

const ANALYZED = "분석할 때의 코드입니다. 지금 파일과 다릅니다.";
const CURRENT = "지금 파일입니다. 분석 뒤에 바뀌어 줄이 다를 수 있습니다.";
const LONG = "긴 줄은 500자까지 보임";

describe("R161: lines of code", () => {
  it("R161: each with its number; the lines around the step are muted", () => {
    expect(codeLines(draw())).toEqual([["is-context", "9 // before"], ["", "10 function a() {"], ["", "11 }"], ["is-context", "12 // after"]]);
  });

  it("R161: a line of the analyzed code that something is said of has its color and the words", () => {
    expect(codeLines(draw({ marks: [wrong(11)] }))[2]).toEqual(["is-cause", "11 } 원인 비교 오류"]);
    expect(codeLines(draw({ marks: [{ kind: "evidence", line: 10, claimed: false }] }))[1]).toEqual(["is-evidence", "10 function a() { 근거"]);
  });

  it("R158: a line can be marked without a word", () => {
    expect(codeLines(draw({ marks: [{ kind: "evidence", line: 10, claimed: true }] }))[1]).toEqual(["is-evidence", "10 function a() {"]);
  });

  it("R249: a line outside the step keeps what is said of it, and stays muted", () => {
    expect(codeLines(draw({ marks: [wrong(9)] }))[0]).toEqual(["is-context is-cause", "9 // before 원인 비교 오류"]);
  });

  it("R160: a mark outside the lines shown is not drawn", () => {
    expect(draw({ marks: [wrong(8), wrong(13)] })).not.toMatch(/원인|is-cause/);
  });

  it("R161: code that changed since is told by the file's state now", () => {
    for (const fileState of ["changed", "missing"] as const) expect(textOf(draw({ fileState }))).toMatch(new RegExp(`^${ANALYZED}`));
    for (const fileState of ["same", "unknown", "repo_missing", null] as const) expect(draw({ fileState })).not.toContain(ANALYZED);
  });

  it("R161: the file as it is now says so, and nothing in it is marked: its lines may be other ones", () => {
    const html = draw({ snippet: snippet({ content: "current" }), marks: [wrong(11)], fileState: "changed" });
    expect(textOf(html)).toMatch(new RegExp(`^${CURRENT}`));
    expect(html).not.toContain(ANALYZED);
    expect(codeLines(html).map(([classes]) => classes)).toEqual(["", "", "", ""]);
    expect(html).not.toContain("원인");
  });

  it("R161: a part does not say again what the part right above it says", () => {
    const of = (o: Partial<Lines>, before: CodeSnippetResponse, fileState: CodeViewProps["fileState"] = "changed") => textOf(draw({ snippet: snippet({ from: 13, lines: ["next"], ...o }), before, fileState }));
    const now: Partial<Lines> = { content: "current" };
    expect(of({}, snippet())).toBe("13 next");
    expect(of(now, snippet(now))).toBe("13 next");
    expect(of({ cutLines: true }, snippet({ cutLines: true }))).toBe("13 next");
    // Another kind, or the first one with the note, says it.
    expect(of(now, snippet())).toBe(`${CURRENT} 13 next`);
    expect(of({}, snippet(now))).toBe(`${ANALYZED} 13 next`);
    expect(of(now, snippet(), "same")).toBe(`${CURRENT} 13 next`);
    expect(of({ cutLines: true }, snippet())).toBe(`13 next ${LONG}`);
    expect(of({ cutLines: true }, { repoKey: "api", path: "src/a.ts", content: "unavailable", reason: "missing" })).toBe(`${ANALYZED} 13 next ${LONG}`);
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

  it.each([[0, "파일이 비어 있습니다."], [5, "이 줄 번호가 파일에 없음"]])("R161: without any line (the file has %i) it says so, behind what the code is", (totalLines, text) => {
    const none = { lines: [], totalLines };
    expect(textOf(draw({ snippet: snippet(none) }))).toBe(text);
    expect(textOf(draw({ snippet: snippet(none), fileState: "changed" }))).toBe(`${ANALYZED} ${text}`);
    expect(textOf(draw({ snippet: snippet({ ...none, content: "current" }), fileState: "changed" }))).toBe(`${CURRENT} ${text}`);
  });

  it.each([["missing", "파일이 없음"], ["repo_missing", "레포가 없음"], ["unreadable", "파일을 읽지 못함"], ["too_large_or_binary", "파일이 너무 크거나 글이 아님"]] as const)("R161: unavailable code (%s) has its reason", (reason, text) => {
    expect(textOf(draw({ snippet: { repoKey: "api", path: "src/a.ts", content: "unavailable", reason } }))).toBe(text);
  });
});

/** The block of the lines 10 and 11, read with one line around them. */
const block = (o: Partial<CodeBlockViewProps> = {}) =>
  renderToStaticMarkup(
    <CodeBlockView place="src/a.ts" range={{ from: 10, to: 11 }} read={{ status: "reading", side: "after", parts: [] }} span={{ from: 9, to: 12 }} marks={[]} fileState="same" onRead={() => {}} {...o} />,
  );

describe("R161: code block", () => {
  it("R161: while it is read the place and the sentence stand, as high as the lines will be", () => {
    expect(textOf(block())).toBe("src/a.ts:10–11 코드를 불러오는 중입니다.");
    expect(block()).toContain("min-height:4lh");
  });

  it("R161: a failed read can be tried again", () => {
    const html = block({ read: { status: "failed", side: "after", parts: [] } });
    expect(textOf(html)).toBe("src/a.ts:10–11 코드를 불러오지 못했습니다. 다시 시도");
    // Two blocks of one panel can fail.
    expect(html).toMatch(/<button[^>]*aria-label="다시 시도: src\/a\.ts 코드"[^>]*>다시 시도<\/button>/);
  });

  it("R161: without a session it says how to open the screen and has nothing to try again; a cause line that is not there yet is told", () => {
    const html = block({ read: { status: "no_session", side: "after", parts: [] } });
    expect(textOf(html)).toBe(`src/a.ts:10–11 ${NO_SESSION_TEXT}`);
    expect(html).not.toContain("<button");
    const more = block({ read: { status: "no_session", side: "after", parts: [snippet()] }, span: { from: 9, to: 20 }, marks: [wrong(14)] });
    expect(textOf(more)).toContain(`// after ${NO_SESSION_TEXT} 원인 줄(14번 줄)은 지금 보이지 않는 줄에 있음`);
    expect(more).not.toContain("<button");
  });

  it("R161: a file that is not one of the flow says so and has nothing to try again", () => {
    const html = block({ read: { status: "not_in_flow", side: "after", parts: [] } });
    expect(textOf(html)).toBe("src/a.ts:10–11 이 흐름의 파일 목록에 없는 파일");
    expect(html).not.toContain("<button");
  });

  it("R161: more lines than one answer holds go on with a button, until the last line is there", () => {
    const MORE = "다음 줄 더 보기";
    expect(block({ read: { status: "read", side: "after", parts: [snippet()] } })).not.toContain(MORE);
    const part: SnippetRead = { status: "read", side: "after", parts: [snippet()] };
    expect(block({ read: part, span: { from: 9, to: 13 } })).toContain(`${MORE}</button>`);
    // The step ends behind the end of the file.
    expect(block({ read: { status: "read", side: "after", parts: [snippet({ totalLines: 12 })] }, span: { from: 9, to: 13 } })).not.toContain(MORE);
    const reading = block({ read: { ...part, status: "reading" }, span: { from: 9, to: 13 } });
    expect(textOf(reading)).toContain("// after 코드를 불러오는 중입니다.");
    expect(reading).not.toContain(MORE);
    expect(textOf(block({ read: { ...part, status: "failed" }, span: { from: 9, to: 13 } }))).toContain("// after 코드를 불러오지 못했습니다. 다시 시도");
  });

  it("R161: the next lines come behind the ones that are there and say for themselves what they are: the file may have changed in between", () => {
    const now = snippet({ from: 13, content: "current" });
    const read = withAnswer([snippet()], { kind: "ok", value: now }, "after");
    expect(read).toEqual({ status: "read", side: "after", parts: [snippet(), now] });
    expect(textOf(block({ read }))).toContain(`// after ${CURRENT} 13 // before`);
  });

  it("R161: of several parts of one kind only the first has the notes, and the next kind has its own", () => {
    const parts = [snippet({ cutLines: true }), snippet({ from: 13, cutLines: true }), snippet({ from: 17, content: "current" }), snippet({ from: 21, content: "current" })];
    const text = textOf(block({ read: { status: "read", side: "after", parts }, fileState: "changed" }));
    expect([ANALYZED, LONG, CURRENT].map((note) => text.split(note).length - 1)).toEqual([1, 1, 1]);
    expect(text).toContain(`${CURRENT} 17 // before`);
  });

  it("R161: a cause line that is not read yet is told beside the button that brings it", () => {
    const MISSING = "원인 줄(14번 줄)은 지금 보이지 않는 줄에 있음";
    const of = (status: SnippetRead["status"], o: Partial<Lines> = {}) =>
      textOf(block({ read: { status, side: "after", parts: [snippet(o)] }, span: { from: 9, to: 20 }, marks: [wrong(11), wrong(14), wrong(30), { kind: "evidence", line: 15, claimed: false }] }));
    expect(of("read")).toMatch(new RegExp(`다음 줄 더 보기 ${MISSING.replace(/[()]/g, "\\$&")}$`));
    expect(of("failed")).toContain(`다시 시도 ${MISSING}`);
    expect(of("reading")).not.toContain("보이지 않는");
    expect(of("read", { content: "current" })).not.toContain("보이지 않는");
    expect(textOf(block({ read: { status: "read", side: "after", parts: [snippet()] }, marks: [wrong(14)] }))).not.toContain("보이지 않는");
  });

  it("R161: the numbers of all parts have the width of the last line of the block", () => {
    const of = (parts: Lines[], to: number) => [...block({ read: { status: "read", side: "after", parts }, span: { from: 9, to } }).matchAll(/--digits:(\d)/g)].map((m) => m[1]);
    expect(of([snippet({ totalLines: 2000 }), snippet({ from: 13, totalLines: 2000 })], 1200)).toEqual(["4", "4"]);
    expect(of([snippet({ totalLines: 120 })], 1200)).toEqual(["3"]); // the file ends before the step
  });
});

describe("R258: a whole file", () => {
  const FILE = "src/a.ts , 이 단계는 1000–1003번 줄";
  /** `count` lines from `from` on, of a file of 2,000. */
  const part = (from: number, count: number, o: Partial<Lines> = {}) => snippet({ from, totalLines: 2000, lines: Array.from({ length: count }, (_, i) => `line ${from + i}`), ...o });
  const whole = (read: SnippetRead, o: Partial<CodeBlockViewProps> = {}) => block({ whole: true, range: { from: 1000, to: 1003 }, span: { from: 1, to: Infinity }, read, ...o });
  const parts = [part(980, 400)];
  const order = (html: string, ...texts: string[]) => texts.map((t) => html.indexOf(t));
  const BEFORE = "앞 줄 더 보기";
  const AFTER = "다음 줄 더 보기";

  it("R258: the caption says which lines are those of the step", () => {
    expect(textOf(whole(NOTHING_READ))).toBe(`${FILE} 코드를 불러오는 중입니다.`);
    expect(textOf(whole(NOTHING_READ, { range: { from: 6, to: 6 } }))).toContain("src/a.ts , 이 단계는 6번 줄");
  });

  it("R258: while the first lines are read their place is as high as the step, and not as all that is asked for", () => {
    expect(whole(NOTHING_READ)).toContain("min-height:4lh");
    expect(whole(NOTHING_READ, { range: { from: 1, to: 900 } })).toContain("min-height:400lh");
  });

  it("R258: there is a button for each side, where the lines come in", () => {
    const html = whole({ status: "read", side: "after", parts });
    const places = order(html, BEFORE, ">line 980<", ">line 1379<", AFTER);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(places).not.toContain(-1);
    expect(whole({ status: "read", side: "before", parts: [part(1, 400)] })).not.toContain(BEFORE);
    expect(whole({ status: "read", side: "after", parts: [part(1601, 400)] })).not.toContain(AFTER);
    // A step without the whole file has nothing in front of it to ask for.
    expect(block({ read: { status: "read", side: "after", parts: [snippet()] } })).not.toContain(BEFORE);
  });

  it("R258: lines in front that are on their way are told above the others, in the place of the button, and the button behind stays", () => {
    const html = whole({ status: "reading", side: "before", parts });
    const [status, line] = order(html, "불러오는 중입니다.", ">line 980<");
    expect(status).toBeLessThan(line!);
    expect(html).toContain('<p class="code-note for-button" role="status">');
    expect(html).not.toContain("min-height");
    expect(html).not.toContain(BEFORE);
    expect(html).toContain(AFTER);
  });

  it("R258: lines behind that are on their way have the place of those the file still has", () => {
    expect(whole({ status: "reading", side: "after", parts })).toContain("min-height:400lh");
    expect(whole({ status: "reading", side: "after", parts: [part(1580, 400)] })).toContain("min-height:21lh");
  });

  it("R258: a read that failed is tried again on its own side", () => {
    const front = whole({ status: "failed", side: "before", parts });
    const [retry, line] = order(front, "다시 시도</button>", ">line 980<");
    expect(retry).toBeLessThan(line!);
    expect(front).not.toContain(BEFORE);
    expect(front).toContain(AFTER);
    const behind = whole({ status: "failed", side: "after", parts });
    expect(behind.indexOf("다시 시도</button>")).toBeGreaterThan(behind.indexOf(">line 1379<"));
    expect(behind).toContain(BEFORE);
    expect(behind).not.toContain(AFTER);
  });

  it("R258: a cause line that is not there yet is told beside the button of its side", () => {
    const text = textOf(whole({ status: "read", side: "after", parts }, { marks: [wrong(12), wrong(1500)] }));
    expect(text).toContain(`${BEFORE} 원인 줄(12번 줄)은 지금 보이지 않는 줄에 있음 980 line 980`);
    expect(text).toMatch(/다음 줄 더 보기 원인 줄\(1500번 줄\)은 지금 보이지 않는 줄에 있음$/);
    // Without a session no button is left that they could stand beside.
    const lost = whole({ status: "no_session", side: "before", parts }, { marks: [wrong(12), wrong(1500)] });
    expect(textOf(lost)).toContain("원인 줄(12번, 1500번 줄)은 지금 보이지 않는 줄에 있음");
    expect(lost).not.toContain("<button");
  });

  it("R260: the lines around the step are muted, and those of the step stand out by their numbers", () => {
    const classes = codeLines(whole({ status: "read", side: "after", parts })).map(([c]) => c);
    expect(classes.flatMap((c, i) => (c === "is-context" ? [] : [980 + i]))).toEqual([1000, 1001, 1002, 1003]);
    expect(classes.slice(20, 24)).toEqual(["is-own", "is-own", "is-own", "is-own"]);
  });

  it("R260: in the file as it is now no line is told apart, whose numbers may be those of others", () => {
    const now = parts.map((p) => ({ ...p, content: "current" as const }));
    expect(new Set(codeLines(whole({ status: "read", side: "after", parts: now })).map(([c]) => c))).toEqual(new Set([""]));
  });
});
