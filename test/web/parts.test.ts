// The parts of a flow that no line connects (2-13 R431~R437).
import { describe, it, expect } from "vitest";
import type { Trigger } from "../../src/shared/api";
import { CARD_H, COL_W, LANE_GAP, LANE_TOP, layoutFlow, markPoint, OUTSIDE_LANE, type FlowLayout } from "../../src/web/flow/layout";
import { buildFlowModel, layoutOf, triggerWire, visibleFlow, type FlowModel } from "../../src/web/flow/model";
import { MARGIN, revealViewport } from "../../src/web/flow/camera";
import { broughtIn, cardsInOrder, edgeParts, headRect, headRoom, PART_GAP, PART_HEAD, partIntro, partView, showClear, titleHeight, titleText, UNDER_BUTTON } from "../../src/web/flow/parts";
import { child, entry, flowGraph, group, link, shopGraph, step, type FlowParts } from "../helpers/flowGraph";

const NONE = new Set<number>();
const CLOSED = { openGroups: NONE, showOther: false, showDetached: false };
const SETTINGS = [[false, false], [true, false], [false, true], [true, true]].map(([showOther, showDetached]) => ({ openGroups: NONE, showOther: showOther!, showDetached: showDetached! }));
const nightly: Trigger = { kind: "schedule", name: "매일 새벽 예약 실행", line: null };

const modelOf = (parts: FlowParts): FlowModel => buildFlowModel(flowGraph(parts), null);
const laidOut = (parts: FlowParts, show: typeof CLOSED = CLOSED): FlowLayout => layoutOf(modelOf(parts), show);
/** Per part: the cards in their order, the title with the number of further entries, and the first card. */
const summary = (l: FlowLayout) => l.parts.map((p) => [p.cards, p.title && `${p.title.name}${p.title.more > 0 ? ` +${p.title.more}` : ""}`, p.first]);

/** 1 > 2 and 3 > 4, both shown at once: without a main entry nothing is hidden. */
const TWO: FlowParts = { steps: [step(1, "a"), step(2, "a"), step(3, "b"), step(4, "b")], links: [link(1, 2), link(3, 4)], entries: [entry(1, "other"), entry(3, "other")] };

describe("R431, R433: what makes up a part", () => {
  it("R431: cards that no line connects are two parts, in the order of their entries", () => {
    expect(summary(laidOut(TWO))).toEqual([[[1, 2], "f1", "card:1"], [[3, 4], "f3", "card:3"]]);
    expect(summary(laidOut({ ...TWO, entries: TWO.entries!.toReversed() }))).toEqual([[[3, 4], "f3", "card:3"], [[1, 2], "f1", "card:1"]]);
    const three = laidOut({ steps: [...TWO.steps!, step(5, "a")], links: TWO.links!, entries: [...TWO.entries!, entry(5, "other")] });
    expect(three.parts.map((p) => p.cards)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("R431: the direction, the verdict and the repo of a line do not matter", () => {
    for (const l of [link(4, 2), link(2, 3, "string_missing"), link(3, 2, null, "boundary")]) expect(laidOut({ ...TWO, links: [...TWO.links!, l] }).parts, `${l.fromStepId}>${l.toStepId}`).toEqual([]);
  });

  it("R431, R438: a group is in the part of its owner, also when only a child of it is an entry, and the part begins with that group", () => {
    const flow = (trigger?: Trigger): FlowParts => ({ steps: [step(1), group(2, 1), child(3, 2, 0), step(4), step(5)], links: [link(3, 5)], entries: [entry(3, "other", trigger), entry(4, "other")] });
    // The visit order has the step after the child first.
    expect(modelOf(flow()).cards.map((c) => c.id)).toEqual([5, 4, 1, 2]);
    expect(summary(laidOut(flow()))).toEqual([[[2, 5, 1], "f3", "card:2"], [[4], "f4", "card:4"]]);
    expect(summary(laidOut(flow(nightly)))).toEqual([[[2, 5, 1], "매일 새벽 예약 실행", "trigger:3"], [[4], "f4", "card:4"]]);
    // Two of its children are entries, and only the second one has a trigger: that is drawn first.
    const both = laidOut({ steps: [step(1), group(2, 1), child(3, 2, 0), child(4, 2, 1), step(9)], entries: [entry(3, "other"), entry(4, "other", nightly), entry(9, "other")] });
    expect(summary(both)).toEqual([[[2, 1], "f3 +1", "trigger:4"], [[9], "f9", "card:9"]]);
  });

  it("R431, R432: a path that shares a step with another is in the same part, and its entry counts in the title", () => {
    expect(laidOut({ ...TWO, links: [...TWO.links!, link(1, 4)] }).parts).toEqual([]);
    // A third entry in the second part.
    const flow = { steps: [...TWO.steps!, step(5, "b")], links: [...TWO.links!, link(5, 4)], entries: [...TWO.entries!, entry(5, "other")] };
    expect(summary(laidOut(flow))).toEqual([[[1, 2], "f1", "card:1"], [[3, 4, 5], "f3 +1", "card:3"]]);
  });

  it("R433: the cards of the entries A, B and C with A and C in one part come part by part", () => {
    const flow = { steps: [step(1), step(2), step(3), step(4)], links: [link(1, 4), link(3, 4)], entries: [entry(1, "other"), entry(2, "other"), entry(3, "other")] };
    expect(modelOf(flow).cards.map((c) => c.id)).toEqual([1, 4, 2, 3]);
    expect(laidOut(flow).parts.map((p) => p.cards)).toEqual([[1, 4, 3], [2]]);
  });

  it("R433: what no entry leads to is one part, the last, in the order of the cards", () => {
    const flow = { steps: [step(9), step(1), step(2), step(8), step(7)], links: [link(1, 2), link(8, 7)], entries: [entry(1, "main")] };
    const open = laidOut(flow, { ...CLOSED, showDetached: true });
    expect(summary(open)).toEqual([[[1, 2], "f1", "card:1"], [[9, 8, 7], null, "card:9"]]);
    expect(laidOut(flow).parts).toEqual([]);
    // Nothing but such cards is a flow in one piece.
    expect(laidOut({ steps: [step(1), step(2)] }, { ...CLOSED, showDetached: true }).parts).toEqual([]);
  });

  it("R431: a step without an entry that leads into the main path belongs to that", () => {
    const flow = { steps: [step(1), step(2), step(3)], links: [link(1, 2), link(3, 2)], entries: [entry(1, "main")] };
    expect(laidOut(flow, { ...CLOSED, showDetached: true }).parts).toEqual([]);
  });

  it("R431: two parts that only their triggers tell apart: each has its own, and starts with it", () => {
    const at = laidOut({ steps: [step(1), step(2)], entries: [entry(1, "other", nightly), entry(2, "other", { ...nightly, name: "결제사 알림" })] });
    expect(summary(at)).toEqual([[[1], "매일 새벽 예약 실행", "trigger:1"], [[2], "결제사 알림", "trigger:2"]]);
    expect(at.parts.map((p) => p.title!.kind)).toEqual([null, null]);
    expect(at.lanes.map((l) => [l.key, l.part])).toEqual([[OUTSIDE_LANE, 0], ["r", 0], [OUTSIDE_LANE, 1], ["r", 1]]);
  });
});

describe("R432: the entries of the model", () => {
  it("R432: the main one first, then in the stored order, each with its card, its scope and its name", () => {
    const flow = { steps: [step(1), group(2, 1), child(3, 2, 0, "r", { kind: "filter", name: "requireUser" }), step(4, "r", { kind: "endpoint", name: "GET /a" }), step(5)], entries: [entry(3, "other"), entry(5, "other", nightly), entry(4, "main")] };
    expect(modelOf(flow).entries).toEqual([
      { stepId: 4, cardId: 4, scope: "main", title: { name: "GET /a", kind: "endpoint" } },
      { stepId: 3, cardId: 2, scope: "other", title: { name: "requireUser", kind: "filter" } },
      { stepId: 5, cardId: 5, scope: "other", title: { name: "매일 새벽 예약 실행", kind: null } },
    ]);
    expect(modelOf(TWO).entries.map((e) => e.scope)).toEqual(["main", "main"]);
  });

  it("R432: a hidden entry counts neither in the title nor in the order", () => {
    // Entry 3 comes into the main path, so its part has two entries once it shows.
    const flow = { steps: [step(1), step(2), step(3), step(4)], links: [link(1, 2), link(3, 2)], entries: [entry(4, "other"), entry(3, "other"), entry(1, "main")] };
    expect(laidOut(flow).parts).toEqual([]);
    expect(summary(laidOut(flow, { ...CLOSED, showOther: true }))).toEqual([[[1, 2, 3], "f1 +1", "card:1"], [[4], "f4", "card:4"]]);
  });
});

describe("R434: a flow in one piece", () => {
  it("R434: is laid out as one flow: no titles, no room for them", () => {
    const model = buildFlowModel(shopGraph(), null);
    for (const show of SETTINGS) {
      const { cards, wires, triggers } = visibleFlow(model, show);
      const whole = layoutFlow([OUTSIDE_LANE, ...model.lanes], cards.map((c) => ({ id: c.id, lane: c.lane, scope: c.scope, height: CARD_H })), [...triggers.map(triggerWire), ...wires]);
      expect(layoutOf(model, show)).toEqual(whole);
      expect([whole.parts, whole.bounds.y]).toEqual([[], 0]);
    }
  });
});

describe("R435~R437: the parts below one another", () => {
  it("R435, R437: a title's room above each part, a gap between them, and bounds from the first title to the last lane", () => {
    const { parts, lanes, boxes, bounds } = laidOut(TWO);
    const height = lanes[0]!.height;
    expect(parts.map((p) => p.y)).toEqual([-PART_HEAD, height + PART_GAP]);
    expect(lanes.map((l) => l.y)).toEqual([0, height + PART_GAP + PART_HEAD]);
    expect([1, 2, 3, 4].map((id) => [boxes.get(id)!.x, boxes.get(id)!.y])).toEqual([[0, LANE_TOP], [COL_W, LANE_TOP], [0, lanes[1]!.y + LANE_TOP], [COL_W, lanes[1]!.y + LANE_TOP]]);
    expect(bounds).toEqual({ x: 0, y: -PART_HEAD, width: COL_W + 184, height: PART_HEAD + height + PART_GAP + PART_HEAD + height });
    // The parts are farther apart than two lanes of one part.
    expect(PART_GAP + PART_HEAD).toBeGreaterThan(5 * LANE_GAP);
  });

  it("R435, R436: two parts with the same repo have a lane of it each, in the order of their own cards", () => {
    const flow = { steps: [step(1, "a"), step(2, "b"), step(3, "b"), step(4, "a")], links: [link(1, 2), link(3, 4)], entries: [entry(1, "other"), entry(3, "other")] };
    const { lanes, boxes } = laidOut(flow);
    expect(lanes.map((l) => [l.part, l.key])).toEqual([[0, "a"], [0, "b"], [1, "b"], [1, "a"]]);
    expect(lanes.every((l, i) => i === 0 || l.y >= lanes[i - 1]!.y + lanes[i - 1]!.height + LANE_GAP)).toBe(true);
    expect(boxes.get(3)!.y).toBeLessThan(boxes.get(4)!.y);
  });

  it("R435: a part of another path alone is laid out as a main path of the same cards", () => {
    const own = [step(5, "b"), step(6, "b"), step(7, "c"), step(8, "b")];
    const links = [link(5, 6), link(5, 8, "string_missing"), link(6, 7, null, "boundary"), link(8, 5)];
    const alone = laidOut({ steps: own, links, entries: [entry(5, "main")] });
    const { parts, boxes, routes } = laidOut({ steps: [step(1, "a"), ...own], links, entries: [entry(1, "main"), entry(5, "other")] }, { ...CLOSED, showOther: true });
    const down = parts[1]!.y + PART_HEAD;
    for (const [id, box] of alone.boxes) expect(boxes.get(id), `card ${id}`).toEqual({ ...box, y: box.y + down });
    expect(routes).toEqual(alone.routes.map((r) => ({ ...r, points: r.points.map(([x, y]) => [x, y + down]) })));
  });

  it("R437: a line back that runs left of or below the cards is inside the bounds", () => {
    const { bounds, routes, lanes } = laidOut({ ...TWO, links: [...TWO.links!, link(4, 3)] });
    expect(routes.filter((r) => r.kind === "back")).toHaveLength(1);
    for (const [x, y] of routes.flatMap((r) => r.points)) {
      expect(x >= bounds.x && x <= bounds.x + bounds.width).toBe(true);
      expect(y >= bounds.y && y <= bounds.y + bounds.height).toBe(true);
    }
    expect(bounds.y + bounds.height).toBe(lanes.at(-1)!.y + lanes.at(-1)!.height);
  });

  it("R390: the 「?」 of a line in the second part lies on that line", () => {
    const at = laidOut({ ...TWO, links: [link(1, 2), link(3, 4, "string_missing")] });
    const route = at.routes.find((r) => r.from === 3)!;
    const [x, y] = markPoint(at, route);
    const [[x1, y1], [x2, y2]] = [route.points[0]!, route.points.at(-1)!];
    expect([y1, y2]).toEqual([y, y]);
    expect(x > x1 && x < x2).toBe(true);
  });

  it("R435, R389: a toggle that brings in another part moves no card of the main path, neither sideways nor down", () => {
    // 2 > 3 > 4 > 2 go round over two lanes, and so do 12 > 13 > 14 > 12 with more lines in the same gap.
    const ring = (n: number, back: number[]) => [link(n, n + 1), link(n + 1, n + 2), link(n + 2, n + 3), ...back.map((from) => link(n + from, n + 1))];
    const steps = (n: number, lane: string) => [step(n, lane), step(n + 1, lane), step(n + 2, `${lane}2`), step(n + 3, `${lane}2`)];
    const model = modelOf({
      steps: [...steps(1, "a"), ...steps(11, "b"), step(21, "a")],
      links: [...ring(1, [3]), ...ring(11, [2, 3]), link(11, 13)],
      entries: [entry(1, "main"), entry(11, "other")],
    });
    const layouts = SETTINGS.map((show) => layoutOf(model, show));
    expect(layouts.map((l) => l.parts.length)).toEqual([0, 2, 2, 3]);
    expect(layouts[0]!.routes.some((r) => r.kind === "back")).toBe(true);
    for (const l of layouts) for (const id of [1, 2, 3, 4]) expect(l.boxes.get(id), `card ${id}`).toEqual(layouts[0]!.boxes.get(id));
  });
});

describe("R435: steps that no entry leads to and that lead into two parts", () => {
  it("R435: they make one part of the two, so the cards of the main path may move then", () => {
    const model = modelOf({
      steps: [step(1, "a"), step(2, "b"), step(3, "a"), step(4, "a"), step(9, "c")],
      links: [link(1, 2), link(3, 4), link(9, 2), link(9, 4)],
      entries: [entry(1, "main"), entry(3, "other")],
    });
    const layouts = SETTINGS.map((show) => layoutOf(model, show));
    expect(layouts.map((l) => l.parts.length)).toEqual([0, 2, 0, 0]);
    expect(layouts.map((l) => l.boxes.get(2)!.y === layouts[0]!.boxes.get(2)!.y)).toEqual([true, true, true, false]);
  });
});

describe("R445: what a toggle has brought in", () => {
  // 1 > 2 is the main path. 3 leads into it, 5 > 6 is a part of its own, and nothing leads to 9.
  const model = modelOf({
    steps: [step(1), step(2), step(3), step(5), step(6), step(9)],
    links: [link(1, 2), link(3, 2), link(5, 6)],
    entries: [entry(1, "main"), entry(3, "other"), entry(5, "other")],
  });
  const [none, other, detached, both] = SETTINGS.map((show) => layoutOf(model, show));

  it("R445: the first card of the new part with its title, also when another new card comes before it", () => {
    expect(other!.parts.map((p) => p.cards)).toEqual([[1, 2, 3], [5, 6]]);
    expect(broughtIn(model, other!, none!)).toEqual({ cardId: 5, part: 1 });
    expect(broughtIn(model, detached!, none!)).toEqual({ cardId: 9, part: 1 });
    expect(broughtIn(model, both!, other!)).toEqual({ cardId: 9, part: 2 });
  });

  it("R445: without a new part the first new card, and nothing when no card is new", () => {
    const joined = modelOf({ steps: [step(1), step(2), step(3)], links: [link(1, 2), link(3, 2)], entries: [entry(1, "main"), entry(3, "other")] });
    const [closed, open] = [false, true].map((showOther) => layoutOf(joined, { ...CLOSED, showOther }));
    expect(broughtIn(joined, open!, closed!)).toEqual({ cardId: 3, part: -1 });
    expect(broughtIn(joined, closed!, open!)).toBeNull();
    expect(broughtIn(model, other!, both!)).toBeNull();
  });
});

describe("R438: the order of the cards", () => {
  it("R438: part by part, and in a flow in one piece the drawn cards in visit order", () => {
    const flow = { steps: [step(1), step(2), step(3), step(4)], links: [link(1, 4), link(3, 4)], entries: [entry(1, "other"), entry(2, "other"), entry(3, "other")] };
    const model = modelOf(flow);
    expect(cardsInOrder(model, layoutOf(model, CLOSED)).map((c) => c.id)).toEqual([1, 4, 3, 2]);
    const shop = buildFlowModel(shopGraph(), null);
    expect(cardsInOrder(shop, layoutOf(shop, CLOSED)).map((c) => c.id)).toEqual([1, 2, 3, 4, 8, 9, 10, 11, 12, 13]);
  });
});

describe("R443: what is shown keeps clear of the buttons at the edges", () => {
  // Titles at -48, 200 and 500, and a "?" of 24px.
  const parts = [-48, 200, 500].map((y, i) => ({ y, cards: [i + 1], title: null, first: `card:${i + 1}` }));
  const size = { width: 1440, height: 300 };
  const mark = (y: number) => ({ x: 100, y, width: 24, height: 24 });
  const topOf = (y: number, now: number, of = parts) => y + showClear(of, mark(y), { x: 0, y: now, zoom: 1 }, size).y;

  it("R443: at the lower and at the upper edge, where there is a button", () => {
    expect(topOf(320, 0)).toBe(size.height - UNDER_BUTTON - 24);
    expect(topOf(320, -330)).toBe(UNDER_BUTTON);
  });

  it("R443: without a button at that edge, and in a flow in one piece, the margin is enough", () => {
    expect(topOf(20, -330)).toBe(MARGIN);
    expect(topOf(900, 0)).toBe(size.height - MARGIN - 24);
    expect([topOf(320, 0, []), topOf(320, -330, [])]).toEqual([size.height - MARGIN - 24, MARGIN]);
  });

  it("R442, R443: with the title of its part it makes room only until that title is at its place", () => {
    const headAt = (y: number, now: number) => {
      const to = showClear(parts, mark(y), { x: 0, y: now, zoom: 1 }, size, 1);
      return [200 + to.y, y + 24 + to.y];
    };
    // The title at 200 and the lower end of the "?": all of the room, a part of it, none of it, and a title that is over its place already.
    expect(headAt(320, -90)).toEqual([size.height - UNDER_BUTTON - 144, size.height - UNDER_BUTTON]);
    expect(headAt(430, -178)).toEqual([8, 262]);
    expect(headAt(444, -192)).toEqual([8, 276]);
    expect(headAt(460, -208)).toEqual([-8, 276]);
  });

  it("R443: it always makes room for the button above, which brings the title nearer to its place", () => {
    const to = showClear(parts, mark(320), { x: 0, y: -330, zoom: 1 }, size, 1);
    expect([320 + to.y, 200 + to.y]).toEqual([UNDER_BUTTON, UNDER_BUTTON - 120]);
  });
});

describe("R439, R446: the words of a title", () => {
  const titles = [
    { name: "매일 새벽 예약 실행", kind: null, more: 0 },
    { name: "GET /reports/daily/:day", kind: "endpoint", more: 0 },
    { name: "GET /a", kind: "endpoint", more: 2 },
    null,
  ] as const;

  it("R439: the start, the name, the kind of a step and the number of further entries", () => {
    expect(titles.map(titleText)).toEqual(["시작 매일 새벽 예약 실행", "시작 GET /reports/daily/:day 엔드포인트", "시작 GET /a 엔드포인트 외 2곳", "시작점에서 이어지지 않는 단계"]);
  });

  it("R446: what the name of the first card begins with", () => {
    expect(titles.map(partIntro)).toEqual(["매일 새벽 예약 실행에서 시작하는 묶음, ", "GET /reports/daily/:day에서 시작하는 묶음, ", "GET /a 외 2곳에서 시작하는 묶음, ", "시작점에서 이어지지 않는 단계, "]);
  });
});

describe("R442, R443: the parts out of sight", () => {
  // Titles at -48, 200 and 500.
  const parts = [-48, 200, 500].map((y, i) => ({ y, cards: [i + 1], title: null, first: `card:${i + 1}` }));
  const wide = { width: 1440, height: 400 };
  const at = (y: number, zoom = 1, size = wide) => edgeParts(parts, { x: 0, y, zoom }, size);

  it("R443: below: the first title that begins in the last 40px or under them", () => {
    expect(at(56)).toEqual({ above: null, below: 2 });
    expect([at(160), at(161)].map((e) => e.below)).toEqual([2, 1]);
  });

  it("R443: above: the last part whose next title has come within 32px of its place at the top", () => {
    expect([at(-160), at(-161)].map((e) => e.above)).toEqual([null, 0]);
    expect(at(8 - 200)).toEqual({ above: 0, below: null });
    expect(at(8 - 500)).toEqual({ above: 1, below: null });
    expect(at(-5000)).toEqual({ above: 1, below: null });
  });

  it("R443: above: no button to a part whose own title is at its place or below it, and one to a part whose title is over it", () => {
    // At 30% a part is so low that the title below it is near the top as well.
    const narrow = { width: 390, height: 400 };
    const near = [-48, 164, 376].map((y, i) => ({ ...parts[i]!, y }));
    const above = (y: number, size: { width: number; height: number }) => edgeParts(near, { x: 0, y, zoom: 0.3 }, size).above;
    // The title of the first part 8px from the top, then 1px higher.
    expect([above(36, narrow), above(35, narrow), above(36, wide)]).toEqual([null, 0, null]);
    // The one of the second part at its place, and higher, where the title below it has come near as well.
    const second = (to: number) => to + titleHeight(0.3) - (164 + PART_HEAD) * 0.3;
    expect([above(second(52), narrow), above(second(20), narrow), above(second(8), wide)]).toEqual([0, 1, 0]);
  });

  it("R443: a canvas without a size has no buttons", () => {
    expect([at(56, 1, { width: 0, height: 400 }), at(56, 1, { width: 1440, height: 0 })]).toEqual([{ above: null, below: null }, { above: null, below: null }]);
  });

  it("R442: the title of a part that is not the first keeps clear of the button above it on a narrow canvas", () => {
    expect([[0, 390], [1, 390], [1, 639], [1, 640], [1, 1440]].map(([i, w]) => headRoom(i!, w!))).toEqual([8, 52, 52, 8, 8]);
    expect(at(52 - 200, 1, { width: 390, height: 400 }).above).toBe(0);
  });

  for (const width of [390, 1440]) for (const zoom of [0.15, 0.7, 1, 1.5]) {
    it(`R442, R443: going to a part at ${width}px and ${zoom * 100}% puts its title at its place, and to it and its card leads no button`, () => {
      const size = { width, height: 700 };
      const box = { x: 2000, y: 588, width: 184, height: 64 };
      const now = { x: 24, y: 24, zoom };
      const to = partView(parts, 2, box, now, size);
      expect((parts[2]!.y + PART_HEAD) * zoom + to.y - titleHeight(zoom)).toBeCloseTo(headRoom(2, width), 9);
      expect([to.zoom, to.x]).toEqual([zoom, revealViewport(box, { ...now, y: to.y }, size)?.x ?? 24]);
      expect(edgeParts(parts, to, size)).toEqual({ above: 1, below: null });
    });

    it(`R442, R443: going to a part at ${width}px and ${zoom * 100}% keeps its title at its place however low the canvas is, as long as the card fits below it`, () => {
      const box = { x: 0, y: 588, width: 184, height: 64 };
      const [head, bottom] = [(parts[1]!.y + PART_HEAD) * zoom - titleHeight(zoom), (box.y - 300 + box.height) * zoom];
      for (let height = 160; height <= 420; height += 20) {
        const to = partView(parts, 1, { ...box, y: box.y - 300 }, { x: 24, y: 24, zoom }, { width, height });
        expect(head + to.y, `${height}px`).toBeCloseTo(Math.min(headRoom(1, width), height - MARGIN - (bottom - head)), 9);
      }
    });

    it(`R443: at ${width}px and ${zoom * 100}% a canvas too low for the title and the first card shows the card`, () => {
      // A lane of triggers of other entries lies above the card, so it is far below the title.
      const size = { width, height: 200 };
      const box = { x: 0, y: 700, width: 184, height: 64 };
      const to = partView(parts, 2, box, { x: 24, y: 24, zoom }, size);
      const [top, bottom] = [box.y * zoom + to.y, (box.y + box.height) * zoom + to.y];
      expect([top >= MARGIN - 1e-9, bottom <= size.height - MARGIN + 1e-9]).toEqual([true, true]);
    });

    it(`R441, R445: at ${width}px and ${zoom * 100}% the box of a title brings it to its place and moves nothing sideways that the card does not`, () => {
      const size = { width, height: 700 };
      const beside = { x: 100, y: 588, width: 184, height: 64 };
      const now = { x: MARGIN, y: -3000, zoom };
      const rect = headRect(parts, 2, beside, zoom, size);
      expect(rect.height).toBeGreaterThan(0);
      const to = revealViewport(rect, now, size)!;
      expect(to.x).toBe(revealViewport(beside, now, size)?.x ?? MARGIN);
      expect((parts[2]!.y + PART_HEAD) * zoom + to.y - titleHeight(zoom)).toBeCloseTo(headRoom(2, width), 9);
    });
  }
});
