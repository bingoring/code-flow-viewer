import { describe, it, expect } from "vitest";
import type { NodeKind } from "../../src/shared/analyzerSchema";
import type { FlowGraph, FlowGraphLink } from "../../src/shared/api";
import { entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";
import { textOf } from "../helpers/html";
import type { DetailPanelProps } from "../../src/web/flow/DetailPanel";
import { linkCode } from "../../src/web/flow/WirePanel";
import { buttons, codeNames, drawContent, headings, section } from "./drawPanel";

const draw = (flow: FlowGraph, wireId: string) => drawContent(flow, { kind: "wire", wireId });
const at = (line: number, path = "src/f1.ts", repoKey = "r") => ({ repoKey, path, line });

/** Step 1 to step 2 of the given kind, with one link. */
const pair = (l: Partial<FlowGraphLink>, toKind: NodeKind = "function") =>
  flowGraph({ steps: [step(1, "r", { name: "from" }), step(2, "r", { kind: toKind, name: "to" })], links: [{ ...link(1, 2), ...l }], entries: [entry(1, "main")] });
const OUTSIDE = "이 흐름의 파일이 아니어서 코드를 보이지 않음";

describe("R158: one link", () => {
  it("R158, R235: both steps, the kind, the verdict and the link value", () => {
    const flow = shopGraph();
    flow.links[7]!.linkKey = { type: "action", value: "paymentRequested" };
    const html = draw(flow, "9>10");
    expect(textOf(html)).toMatch(/^보냄 paymentRequested → 큐 액션 paymentRequested 서비스 경계 연결 , 확인됨 연결 값 paymentRequested 근거 줄 /);
    expect(headings(html, 2)).toEqual(["보냄 paymentRequested → 큐 액션 paymentRequested"]);
    expect(headings(html)).toEqual(["연결 값", "근거 줄"]);
    expect(section(html, "연결 값")).toContain('<li class="code-name">paymentRequested</li>');
    expect(headings(draw(shopGraph(), "9>10"))).toEqual(["근거 줄"]);
  });

  it("R158: an unconfirmed link has its reason", () => {
    expect(textOf(draw(pair({ verdict: { confirmed: false, reason: "evidence_outside_from" } }), "1>2"))).toContain("확인 안 됨 근거 줄이 앞 단계의 코드 밖");
  });

  it("R158: the title names the steps of the link, also where the line leaves from a group in between", () => {
    expect(headings(draw(shopGraph(), "4>8"), 2)).toEqual(["엔드포인트 POST /orders/:id/pay → 함수 OrderService.pay"]);
  });

  it("R158: the evidence the link was judged by, with its line in the title of the code", () => {
    const html = draw(pair({ evidence: at(14), claimed: at(3) }), "1>2");
    expect(headings(html)).toEqual(["근거 줄"]);
    expect(textOf(section(html, "근거 줄"))).toContain("근거 줄 src/f1.ts:14 코드를 불러오는 중입니다.");
  });

  it("R158: two lines more are read in front of the evidence and behind it, but none in front of the first", () => {
    // The place kept free while the code is read is as high as the lines asked for.
    expect(draw(pair({ evidence: at(14) }), "1>2")).toContain("min-height:5lh"); // 12 to 16
    expect(draw(pair({ evidence: at(1) }), "1>2")).toContain("min-height:3lh"); // 1 to 3
  });

  describe("R158: what the code block of a link gets", () => {
    const flow = pair({});
    const status: DetailPanelProps["codeStatus"] = { kind: "ok", value: { comparedWithDefault: false, files: [{ repoKey: "r", path: "src/f2.ts", state: "changed" }] } };
    const of = (l: Partial<FlowGraphLink>) => linkCode({ ...link(1, 2), ...l }, { flow, homeRepo: "r", repoName: (k) => `repo-${k}`, codeStatus: status });

    it("R158: the line of the evidence, with the word, two lines around it and the state of its file", () => {
      expect(of({ evidence: at(14, "src/f2.ts"), claimed: at(3) })).toEqual({
        file: { repoKey: "r", path: "src/f2.ts" }, place: "src/f2.ts", range: { from: 14, to: 14 }, around: 2, marks: [{ kind: "evidence", line: 14, claimed: false }], fileState: "changed",
      });
    });

    it("R158: a line the analyzer only named is marked without the word: it is no evidence", () => {
      expect(of({ claimed: at(7) })).toEqual({
        file: { repoKey: "r", path: "src/f1.ts" }, place: "src/f1.ts", range: { from: 7, to: 7 }, around: 2, marks: [{ kind: "evidence", line: 7, claimed: true }], fileState: "unknown",
      });
    });

    it("R158: nothing for a file that is not one of the flow, and nothing without a line", () => {
      expect(of({ claimed: at(7, "src/elsewhere.ts") })).toBeNull();
      expect(of({})).toBeNull();
    });
  });

  it("R158: the names of the steps and the place stand in the font of code, what is between them does not", () => {
    expect(codeNames(draw(pair({ claimed: at(14, "src/f1.ts", "other") }), "1>2"))).toEqual(["from", "to", "repo-other의 src/f1.ts:14"]);
    expect(codeNames(draw(shopGraph(), "3>4").split("</h2>")[0]!)).toEqual(["POST /orders/:id/pay"]); // a group has no name of its own in the code
  });

  it("R158: without evidence, the line the analyzer named, when its file is one of the flow", () => {
    const html = draw(pair({ claimed: at(14, "src/f2.ts") }), "1>2");
    expect(headings(html)).toEqual(["분석기가 근거로 댄 줄"]);
    expect(textOf(html)).toContain("src/f2.ts:14 코드를 불러오는 중입니다.");
    expect(html).not.toContain(OUTSIDE);
  });

  it("R158: a named line in a file that is not one of the flow has its place and no code", () => {
    for (const claimed of [at(14, "src/elsewhere.ts"), at(14, "src/f1.ts", "other")]) {
      const html = draw(pair({ claimed }), "1>2");
      expect(textOf(section(html, "분석기가 근거로 댄 줄"))).toContain(`${claimed.path}:14 ${OUTSIDE}`);
      expect(html).not.toContain("코드를 불러오는 중입니다.");
    }
  });

  it("R158: a place in another repo than the step in front names the repo", () => {
    expect(textOf(draw(pair({ claimed: at(14, "src/f1.ts", "other") }), "1>2"))).toContain("repo-other의 src/f1.ts:14");
    expect(textOf(draw(pair({ claimed: at(14) }), "1>2"))).not.toContain("repo-");
  });

  it.each<[FlowGraphLink["kind"], NodeKind, string]>([
    ["contain", "send", "근거 줄을 쓰지 않는 연결"],
    ["register", "function", "근거 줄을 쓰지 않는 연결"],
    ["register", "db_query", "근거 줄을 쓰지 않는 연결"],
    ["register", "external_call", "근거 줄을 쓰지 않는 연결"],
    ["register", "filter", "저장된 근거 줄이 없음"],
    ["call", "function", "저장된 근거 줄이 없음"],
    ["boundary", "endpoint", "저장된 근거 줄이 없음"],
  ])("R158: without any line a %s link to a %s says what that means", (kind, toKind, text) => {
    expect(textOf(section(draw(pair({ kind }, toKind), "1>2"), "근거 줄"))).toContain(`근거 줄 ${text}`);
  });

  it("R158: buttons to the step in front and to the next one", () => {
    const html = draw(pair({}), "1>2");
    expect(buttons(html)).toEqual(["", "앞 단계 보기", "다음 단계 보기"]);
    expect(html).toContain('aria-label="앞 단계 보기: 함수 from"');
    expect(html).toContain('aria-label="다음 단계 보기: 함수 to"');
  });
});

describe("R278, R280: why one step calls the other", () => {
  const CHECK = "연결의 설명은 분석기가 적은 글이며 코드와 대조하지 않았습니다.";

  it("R278: it stands where the reason would, and the panel says at its end that nobody checked it", () => {
    const text = textOf(draw(pair({ why: "결제를 요청하려고" }), "1>2"));
    expect(text).toContain("호출 연결 , 확인됨 결제를 요청하려고 근거 줄");
    expect(text.endsWith(CHECK)).toBe(true);
    expect(textOf(draw(pair({}), "1>2"))).not.toContain(CHECK);
  });

  it("R278: a link that is not confirmed tells only why not", () => {
    const text = textOf(draw(pair({ why: "결제를 요청하려고", verdict: { confirmed: false, reason: "string_missing" } }), "1>2"));
    expect(text).toContain("확인 안 됨 근거 줄에 문자열 없음");
    expect(text).not.toMatch(/요청하려고|대조하지/);
  });

  it("R278, R280: of more links each has its own, and the sentence stands once", () => {
    const flow = shopGraph();
    const text = textOf(draw({ ...flow, links: flow.links.map((l) => ({ ...l, why: `${l.toStepId}번을 부른다` })) }, "3>4"));
    expect(text.match(/\d번을 부른다/g)).toEqual(["5번을 부른다", "6번을 부른다"]);
    expect(text.split(CHECK)).toEqual([expect.any(String), ""]);
  });
});

describe("R158: more than one link on a line", () => {
  it("R158: all of them, the unconfirmed ones first", () => {
    const html = draw(shopGraph(), "3>4");
    expect(textOf(html)).toMatch(/^엔드포인트 POST \/orders\/:id\/pay → 묶음 필터 3개 연결 3개 /);
    const from = "엔드포인트 POST /orders/:id/pay";
    expect(headings(html)).toEqual([`${from} → 필터 requireAdmin`, `${from} → 필터 requireUser`, `${from} → 필터 rateLimit`]);
    expect(textOf(section(html, `${from} → 필터 requireAdmin`))).toContain("등록 연결 , 확인 안 됨 근거 줄에 문자열 없음 근거 줄 저장된 근거 줄이 없음");
    expect(textOf(section(html, `${from} → 필터 rateLimit`))).toContain("등록 연결 , 확인됨 근거 줄 저장된 근거 줄이 없음");
    expect(buttons(html).filter((b) => b === "다음 단계 보기")).toHaveLength(3);
  });

  it("R140: a line to a group that no link is on is not confirmed, and leads to its two cards", () => {
    const html = draw(flowGraph({ steps: [step(1), group(2, 1, "필터")], entries: [entry(1, "main")] }), "1>2");
    expect(textOf(html)).toBe("함수 f1 → 묶음 필터 0개 연결 , 확인 안 됨 분석기가 근거를 대지 않음 앞 단계 보기 다음 단계 보기");
  });
});
