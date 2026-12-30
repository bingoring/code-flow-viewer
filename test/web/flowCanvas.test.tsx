import { describe, it, expect } from "vitest";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { stepNodes, wireEdges } from "../../src/web/flow/FlowCanvas";
import { FlowEdge, Tones, Wire, wirePath } from "../../src/web/flow/FlowEdge";
import { CARD_W, cardHeight, layoutFlow, PORT_Y, type FlowLayout } from "../../src/web/flow/layout";
import { buildFlowModel, layoutOf as partsLayout, visibleFlow, type FlowModel } from "../../src/web/flow/model";
import { JumpButtons, jumpsOf, PartTitle } from "../../src/web/flow/PartHeads";
import type { Tone } from "../../src/web/flow/tones";
import { child, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";
import { textOf } from "../helpers/html";

const layoutOf = (model: FlowModel, open = false): FlowLayout => {
  const { cards, wires } = visibleFlow(model, { showOther: false, showDetached: false });
  return layoutFlow(model.lanes, cards.map((c) => ({ id: c.id, lane: c.lane, scope: c.scope, height: cardHeight(c.children.length, open) })), wires);
};

describe("R164: nodes", () => {
  const model = buildFlowModel(shopGraph(), null);
  const layout = layoutOf(model, true);
  const nodes = stepNodes(model, layout);

  it("R164: the drawn cards in visit order, which is the order of Tab", () => {
    expect(nodes.map((n) => n.id)).toEqual(["1", "2", "3", "4", "8", "9", "10", "11", "12", "13"]);
  });

  it("R169: place, size and handles come from the layout, so nothing is measured before it is drawn", () => {
    for (const n of nodes) {
      const { x, y, width, height } = layout.boxes.get(Number(n.id))!;
      expect([n.position, n.width, n.height]).toEqual([{ x, y }, width, height]);
      expect(n.handles!.map((h) => [h.type, h.x, h.y])).toEqual([["target", 0, PORT_Y], ["source", CARD_W, PORT_Y]]);
    }
  });

  it("R165: the library's English role description is taken off", () => {
    for (const n of nodes) expect(n.domAttributes).toStrictEqual({ "aria-roledescription": undefined });
  });
});

describe("R438, R446: the nodes of a flow of several parts", () => {
  const nightly = { kind: "schedule", name: "매일 새벽 예약 실행", line: null } as const;
  const flow = flowGraph({
    steps: [step(1), step(2, "r", { kind: "endpoint", name: "GET /a" }), step(3), step(4)],
    links: [link(1, 4), link(3, 4)],
    entries: [entry(1, "other", nightly), entry(2, "other"), entry(3, "other")],
  });
  const model = buildFlowModel(flow, null);
  const layout = partsLayout(model, { openGroups: new Set(), showOther: false, showDetached: false });
  const nodes = stepNodes(model, layout);

  it("R438: part by part, a trigger in front of its step", () => {
    expect(nodes.map((n) => n.id)).toEqual(["-1", "1", "4", "3", "2"]);
  });

  it("R446: only the first card of a part has the words about it, which is the trigger where there is one", () => {
    expect(nodes.map((n) => n.data.intro)).toEqual(["매일 새벽 예약 실행 외 1곳에서 시작하는 묶음, ", undefined, undefined, undefined, "GET /a에서 시작하는 묶음, "]);
    const shop = buildFlowModel(shopGraph(), null);
    expect(stepNodes(shop, layoutOf(shop)).every((n) => n.data.intro === undefined)).toBe(true);
  });

  it("R438, R446: a filter in a group that is an entry with a trigger: the trigger comes first and has the words", () => {
    const flow = flowGraph({ steps: [step(1), group(2, 1), child(3, 2, 0), step(4), step(5)], links: [link(3, 5)], entries: [entry(3, "other", nightly), entry(4, "other")] });
    const model = buildFlowModel(flow, null);
    const nodes = stepNodes(model, partsLayout(model, { openGroups: new Set(), showOther: false, showDetached: false }));
    expect(nodes.map((n) => [n.id, n.data.intro])).toEqual([["-3", "매일 새벽 예약 실행에서 시작하는 묶음, "], ["2", undefined], ["5", undefined], ["1", undefined], ["4", "f4에서 시작하는 묶음, "]]);
  });

  it("R439: a title: the name of a step is set as code and has its kind, that of a trigger has neither", () => {
    const draw = (i: number) => renderToStaticMarkup(<PartTitle title={layout.parts[i]!.title} />);
    expect([textOf(draw(0)), textOf(draw(1))]).toEqual(["시작 매일 새벽 예약 실행 외 1곳", "시작 GET /a 엔드포인트"]);
    expect([draw(0), draw(1)].map((html) => html.includes("is-code"))).toEqual([false, true]);
    expect(textOf(renderToStaticMarkup(<PartTitle title={null} />))).toBe("시작점에서 이어지지 않는 단계");
  });

  it("R443, R444, R446: a button for each part out of sight, the one above first, with the whole title in its name", () => {
    const draw = (above: number | null, below: number | null) => renderToStaticMarkup(<JumpButtons parts={layout.parts} above={above} below={below} onShow={() => {}} />);
    const names = (html: string) => [...html.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);
    expect(names(draw(0, 1))).toEqual(["위 묶음으로 가기: 시작 매일 새벽 예약 실행 외 1곳", "아래 묶음으로 가기: 시작 GET /a 엔드포인트"]);
    expect(names(draw(null, 1))).toEqual(["아래 묶음으로 가기: 시작 GET /a 엔드포인트"]);
    expect(draw(null, null)).toBe("");
  });

  it("R444: the button with the focus stays when no part is out of sight on its side any more, and leads where it led last", () => {
    const [up, down] = [{ side: "above", index: 0 }, { side: "below", index: 2 }] as const;
    expect(jumpsOf({ above: null, below: null }, down, 3)).toEqual([down]);
    expect(jumpsOf({ above: 0, below: null }, down, 3)).toEqual([up, down]);
    // As long as there is one the button leads to that, and the button without the focus goes.
    expect(jumpsOf({ above: null, below: 1 }, down, 3)).toEqual([{ side: "below", index: 1 }]);
    expect(jumpsOf({ above: null, below: null }, null, 3)).toEqual([]);
    // A toggle has taken its part away.
    expect(jumpsOf({ above: null, below: null }, down, 2)).toEqual([]);
  });
});

describe("R147: edges", () => {
  it("R147: confirmed lines first, unconfirmed ones after them, each group in layout order", () => {
    const flow = flowGraph({
      steps: [step(1, "L1"), step(2, "L0"), step(3, "L0"), step(4, "L1")],
      links: [link(1, 4, "string_missing"), link(1, 2), link(1, 3), link(3, 4)],
      entries: [entry(1, "main")],
    });
    const edges = wireEdges(layoutOf(buildFlowModel(flow, null)));
    expect(edges.map((e) => e.id)).toEqual(["1>2", "1>3", "3>4", "1>4"]);
    expect(edges.map((e) => [e.source, e.target, e.data!.confirmed])).toEqual([["1", "2", true], ["1", "3", true], ["3", "4", true], ["1", "4", false]]);
  });

  it("R165: lines are hidden from assistive technology and have none of the library's English names", () => {
    for (const e of wireEdges(layoutOf(buildFlowModel(shopGraph(), null)))) {
      expect(e.domAttributes).toStrictEqual({ "aria-hidden": true, "aria-label": undefined, "aria-roledescription": undefined });
    }
  });

  it("R147: a line runs through the points of its route with round corners and ends in an arrow tip at the card", () => {
    expect(wirePath([[0, 32], [48, 32]])).toEqual({ line: "M0,32L41,32", tip: "M40,27L47,32L40,37z" });
    expect(wirePath([[0, 0], [20, 0], [20, 60], [48, 60]]).line).toBe("M0,0L12,0Q20,0 20,8L20,52Q20,60 28,60L41,60");
    // Down into a card, and up into one from below (a line that goes back).
    expect(wirePath([[36, 0], [36, 100]])).toEqual({ line: "M36,0L36,93", tip: "M31,92L36,99L41,92z" });
    expect(wirePath([[36, 100], [36, 0]])).toEqual({ line: "M36,100L36,7", tip: "M41,8L36,1L31,8z" });
  });

  it("R264: the class names tell which side of the selection a line is on and whether it is beyond the next step", () => {
    const classOf = (confirmed: boolean, tone?: Tone): string =>
      /<g class="([^"]*)"/.exec(renderToStaticMarkup(<Wire points={[[0, 0], [48, 0]]} confirmed={confirmed} tone={tone} />))![1]!;
    expect(classOf(true)).toBe("wire");
    expect(classOf(true, { side: "in", near: true })).toBe("wire is-in");
    expect(classOf(true, { side: "out", near: false })).toBe("wire is-out is-far");
    expect(classOf(false, { side: "in", near: true })).toBe("wire is-unsure is-in");
  });

  it("R265: an edge takes how it stands out from the context, by its id, and not from its own data", () => {
    const [edge] = wireEdges(layoutOf(buildFlowModel(flowGraph({ steps: [step(1), step(2)], links: [link(1, 2)], entries: [entry(1, "main")] }), null)));
    const draw = (id: string): string =>
      renderToStaticMarkup(<Tones value={new Map([[id, { side: "out", near: true }]])}><FlowEdge {...(edge as unknown as ComponentProps<typeof FlowEdge>)} /></Tones>);
    expect(draw("1>2")).toContain('class="wire is-out"');
    expect(draw("1>3")).toContain('class="wire"');
  });

  it("R147: corners closer than two radii share the room between them", () => {
    expect(wirePath([[0, 0], [20, 0], [20, 6], [48, 6]]).line).toBe("M0,0L17,0Q20,0 20,3L20,3Q20,6 23,6L41,6");
  });
});
