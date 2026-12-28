import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { FlowGraph } from "../../src/shared/api";
import { WireMark, wireName } from "../../src/web/flow/FlowEdge";
import { CARD_H, CARD_W, childBox } from "../../src/web/flow/layout";
import { buildFlowModel, type FlowCard } from "../../src/web/flow/model";
import { StepCard } from "../../src/web/flow/StepCard";
import { child, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";
import { keyedButton, textOf } from "../helpers/html";

const NONE = () => {};
const repoName = (key: string) => `example-${key}`;

const card = (o: Partial<FlowCard> = {}): FlowCard => ({
  id: 1, lane: "api", scope: "main", kind: "function", name: "OrderService.pay", mark: "confirmed", seen: false, error: false, stale: null, numbers: [], children: [], ...o,
});
const filters = (o: Partial<FlowCard> = {}, children: Partial<FlowCard>[] = [{ name: "requireUser" }, { name: "requireAdmin" }]): FlowCard =>
  card({ id: 4, kind: "group", name: "필터", children: children.map((c, i) => card({ id: 5 + i, kind: "filter", ...c })), ...o });

const draw = (c: FlowCard, o: { open?: boolean; selectedStepId?: number | null } = {}): string =>
  renderToStaticMarkup(<StepCard card={c} open={o.open ?? false} selectedStepId={o.selectedStepId ?? null} repoName={repoName} onSelect={NONE} onToggle={NONE} />);

/** The class names of the outermost element. */
const rootClasses = (html: string): string[] => /^<div class="([^"]*)"/.exec(html)![1]!.split(" ");
const button = (html: string, key: string): { tag: string; content: string; label: string } => {
  const b = keyedButton(html, key);
  return { ...b, label: /aria-label="([^"]*)"/.exec(b.tag)![1]! };
};

describe("R148: card border", () => {
  it("R148: a step the session saw is solid, one the analyzer filled in is dashed", () => {
    expect(rootClasses(draw(card({ seen: true })))).toContain("is-seen");
    expect(rootClasses(draw(card({ seen: true })))).not.toContain("is-filled");
    expect(rootClasses(draw(card({ seen: false })))).toContain("is-filled");
  });

  it("R148: an error step has the mark and the word and keeps its solid or dashed border", () => {
    for (const seen of [true, false]) {
      const html = draw(card({ error: true, seen }));
      expect(rootClasses(html)).toEqual(expect.arrayContaining(["is-error", seen ? "is-seen" : "is-filled"]));
      expect(html).toContain("icon-error");
      expect(textOf(html)).toContain("에러 함수");
    }
    expect(draw(card())).not.toContain("icon-error");
    expect(textOf(draw(card()))).not.toContain("에러");
  });

  it("R148: a group with an error inside shows as an error", () => {
    expect(rootClasses(draw(filters({ error: true })))).toContain("is-error");
    expect(textOf(draw(filters({ error: true })))).toContain("에러 묶음");
  });
});

describe("R149: verdict badge", () => {
  it("R149: confirmed is a check, the other two are a question mark with words", () => {
    const ok = draw(card());
    expect(ok).toContain("icon-check");
    expect(ok).not.toContain("icon-question");
    const open = draw(card({ mark: "unconfirmed" }));
    expect(open).toContain("icon-question");
    expect(textOf(open)).toContain("확인 안 됨");
    const detached = draw(card({ mark: "detached" }));
    expect(detached).toContain("icon-question");
    expect(textOf(detached)).toContain("떨어진 단계");
    expect(textOf(detached)).not.toContain("확인 안 됨");
  });
});

describe("R151: changed code", () => {
  it("R151: the chip names what happened to the file, and there is none for an unchanged one", () => {
    expect(textOf(draw(card({ stale: "changed" })))).toContain("코드 바뀜");
    expect(textOf(draw(card({ stale: "missing" })))).toContain("지금 파일 없음");
    expect(textOf(draw(card({ stale: "repo_missing" })))).toContain("지금 레포 없음");
    expect(draw(card())).not.toContain("stale");
  });
});

describe("R152: timeline numbers", () => {
  it("R152: three numbers and +N for the rest", () => {
    expect(textOf(draw(card({ numbers: [2, 3, 9, 10, 11] })))).toMatch(/ 2 3 9 \+2$/);
    expect(textOf(draw(card({ numbers: [2, 3, 9] })))).toMatch(/ 2 3 9$/);
    expect(draw(card())).not.toContain("numbers");
  });
});

describe("R165: names and states", () => {
  it("R165: the name of a card is one sentence in the order of the rule", () => {
    const full = card({ kind: "send", name: "paymentRequested", mark: "unconfirmed", seen: true, error: true, stale: "changed", numbers: [2, 3, 9, 10] });
    expect(button(draw(full), "card:1").label).toBe("보냄 paymentRequested, example-api, 확인 안 됨, 세션이 본 단계, 에러, 코드 바뀜, 작업 2번, 3번, 9번, 10번");
    expect(button(draw(card()), "card:1").label).toBe("함수 OrderService.pay, example-api, 확인됨, 분석기가 채운 단계");
    expect(button(draw(card({ mark: "detached", stale: "missing" })), "card:1").label).toBe("함수 OrderService.pay, example-api, 떨어진 단계, 분석기가 채운 단계, 지금 파일 없음");
  });

  it("R446 (2-13): the first card of a part begins its name with the words about the part, and nothing else of it changes", () => {
    const plain = draw(card());
    const first = renderToStaticMarkup(<StepCard card={card()} intro="GET /a에서 시작하는 묶음, " open={false} selectedStepId={null} repoName={repoName} onSelect={NONE} onToggle={NONE} />);
    expect(first).toBe(plain.replace('aria-label="', 'aria-label="GET /a에서 시작하는 묶음, '));
  });

  it("R165: a group is named with its kind and the number of its steps", () => {
    const html = draw(filters({ mark: "unconfirmed" }));
    expect(textOf(button(html, "card:4").content)).toBe("묶음 확인 안 됨 필터 2개");
    expect(button(html, "card:4").label).toBe("묶음 필터 2개, example-api, 확인 안 됨, 분석기가 채운 단계");
  });

  it("R165: aria-pressed tells the selected card, aria-expanded only a group", () => {
    expect(button(draw(card()), "card:1").tag).toContain('aria-pressed="false"');
    expect(button(draw(card(), { selectedStepId: 1 }), "card:1").tag).toContain('aria-pressed="true"');
    expect(draw(card())).not.toContain("aria-expanded");
    expect(button(draw(filters()), "card:4").tag).toContain('aria-expanded="false"');
    const open = button(draw(filters(), { open: true, selectedStepId: 4 }), "card:4").tag;
    expect(open).toContain('aria-expanded="true"');
    expect(open).toContain('aria-pressed="true"');
  });

  it("R165: a name with a tag in it is text", () => {
    const html = draw(card({ name: "<img src=x>" }));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x&gt;");
    expect(button(draw(filters({}, [{ name: "<b>" }]), { open: true }), "child:5").content).toContain("&lt;b&gt;");
  });

  it("R168: the whole name is in the card; only the style cuts it", () => {
    const name = "handlePaymentRequestedFromSubscriptions";
    expect(draw(card({ name }))).toContain(`>${name}<`);
  });
});

describe("R162: child lines of an opened group", () => {
  const lines = filters({}, [
    { name: "requireUser", seen: true, numbers: [4] },
    { name: "rateLimit", stale: "missing", error: true },
    { name: "requireAdmin", mark: "unconfirmed", numbers: [4, 5, 6] },
  ]);

  it("R162: a closed group has no lines, an opened one has a button per child", () => {
    expect(draw(lines)).not.toContain('data-key="child:');
    const html = draw(lines, { open: true });
    expect([5, 6, 7].map((id) => textOf(button(html, `child:${id}`).content))).toEqual(["requireUser 4", "rateLimit", "requireAdmin 4 +2"]);
  });

  it("R162: solid and dashed mean the same as on a card", () => {
    const html = draw(lines, { open: true });
    expect(button(html, "child:5").tag).toMatch(/class="[^"]*\bis-seen\b/);
    expect(button(html, "child:6").tag).toMatch(/class="[^"]*\bis-filled\b/);
  });

  it("R162: error, changed code and verdict are symbols in the line and words in the button's name", () => {
    const html = draw(lines, { open: true });
    const limit = button(html, "child:6");
    for (const icon of ["icon-error", "icon-changed", "icon-check"]) expect(limit.content).toContain(icon);
    expect(limit.label).toBe("필터 rateLimit, example-api, 확인됨, 분석기가 채운 단계, 에러, 지금 파일 없음");
    const admin = button(html, "child:7");
    expect(admin.content).toContain("icon-question");
    expect(admin.content).not.toMatch(/icon-(error|changed|check)/);
    expect(admin.label).toBe("필터 requireAdmin, example-api, 확인 안 됨, 분석기가 채운 단계, 작업 4번, 5번, 6번");
  });

  it("R162: the repo in a line's name is the child's own", () => {
    expect(button(draw(filters({}, [{ lane: "shared" }]), { open: true }), "child:5").label).toContain("example-shared");
  });

  it("R162: a selected child is pressed and its group card is marked, but not pressed", () => {
    const html = draw(lines, { open: true, selectedStepId: 6 });
    expect(button(html, "child:6").tag).toContain('aria-pressed="true"');
    expect(button(html, "child:5").tag).toContain('aria-pressed="false"');
    expect(button(html, "card:4").tag).toContain('aria-pressed="false"');
    expect(rootClasses(html)).toContain("is-selected");
    expect(rootClasses(draw(lines, { open: true }))).not.toContain("is-selected");
  });

  it("R163: the lines sit where childBox says", () => {
    const html = draw(lines, { open: true });
    for (const i of [0, 1, 2]) {
      const b = childBox({ x: 0, y: 0, width: CARD_W, height: 0, col: 0, row: 0 }, i);
      expect(button(html, `child:${5 + i}`).tag).toContain(`style="left:${b.x}px;top:${b.y}px;width:${b.width}px;height:${b.height}px"`);
    }
    expect(button(html, "card:4").tag).toContain(`style="height:${CARD_H}px"`);
  });
});

describe("R149, R165: the mark of an unconfirmed link", () => {
  const nameOf = (flow: FlowGraph, id: string): string => {
    const model = buildFlowModel(flow, null);
    return wireName(flow, model, model.wires.find((w) => w.id === id)!);
  };

  it("R165: the name says from where to where and why", () => {
    expect(nameOf(shopGraph(), "3>4")).toBe("확인 안 된 연결: POST /orders/:id/pay에서 필터(으)로. 근거 줄에 문자열 없음");
  });

  it("R165: several unconfirmed links in one line give their reasons, each once", () => {
    const flow = flowGraph({
      steps: [step(1, "r", { name: "a" }), group(2, 1, "필터"), child(3, 2, 0), child(4, 2, 1), child(5, 2, 2), child(6, 2, 3)],
      links: [link(1, 3, "string_missing"), link(1, 4), link(1, 5, "no_evidence"), link(1, 6, "string_missing")],
      entries: [entry(1, "main")],
    });
    expect(nameOf(flow, "1>2")).toBe("확인 안 된 연결: a에서 필터(으)로. 근거 줄에 문자열 없음, 분석기가 근거를 대지 않음");
  });

  it("R140: a line from an owner to its group without a link says that the analyzer gave no evidence", () => {
    const flow = flowGraph({ steps: [step(1, "r", { name: "a" }), group(2, 1, "필터")], entries: [entry(1, "main")] });
    expect(nameOf(flow, "1>2")).toBe("확인 안 된 연결: a에서 필터(으)로. 분석기가 근거를 대지 않음");
  });

  it("R149: the mark is a 24px button with its middle on the point, pressed when its link is selected", () => {
    const wire = { id: "3>4", from: 3, to: 4, links: [4], confirmed: false };
    const mark = (selected: boolean) => button(renderToStaticMarkup(<WireMark wire={wire} at={[300, 72]} name="확인 안 된 연결: <a>에서 b(으)로. 이유" selected={selected} onSelect={NONE} />), "wire:3&gt;4");
    const { tag, content, label } = mark(false);
    expect(tag).toContain('type="button"');
    expect(tag).toMatch(/class="[^"]*\bnopan\b/);
    expect(tag).toContain('style="width:24px;height:24px;transform:translate(288px, 60px)"');
    expect(tag).toContain('aria-pressed="false"');
    expect(mark(true).tag).toContain('aria-pressed="true"');
    expect(content).toContain("icon-question");
    expect(label).toBe("확인 안 된 연결: &lt;a&gt;에서 b(으)로. 이유");
  });
});
