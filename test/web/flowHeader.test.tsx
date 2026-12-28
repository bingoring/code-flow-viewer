import { describe, it, expect } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnalysisRunDetail, CodeStatusResponse, FlowGraph, FlowListItem } from "../../src/shared/api";
import type { Explaining } from "../../src/web/flow/Explaining";
import { NOTHING_TO_SAY } from "../../src/web/flow/explainState";
import { FlowHeader, type FlowHeaderProps } from "../../src/web/flow/FlowHeader";
import type { RetryButtonProps } from "../../src/web/flow/RetryButton";
import { Wire } from "../../src/web/flow/FlowEdge";
import { Legend, LegendContent } from "../../src/web/flow/Legend";
import { buildFlowModel } from "../../src/web/flow/model";
import { ErrorTag, Mark, Numbers, Stale, StepCard } from "../../src/web/flow/StepCard";
import { Dot } from "../../src/web/flow/Timeline";
import { child, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";
import { textOf } from "../helpers/html";
import { FAILED_AT, triedHtml, triedText } from "./readFailure";

const NONE = () => {};
const run = (o: Partial<AnalysisRunDetail> = {}): FlowHeaderProps["run"] => ({ kind: "ok", value: { analysis: { id: "run", warnings: [], ...o } as unknown as AnalysisRunDetail } });
const FAILED = { kind: "error", at: FAILED_AT } as const;
const UNREAD = [FAILED, { kind: "no_session" }, { kind: "not_found" }] as const;
const status = (o: Partial<CodeStatusResponse> = {}): FlowHeaderProps["codeStatus"] => ({ kind: "ok", value: { comparedWithDefault: false, files: [], ...o } });
const explaining = (o: Partial<Explaining> = {}): Explaining => ({
  read: null, view: NOTHING_TO_SAY, isOpen: false, stop: "none", onToggle: NONE, onStop: NONE, onBusy: NONE, onStarted: NONE,
  onFocus: NONE, onBlur: NONE, onDrawn: NONE, statusRef: { current: null }, buttonRef: { current: null }, ...o,
});
const propsOf = (flow: FlowGraph, o: Partial<FlowHeaderProps> = {}): FlowHeaderProps => ({
  flow, model: buildFlowModel(flow, null), run: run(), codeStatus: null, latestFlows: null, explaining: explaining(),
  showOther: false, showDetached: false, onShow: NONE, onRetry: NONE, legendOpen: false, onLegendOpen: NONE, ...o,
});
const draw = (flow: FlowGraph, o: Partial<FlowHeaderProps> = {}): string => renderToStaticMarkup(<FlowHeader {...propsOf(flow, o)} />);
/** The props of the elements in a tree that have the given one, in order. */
function withProp<P>(node: ReactNode, name: keyof P & string): P[] {
  if (Array.isArray(node)) return node.flatMap((n: ReactNode) => withProp<P>(n, name));
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  return [...(name in node.props ? [node.props as P] : []), ...withProp<P>(node.props.children, name)];
}
/** The text and the pressed state of every toggle. */
const toggles = (html: string): [string, string][] => [...html.matchAll(/<button[^>]*aria-pressed="(\w+)"[^>]*>(.*?)<\/button>/g)].map((m) => [textOf(m[2]!), m[1]!]);

/** Step 4 hangs on child 3 alone, so no verdict scope of the main path reaches it, but a line does. */
const reachedByLine = (...entries: ReturnType<typeof entry>[]): FlowGraph =>
  flowGraph({ steps: [step(1), group(2, 1), child(3, 2, 0), step(4)], links: [link(3, 4)], entries: [entry(1, "main"), ...entries] });

describe("2-14 R484, R485: the explanations in the header", () => {
  const offer = { kind: "offer", text: null, button: "코드 설명 만들기" } as const;

  it("R485: the button opens the confirm below the row of the header", () => {
    const closed = draw(shopGraph(), { explaining: explaining({ view: offer }) });
    expect(closed).toMatch(/<button[^>]*aria-expanded="false"[^>]*>코드 설명 만들기<\/button>/);
    expect(closed).not.toContain('class="confirm"');
    const open = draw(shopGraph(), { explaining: explaining({ view: offer, isOpen: true }) });
    expect(open).toMatch(/<button[^>]*aria-expanded="true"[^>]*>코드 설명 만들기<\/button>/);
    expect(open.indexOf('class="confirm"')).toBeGreaterThan(open.indexOf("표시 설명"));
    expect(textOf(open)).toContain("이 흐름의 코드 설명을 만들까요?");
  });

  it("R484: nothing is said and nothing can be pressed when every step has its words", () => {
    expect(textOf(draw(shopGraph()))).not.toContain("설명 만들기");
  });
});

describe("R153: title, symptom and ratio", () => {
  it("R153: the title is the heading that takes the focus (R129), the symptom its type and message", () => {
    const html = draw(shopGraph());
    expect(html).toMatch(/<h1[^>]*tabindex="-1"[^>]*>flow<\/h1>/);
    expect(textOf(html)).toContain("ParseError gateway status was not recognized");
  });

  it("R153: no symptom without a debug path", () => {
    expect(draw(flowGraph({ steps: [step(1)], entries: [entry(1, "main")] }))).not.toContain("icon-error");
  });

  it("R153: the ratio counts the steps of the main path", () => {
    expect(draw(shopGraph())).toMatch(/>11\/12<\/\w+> 단계 확인됨/);
  });
});

describe("R153: toggles", () => {
  const detached = shopGraph({ steps: [step(20, "web"), step(21, "web"), group(22, 21), child(23, 22, 0, "web")] });

  it("R153: a toggle for the other entry paths and one for the detached steps, groups not counted", () => {
    expect(toggles(draw(detached))).toEqual([["다른 진입 경로 1개", "false"], ["떨어진 단계 3개", "false"]]);
    expect(toggles(draw(detached, { showOther: true, showDetached: true }))).toEqual([["다른 진입 경로 1개", "true"], ["떨어진 단계 3개", "true"]]);
  });

  it("R153: none at zero", () => {
    expect(toggles(draw(shopGraph()))).toEqual([["다른 진입 경로 1개", "false"]]);
    const plain = draw(flowGraph({ steps: [step(1)], entries: [entry(1, "main")] }));
    expect(toggles(plain)).toEqual([]);
    expect(textOf(plain)).not.toMatch(/다른 진입 경로|떨어진 단계/);
  });

  it("R153: detached steps that all show already are text, not a toggle", () => {
    const html = draw(reachedByLine());
    expect(textOf(html)).toContain("떨어진 단계 1개");
    expect(toggles(html)).toEqual([]);
  });

  it("R153: each of the two looks at its own cards", () => {
    const flow = shopGraph({ steps: [group(22, 1), child(23, 22, 0), step(24)], links: [link(1, 22), link(23, 24)] });
    expect(buildFlowModel(flow, null).cards.filter((c) => c.scope === "detached")).toEqual([]);
    const html = draw(flow);
    expect(toggles(html)).toEqual([["다른 진입 경로 1개", "false"]]);
    expect(textOf(html)).toMatch(/떨어진 단계 [1-9]개/);
  });

  it("R153: so are other entry paths without a card of their own", () => {
    const html = draw(reachedByLine(entry(4, "other")));
    expect(textOf(html)).toContain("다른 진입 경로 1개");
    expect(toggles(html)).toEqual([]);
  });
});

describe("R244: the header above a panel seen large", () => {
  it("R244: what acts on the covered diagram is not there: the numbers are text, and there is no legend", () => {
    const html = draw(shopGraph(), { covered: true });
    expect(textOf(html)).toContain("다른 진입 경로 1개");
    expect(toggles(html)).toEqual([]);
    expect(html).not.toContain("표시 설명");
    expect(draw(shopGraph())).toContain("표시 설명");
  });
});

describe("R153: warnings and the band", () => {
  const WARNINGS = ["시작점에서 이어지지 않는 단계가 1개 있습니다.", "<b>a.ts</b>"];
  const BAND = "세션의 수정이 이 코드에 없습니다. 지금 코드로 분석했습니다.";

  it("R153: the warnings are folded, with their number, the sentence on their scope and their text as it is", () => {
    const html = draw(shopGraph(), { run: run({ warnings: WARNINGS }) });
    const [, attributes, summary, rest] = /<details([^>]*)><summary[^>]*>(.*?)<\/summary>(.*?)<\/details>/.exec(html)!;
    expect(attributes).not.toContain("open");
    expect(summary).toBe("분석 경고 2개");
    expect(rest).toContain("이 분석 전체의 경고입니다. 다른 흐름의 것도 들어 있습니다.");
    expect(rest).toContain("<li>시작점에서 이어지지 않는 단계가 1개 있습니다.</li><li>&lt;b&gt;a.ts&lt;/b&gt;</li>");
    expect(textOf(html)).not.toContain(BAND);
  });

  it("R153: no warnings, nothing to unfold", () => {
    expect(draw(shopGraph())).not.toContain("<details");
    for (const none of [null, FAILED]) expect(draw(shopGraph(), { run: none })).not.toContain("<details");
  });

  it("R153: a flow analyzed from the present code always says so, with and without warnings", () => {
    const flow: FlowGraph = { ...shopGraph(), codeBasis: "current_fallback" };
    expect(textOf(draw(flow))).toContain(BAND);
    expect(textOf(draw(flow, { run: FAILED }))).toContain(BAND);
    const both = draw(flow, { run: run({ warnings: WARNINGS }) });
    expect(textOf(both)).toContain(BAND);
    expect(both).toContain("분석 경고 2개</summary>");
    for (const codeBasis of ["session_copy", "temp_worktree", null] as const) expect(textOf(draw({ ...flow, codeBasis }))).not.toContain(BAND);
  });
});

describe("R132: superseded flow", () => {
  const SENTENCE = "이 세션을 다시 분석한 결과가 있습니다.";
  const superseded: FlowGraph = { ...shopGraph(), status: "superseded" };
  const item = (id: number, title: string) => ({ id, title, status: "latest" }) as FlowListItem;

  it("R132: the sentence and a link to each latest flow", () => {
    const html = draw(superseded, { latestFlows: [item(7, "결제 요청 흐름"), item(8, "구독 갱신 흐름")] });
    expect(textOf(html)).toContain(SENTENCE);
    expect(html).toContain('<a href="#/flows/7">결제 요청 흐름</a>');
    expect(html).toContain('<a href="#/flows/8">구독 갱신 흐름</a>');
  });

  it("R132: only the sentence without a list to link to", () => {
    for (const latestFlows of [null, []]) {
      const html = draw(superseded, { latestFlows });
      expect(textOf(html)).toContain(SENTENCE);
      // R174: the one link a header always has, the way back to the session list, is no list of flows.
      expect(html.replace('<a class="crumb" href="#/">세션 목록</a>', "")).not.toMatch(/<a |<ul/);
    }
  });

  it("R132: nothing for a latest flow", () => {
    expect(textOf(draw(shopGraph()))).not.toContain(SENTENCE);
  });
});

describe("R130, R151: what is known about the code and the run", () => {
  const COMPARED = "기본 사본과 비교함";
  const NO_CODE_STATUS = "코드가 바뀌었는지 확인하지 못함";
  const NO_RUN = "실행 정보를 불러오지 못함";
  /** The names of the buttons that read something again. */
  const retries = (html: string): string[] => [...html.matchAll(/<button[^>]*aria-label="([^"]*)"[^>]*>다시 시도<\/button>/g)].map((m) => m[1]!);

  it("R151: says when the code was compared with the default copy", () => {
    expect(textOf(draw(shopGraph(), { codeStatus: status({ comparedWithDefault: true }) }))).toContain(COMPARED);
    expect(textOf(draw(shopGraph(), { codeStatus: status() }))).not.toContain(COMPARED);
  });

  it("R130: a code status that could not be read says so, whatever the reason", () => {
    for (const codeStatus of UNREAD) expect(textOf(draw(shopGraph(), { codeStatus }))).toContain(NO_CODE_STATUS);
    // R323: a read that failed says when; a lost session or a flow that is gone is not tried again to any use.
    expect(UNREAD.map((codeStatus) => draw(shopGraph(), { codeStatus }).includes(triedHtml()))).toEqual([true, false, false]);
  });

  it("R130: before the code status comes nothing is claimed, and its place is a status that can announce it", () => {
    const html = draw(shopGraph());
    expect(textOf(html)).not.toContain(COMPARED);
    expect(textOf(html)).not.toContain(NO_CODE_STATUS);
    expect(html).toMatch(/<span[^>]*role="status"[^>]*><\/span>/);
  });

  it("R130: a run that could not be read says so, whatever the reason, but not while it is read again", () => {
    for (const failed of UNREAD) expect(textOf(draw(shopGraph(), { run: failed }))).toContain(NO_RUN);
    expect(draw(shopGraph(), { run: UNREAD[0] })).toContain(`role="status">${NO_RUN}${triedHtml()}</span>`);
    for (const other of [run(), null]) expect(textOf(draw(shopGraph(), { run: other }))).not.toContain(NO_RUN);
  });

  it("R130, R165: beside each of the two stands a button, and its name says what it reads again", () => {
    expect(retries(draw(shopGraph(), { run: FAILED, codeStatus: FAILED }))).toEqual(["다시 시도: 실행 정보", "다시 시도: 코드가 바뀌었는지 확인"]);
    expect(retries(draw(shopGraph(), { run: FAILED }))).toEqual(["다시 시도: 실행 정보"]);
    expect(retries(draw(shopGraph(), { codeStatus: FAILED }))).toEqual(["다시 시도: 코드가 바뀌었는지 확인"]);
    for (const codeStatus of [null, status(), status({ comparedWithDefault: true })]) expect(retries(draw(shopGraph(), { run: null, codeStatus }))).toEqual([]);
    expect(textOf(draw(shopGraph(), { run: FAILED, codeStatus: FAILED }))).toContain(`${NO_RUN} ${triedText()} 다시 시도 ${NO_CODE_STATUS} ${triedText()} 다시 시도`);
  });

  it("R130, R484: all texts are announced when they come again, the buttons are no part of them", () => {
    const html = draw(shopGraph(), { run: FAILED, codeStatus: FAILED });
    expect([...html.matchAll(/role="status"[^>]*>(.*?)<\/span><\/span>/g)].map((m) => `${m[1]}</span>`).filter((said) => said !== "</span>")).toEqual([NO_RUN + triedHtml(), NO_CODE_STATUS + triedHtml()]);
    expect(draw(shopGraph()).match(/role="status"[^>]*><\/span>/g)).toHaveLength(3);
  });

  it("R130: each button reads its own part again, after the focus has gone to the title, as the button disappears", () => {
    const done: string[] = [];
    const headingRef = { current: { focus: () => done.push("title") } as unknown as HTMLHeadingElement };
    const tree = FlowHeader(propsOf(shopGraph(), { run: FAILED, codeStatus: FAILED, headingRef, onRetry: (part) => done.push(part) }));
    for (const { what, onRetry } of withProp<RetryButtonProps>(tree, "what")) {
      done.push(what);
      onRetry();
    }
    expect(done).toEqual(["실행 정보", "title", "run", "코드가 바뀌었는지 확인", "title", "codeStatus"]);
  });
});

describe("R155: legend", () => {
  const html = renderToStaticMarkup(<LegendContent />);
  const rows = [...html.matchAll(/<li>(.*?)<\/li>/g)].map((m) => m[1]!);
  /** The row whose explanation is `text`. */
  const row = (text: string): string => {
    const found = rows.filter((r) => r.endsWith(`>${text}</span>`));
    expect(found).toHaveLength(1);
    return found[0]!;
  };
  const markup = (el: ReactElement): string => renderToStaticMarkup(el);
  /** The class names that decide the border of a drawn card. */
  const frame = (o: { seen: boolean; error: boolean }): string => {
    const card = { id: 1, lane: "r", scope: "main", kind: "function", name: "f", mark: "confirmed", stale: null, numbers: [], children: [], ...o } as const;
    return /class="([^"]*)"/.exec(markup(<StepCard card={{ ...card, numbers: [], children: [] }} open={false} selectedStepId={null} repoName={(k) => k} onSelect={NONE} onToggle={NONE} />))![1]!;
  };

  it("R148: both borders and the error, drawn as on a card", () => {
    expect(row("세션이 본 단계")).toContain(`class="${frame({ seen: true, error: false })}"`);
    expect(row("분석기가 채운 단계")).toContain(`class="${frame({ seen: false, error: false })}"`);
    const error = row("에러가 난 단계");
    expect(error).toContain(`class="${frame({ seen: true, error: true })}"`);
    expect(error).toContain(markup(<ErrorTag>에러</ErrorTag>));
  });

  it("R149: the three verdict badges", () => {
    expect(row("코드에서 확인된 단계")).toContain(markup(<Mark mark="confirmed" />));
    expect(row("확인 안 된 단계")).toContain(markup(<Mark mark="unconfirmed" />));
    expect(row("시작점에서 이어지지 않음")).toContain(markup(<Mark mark="detached" />));
  });

  it("R149: both lines, and the question mark of the unconfirmed one", () => {
    const lineOf = (r: string): string => /<g class="[^"]*"/.exec(r)![0];
    const line = (confirmed: boolean): string => lineOf(markup(<svg><Wire points={[[0, 0], [48, 0]]} confirmed={confirmed} /></svg>));
    const ok = row("확인된 연결");
    const open = row("확인 안 된 연결. 누르면 이유가 나옵니다");
    expect(lineOf(ok)).toBe(line(true));
    expect(ok).not.toContain("wire-mark");
    expect(lineOf(open)).toBe(line(false));
    expect(open).toContain("wire-mark");
    expect(open).toContain("icon-question");
  });

  it("R266: the lines of a selected step, drawn as on the diagram, after the two verdicts of a link", () => {
    const line = (side: "in" | "out"): string => markup(<Wire points={[[0, 12], [64, 12]]} confirmed tone={{ side, near: true }} />);
    expect(row("고른 단계로 들어오는 연결. 더 앞의 연결은 덜 굵음")).toContain(line("in"));
    expect(row("고른 단계에서 나가는 연결. 더 뒤의 연결은 덜 굵음")).toContain(line("out"));
    const at = (text: string): number => rows.findIndex((r) => r.includes(text));
    expect(at("고른 단계로 들어오는")).toBe(at("확인 안 된 연결") + 1);
  });

  it("R282: the pill of a trigger, after the steps and before the lines", () => {
    const at = (text: string): number => rows.findIndex((r) => r.includes(text));
    expect(row("외부 트리거: 코드 밖에서 시작해 확인할 수 없음")).toContain('class="card is-outside"');
    expect(at("외부 트리거")).toBe(at("확인 안 된 단계") + 1);
    expect(at("확인된 연결")).toBe(at("외부 트리거") + 1);
  });

  it("R151: the chip of changed code and its symbol in an opened group", () => {
    const changed = row("분석 뒤에 파일이 바뀜");
    expect(changed).toContain(markup(<Stale stale="changed" />));
    expect(changed).toContain(markup(<Stale stale="changed" symbolOnly />));
  });

  it("R152: the number on a card and the dashed circle of a guess with its word", () => {
    expect(row("세션이 이 단계를 본 순서")).toContain(markup(<Numbers numbers={[1]} max={1} />));
    const guess = row("단계를 추정한 작업");
    expect(guess).toContain(markup(<Dot number={1} guess />));
    expect(textOf(guess)).toContain("추정 단계를 추정한 작업");
  });

  it("R155: it has nothing that takes the focus or that a data-key finds", () => {
    expect(html).not.toMatch(/<button|tabindex|data-key/);
  });

  it("R155: the button says whether the legend is open", () => {
    const closed = markup(<Legend open={false} onOpen={NONE} />);
    expect(closed).toMatch(/<button[^>]*aria-expanded="false"[^>]*>표시 설명<\/button>/);
    expect(closed).not.toContain("<li>");
    const open = markup(<Legend open onOpen={NONE} />);
    expect(open).toMatch(/<button[^>]*aria-expanded="true"[^>]*>표시 설명<\/button><div/);
    expect(open).toContain(html);
  });
});
