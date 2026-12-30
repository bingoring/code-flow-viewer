// 2-14 R479-R484: what the flow screen says of the explanations, drawn without a DOM. When they are read: data.test.ts.
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ExplainCount, FlowExplanationsResponse, FlowGraph, StepExplanation } from "../../src/shared/api";
import { EXPLAIN_FAILURE_TEXT } from "../../src/shared/labels";
import type { DetailPanelProps } from "../../src/web/flow/DetailPanel";
import { ExplainState, type Explaining } from "../../src/web/flow/Explaining";
import { explainViewOf, NOTHING_TO_SAY } from "../../src/web/flow/explainState";
import { keepPanel } from "../../src/web/flow/keepPlace";
import { stepCode } from "../../src/web/flow/StepPanel";
import { Words } from "../../src/web/flow/Words";
import { entry, flowGraph, link, step } from "../helpers/flowGraph";
import { textOf } from "../helpers/html";
import { change, fileEdit, sessionView } from "../helpers/sessionView";
import { buttons, drawContent, headings, section } from "./drawPanel";
import { FAILED_AT, triedText } from "./readFailure";

const words = (text: string): string => renderToStaticMarkup(<Words text={text} />);

describe("R490: names out of the code in a text", () => {
  it("R490: what stands between backticks is drawn as code, the rest as it is", () => {
    expect(words("`weights`는 비중이다. `<b>`도")).toBe('<span class="word-code">weights</span>는 비중이다. <span class="word-code">&lt;b&gt;</span>도');
    expect(words("이름이 없는 글")).toBe("이름이 없는 글");
  });

  it("R490: a backtick without its other one changes nothing", () => {
    expect(words("`weights는 비중이다")).toBe("`weights는 비중이다");
    expect(words("`a`와 `b")).toBe("`a`와 `b");
  });
});

/** `pick` of the shop calls `sort`; `store` is a step of another repo. */
const flow: FlowGraph = {
  ...flowGraph({
    steps: [
      step(1, "shop", { name: "pick", path: "src/pick.ts", lines: [10, 20], role: "상품을 고른다", notes: [{ line: 12, text: "첫 줄 글" }], inputs: ["count"] }),
      step(2, "shop", { name: "sort", path: "src/sort.ts", lines: [1, 9] }),
      step(3, "worker", { name: "store", path: "src/store.ts", lines: [5, 30] }),
    ],
    links: [link(1, 2)],
    entries: [entry(1, "main")],
  }),
  codeBasis: "session_copy",
};
const source = (name: string, over: Partial<StepExplanation["sources"][number]> = {}): StepExplanation["sources"][number] => ({ name, text: `${name}의 글`, repoKey: "shop", path: "src/other.ts", line: 40, lineEnd: 44, ...over });
const explained = (over: Partial<StepExplanation> = {}): StepExplanation => ({
  nodeKey: "k1",
  how: "`count`개를 비중대로 고른다.",
  notes: [{ line: 14, text: "`count`까지만 남긴다" }],
  sources: [source("readPicks"), source("store", { repoKey: "worker", path: "src/store.ts", line: 8 })],
  missing: ["`picks`를 저장하는 코드"],
  ...over,
});
const draw = (explanation: StepExplanation | null, o: Partial<DetailPanelProps> = {}): string => drawContent(flow, { kind: "step", stepId: 1 }, { explanation, ...o });

describe("R479: the panel of an explained step", () => {
  it("R479: how it works stands under what it does, and the other code comes first of what is beside the code", () => {
    const html = draw(explained());
    expect(html).toContain('<p class="panel-role">상품을 고른다</p><p class="panel-how"><span class="word-code">count</span>개를 비중대로 고른다.</p>');
    expect(headings(html)).toEqual(["코드", "함께 볼 코드", "다음 단계", "입력"]);
  });

  it("R479: nothing is drawn for what an explanation does not have, nor for a step without one", () => {
    for (const none of [null, explained({ how: null, sources: [], missing: [] })]) {
      const html = draw(none);
      expect(html).not.toContain("panel-how");
      expect(headings(html)).toEqual(["코드", "다음 단계", "입력"]);
    }
  });

  it("R481: only what was looked for and not found is a section too", () => {
    expect(textOf(section(draw(explained({ sources: [] })), "함께 볼 코드"))).toBe("함께 볼 코드 등록한 레포에서 찾지 못함 picks 를 저장하는 코드");
  });

  it("R480: its notes take the place of the first ones", () => {
    const codeOf = (explanation: StepExplanation | null) => {
      const node = flow.steps[0]!.node!;
      return stepCode(node, explanation?.notes ?? node.notes, [], [], null)!.marks.map((m) => (m.kind === "text" ? m.text : m.kind));
    };
    expect(codeOf(null)).toEqual(["첫 줄 글"]);
    expect(codeOf(explained())).toEqual(["`count`까지만 남긴다"]);
    expect(codeOf(explained({ notes: [] }))).toEqual([]);
  });

  it("R480: in a diff of the step too", () => {
    const view: DetailPanelProps["sessionView"] = { kind: "ok", value: sessionView({ edits: [fileEdit(0, [change(13)], { repoKey: "shop", path: "src/pick.ts" })] }) };
    const of = (explanation: StepExplanation | null) => [textOf(draw(explanation, { sessionView: view }))].map((t) => [t.includes("첫 줄 글"), t.includes("까지만 남긴다")])[0];
    expect(of(null)).toEqual([true, false]);
    expect(of(explained())).toEqual([false, true]);
    expect(draw(explained(), { sessionView: view })).toContain('<span class="word-code">count</span>까지만 남긴다');
  });

  it("R483: what the model wrote is said to be unchecked once, also when only the explanation says something", () => {
    const NOT_CHECKED = "대조하지";
    const count = (html: string) => textOf(html).split(NOT_CHECKED).length - 1;
    expect(count(draw(explained()))).toBe(1);
    const silent: FlowGraph = { ...flow, steps: flow.steps.map((s) => ({ ...s, node: { ...s.node!, role: null, notes: [], inputs: [] } })) };
    const only = (explanation: StepExplanation | null) => count(drawContent(silent, { kind: "step", stepId: 1 }, { explanation }));
    expect(only(null)).toBe(0);
    expect(only(explained({ how: null, notes: [], sources: [], missing: [] }))).toBe(0);
    expect(only(explained({ how: null, notes: [], sources: [] }))).toBe(1);
    expect(only(explained({ notes: [], sources: [], missing: [] }))).toBe(1);
  });
});

describe("R481: the other code", () => {
  it("R481: each has its name, its place, with the repo when it is another one, and what it is for", () => {
    const text = textOf(section(draw(explained()), "함께 볼 코드"));
    expect(text).toContain("readPicks , src/other.ts:40 readPicks의 글");
    expect(text).toContain("store , repo-worker의 src/store.ts:8 store의 글");
  });

  it("R481: a step of the flow is gone to, other code is unfolded here; both are named by what they open", () => {
    const html = section(draw(explained()), "함께 볼 코드");
    expect(buttons(html)).toEqual(["store 흐름도에서 보기"]);
    expect([...html.matchAll(/<summary>(.*?)<\/summary>/g)].map((m) => textOf(m[1]!))).toEqual(["readPicks 코드 보기"]);
  });

  it("R481: folded, no code is drawn or read", () => {
    let reads = 0;
    const html = draw(explained(), { readSnippet: () => (reads++, new Promise(() => {})) });
    expect(section(html, "함께 볼 코드")).not.toContain('class="code"');
    expect(reads).toBe(0);
  });

  it("R481: the step itself is no place to go to: its own code is unfolded", () => {
    expect(buttons(section(draw(explained({ sources: [source("count", { path: "src/pick.ts", line: 11 })] })), "함께 볼 코드"))).toEqual([]);
  });
});

describe("R484: how far the explanations are", () => {
  const steps = (total: number, done: number, skipped = 0): ExplainCount => ({ total, done, skipped });
  const view = (count: ExplainCount, job: FlowExplanationsResponse["job"] = null) => explainViewOf({ explanations: [], steps: count, job });
  const job = (status: NonNullable<FlowExplanationsResponse["job"]>["status"], over: Partial<NonNullable<FlowExplanationsResponse["job"]>> = {}) => ({ status, covers: true, failureCode: null, ...over });

  it("R484: while they are written, the steps that can be explained and those that are", () => {
    expect(view(steps(12, 4, 2), job("running"))).toEqual({ kind: "running", text: "코드 설명을 쓰는 중: 단계 10개 가운데 4개" });
  });

  it("R484: a job on another flow says nothing of this one", () => {
    expect(view(steps(5, 0), job("running", { covers: false }))).toEqual({ kind: "offer", text: null, button: "코드 설명 만들기" });
    expect(view(steps(5, 2), job("failed", { covers: false, failureCode: "usage_limit" }))).toEqual({ kind: "offer", text: null, button: "나머지 설명 만들기" });
  });

  it("R484: a job that failed says why, and the button what is left", () => {
    const text = `코드 설명을 마치지 못함: ${EXPLAIN_FAILURE_TEXT.usage_limit}`;
    expect(view(steps(5, 2), job("failed", { failureCode: "usage_limit" }))).toEqual({ kind: "offer", text, button: "나머지 설명 만들기" });
    expect(view(steps(5, 0), job("failed", { failureCode: "usage_limit" }))).toEqual({ kind: "offer", text, button: "코드 설명 만들기" });
  });

  it("R484: stopped or never begun, only the button; it says whether some are there", () => {
    for (const j of [null, job("stopped"), job("done")]) {
      expect(view(steps(5, 2), j)).toEqual({ kind: "offer", text: null, button: "나머지 설명 만들기" });
      expect(view(steps(5, 0), j)).toEqual({ kind: "offer", text: null, button: "코드 설명 만들기" });
    }
  });

  it("R484: with none left, only what was left out is told; a job that still runs or failed is not", () => {
    for (const j of [null, job("running"), job("failed", { failureCode: "usage_limit" })]) {
      expect(view(steps(5, 5), j)).toEqual({ kind: "done", text: null });
      expect(view(steps(5, 3, 2), j)).toEqual({ kind: "done", text: "단계 2개는 코드를 찾을 수 없거나 분석한 뒤에 바뀌어 설명하지 않음" });
    }
    expect(view(steps(0, 0))).toEqual({ kind: "done", text: null });
  });

  const NONE = () => {};
  const state = (o: Partial<Explaining>): string =>
    renderToStaticMarkup(
      <ExplainState
        explaining={{
          read: null, view: NOTHING_TO_SAY, isOpen: false, stop: "none", onToggle: NONE, onStop: NONE, onBusy: NONE, onStarted: NONE,
          onFocus: NONE, onBlur: NONE, onDrawn: NONE, statusRef: { current: null }, buttonRef: { current: null }, ...o,
        }}
        onRetry={NONE}
      />,
    );
  const RUNNING = { kind: "running", text: "쓰는 중" } as const;

  it("R484: the text has its place from the start, so that it is announced when it comes; it can take the focus", () => {
    expect(state({})).toBe('<span class="flow-part"><span class="flow-note" role="status" tabindex="-1"></span></span>');
  });

  it("R484: a read that failed says so, and has a button that reads again", () => {
    const html = state({ read: { kind: "error", at: FAILED_AT } });
    expect(textOf(html)).toBe(`코드 설명을 불러오지 못함 ${triedText()} 다시 시도`);
    expect(html).toContain("다시 시도: 코드 설명");
  });

  it("R484: the button to stop is no part of what is announced; asked, it cannot be pressed again and keeps the focus", () => {
    const html = state({ view: RUNNING });
    expect(html).toContain('role="status" tabindex="-1">쓰는 중</span><button');
    expect(buttons(html)).toEqual(["코드 설명 멈추기"]);
    expect(html).not.toContain("aria-disabled");
    expect(state({ view: RUNNING, stop: "asked" })).toContain('aria-disabled="true"');
    const failed = state({ view: RUNNING, stop: "failed" });
    expect(failed).toMatch(/role="alert">코드 설명을 멈추지 못했습니다\. 다시 누르세요\.</);
    expect(failed).not.toContain("aria-disabled");
  });

  it("R485: the button that opens the confirm says whether that is open", () => {
    const view = { kind: "offer", text: null, button: "코드 설명 만들기" } as const;
    expect(state({ view })).toContain('<button type="button" class="flow-button" aria-expanded="false">코드 설명 만들기</button>');
    expect(state({ view, isOpen: true })).toContain('aria-expanded="true"');
  });
});

describe("R488: words that come into a panel that is read", () => {
  /** A panel at y 100 to 500 whose body is scrolled by `scrollTop`; `at` are the places of its parts in the body. */
  const panel = (scrollTop: number, at: Record<string, number[]>) => {
    const body = { scrollTop, getBoundingClientRect: () => ({ top: 100, bottom: 500 }) };
    const grown = { by: 0, below: Infinity };
    const parts = Object.fromEntries(
      Object.entries(at).map(([what, places]) => [
        what,
        places.map((y) => {
          const top = () => 100 + y + (y >= grown.below ? grown.by : 0) - body.scrollTop;
          return { isConnected: true, top, getBoundingClientRect: () => ({ top: top(), bottom: top() + 20 }) };
        }),
      ]),
    );
    const el = {
      scrollTop: 0,
      querySelector: (what: string) => (what === ".panel-body" ? body : null),
      querySelectorAll: (what: string) => what.split(", ").flatMap((w) => parts[w] ?? []),
    } as unknown as HTMLElement;
    /** Something `by` high comes in above `below`. */
    const grow = (by: number, below: number) => () => Object.assign(grown, { by, below });
    return { el, body, parts, grow };
  };

  it("R488: the first line of code that is seen stays where it is", () => {
    const { el, body, parts, grow } = panel(300, { ".code-line": [100, 200, 310, 330], h3: [80] });
    const before = parts[".code-line"]![2]!.top();
    keepPanel(el, grow(140, 90));
    expect(body.scrollTop).toBe(440);
    expect(parts[".code-line"]![2]!.top()).toBe(before);
  });

  it("R488: with no code to be seen, the first text or heading does", () => {
    const { el, body } = panel(900, { ".code-line": [100, 200], h3: [80, 950] });
    let changed = 0;
    keepPanel(el, () => changed++);
    expect([changed, body.scrollTop]).toEqual([1, 900]);
    const other = panel(900, { ".code-line": [100, 200], h3: [80, 950] });
    keepPanel(other.el, other.grow(60, 90));
    expect(other.body.scrollTop).toBe(960);
  });

  it("R488: at its top nothing is scrolled: what comes there is to be seen; without a panel it is just changed", () => {
    const { el, body, grow } = panel(0, { ".code-line": [100] });
    keepPanel(el, grow(140, 90));
    expect(body.scrollTop).toBe(0);
    let changed = 0;
    keepPanel(null, () => changed++);
    expect(changed).toBe(1);
  });
});
