// What starts a flow from outside the code, all the way through the screen (2-9 R281~R285, R263).
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { FlowGraph, Trigger } from "../../src/shared/api";
import type { DetailPanelProps } from "../../src/web/flow/DetailPanel";
import { stepNodes, wireEdges } from "../../src/web/flow/FlowCanvas";
import { Wire } from "../../src/web/flow/FlowEdge";
import type { Selection } from "../../src/web/flow/FlowScreen";
import { focusMove } from "../../src/web/flow/focus";
import { CARD_H, CARD_W, COL_W, DROP_OUTSIDE_X, DROP_X, LANE_TOP, layoutFlow, OUTSIDE_LANE } from "../../src/web/flow/layout";
import { buildFlowModel, isFlowFile, layoutOf, visibleFlow } from "../../src/web/flow/model";
import { hidesSelected, initialScreen, screenReducer, type ScreenState } from "../../src/web/flow/screenState";
import { tonesOf } from "../../src/web/flow/tones";
import { TriggerCard } from "../../src/web/flow/TriggerCard";
import { firstView, focusTarget, selectionBox, viewAfterResize } from "../../src/web/flow/useCamera";
import { child, entry, flowGraph, group, link, step } from "../helpers/flowGraph";
import { textOf } from "../helpers/html";
import { buttons, codeNames, drawContent, headings, section } from "./drawPanel";

const nightly: Trigger = { kind: "schedule", name: "매일 새벽 예약 실행", line: { repoKey: "night", path: "src/jobs.ts", line: 5 } };
const hook: Trigger = { kind: "event", name: "결제사 알림", line: null };
const CLOSED = { openGroups: new Set<number>(), showOther: false, showDetached: false };
const OTHERS = { ...CLOSED, showOther: true };

/** 1 -> 2 -> 3 is started by `nightly`; 4 -> 3 is another path, started by `hook`. Step 5 is behind both. */
const flow = flowGraph({
  steps: [step(1, "night"), step(2, "night"), step(3, "api"), step(4, "api"), step(5, "api")],
  links: [link(1, 2), link(2, 3), link(4, 3), link(3, 5)],
  entries: [entry(1, "main", nightly), entry(4, "other", hook)],
});
const model = buildFlowModel(flow, null);
const without = (f: FlowGraph): FlowGraph => ({ ...f, entries: f.entries.map((e) => ({ ...e, trigger: null })) });

describe("R281: the lane outside the code", () => {
  it("R281: a trigger has its own id, the card of its step and the scope of its entry", () => {
    expect(model.triggers).toEqual([
      { id: -1, stepId: 1, cardId: 1, scope: "main", trigger: nightly },
      { id: -4, stepId: 4, cardId: 4, scope: "other", trigger: hook },
    ]);
    const inGroup = flowGraph({ steps: [step(1), group(2, 1), child(3, 2, 0)], entries: [entry(3, "main", hook)] });
    expect(buildFlowModel(inGroup, null).triggers).toMatchObject([{ id: -3, stepId: 3, cardId: 2 }]);
  });

  it("R281: it changes nothing else in the model: neither the ratio nor the cards, the lines and the lanes of the repos", () => {
    // It gives its entry another title (2-13 R439).
    const { triggers, entries, ...rest } = model;
    const { triggers: none, entries: _, ...plain } = buildFlowModel(without(flow), null);
    expect(rest).toEqual(plain);
    expect(none).toEqual([]);
  });

  it("R281: that of another path shows with its path; in a flow without a main path all of them do", () => {
    const shown = (f: FlowGraph, show: typeof CLOSED) => visibleFlow(buildFlowModel(f, null), show).triggers.map((t) => t.stepId);
    expect([shown(flow, CLOSED), shown(flow, OTHERS)]).toEqual([[1], [1, 4]]);
    expect(shown({ ...flow, entries: flow.entries.map((e) => ({ ...e, role: "other" as const })) }, CLOSED)).toEqual([1, 4]);
  });

  it("R281: the lane is the first one, and the rest of the flow keeps its places below it", () => {
    const [layout, plain] = [flow, without(flow)].map((f) => layoutOf(buildFlowModel(f, null), CLOSED));
    expect(layout!.lanes.map((l) => l.key)).toEqual([OUTSIDE_LANE, "night", "api"]);
    expect(layout!.boxes.get(-1)).toEqual({ x: 0, y: LANE_TOP, width: CARD_W, height: CARD_H, col: 0, row: 0 });
    const down = layout!.lanes[1]!.y;
    for (const [id, box] of plain!.boxes) expect(layout!.boxes.get(id)).toEqual({ ...box, y: box.y + down });
    expect(layout!.routes.filter((r) => !r.outside)).toEqual(plain!.routes.map((r) => ({ ...r, points: r.points.map(([x, y]) => [x, y + down]) })));
  });

  it("R281: without a trigger on the screen there is no lane, and the layout is the one of before", () => {
    const { cards, wires } = visibleFlow(model, CLOSED);
    const before = layoutFlow(model.lanes, cards.map((c) => ({ id: c.id, lane: c.lane, scope: c.scope, height: CARD_H })), wires);
    expect(layoutOf(buildFlowModel(without(flow), null), CLOSED)).toEqual(before);
    const onlyOther = { ...flow, entries: [entry(1, "main"), entry(4, "other", hook)] };
    expect(layoutOf(buildFlowModel(onlyOther, null), CLOSED)).toEqual(before);
    expect(layoutOf(buildFlowModel(onlyOther, null), OTHERS).lanes[0]!.key).toBe(OUTSIDE_LANE);
  });

  it("R281: no two cards share a place, with triggers of more paths and first steps in any lane", () => {
    const many = flowGraph({
      steps: [step(1, "a"), step(2, "b"), step(3, "c"), step(4, "a"), step(5, "c")],
      links: [link(1, 2), link(3, 2), link(4, 2), link(2, 5)],
      entries: [entry(1, "other", nightly), entry(3, "other", hook), entry(4, "other", { ...hook, kind: "unknown" })],
    });
    for (const f of [many, { ...many, entries: many.entries.map((e, i) => ({ ...e, role: i === 1 ? ("main" as const) : ("other" as const) })) }]) {
      const { boxes, routes } = layoutOf(buildFlowModel(f, null), OTHERS);
      expect(boxes.size).toBe(8);
      expect(new Set([...boxes.values()].map((b) => `${b.x},${b.y}`)).size).toBe(8);
      expect(routes.filter((r) => r.outside).map((r) => [r.from, r.to]).sort()).toEqual([[-1, 1], [-3, 3], [-4, 4]].sort());
    }
  });
});

describe("R282: the card and the line of a trigger", () => {
  const layout = layoutOf(model, OTHERS);

  it("R282: the card has what it is and its name, but no verdict, no numbers and no repo; its button says that nobody can check it", () => {
    const html = renderToStaticMarkup(<TriggerCard trigger={model.triggers[0]!} selected={false} onSelect={() => {}} />);
    expect(textOf(html)).toBe("외부 트리거 매일 새벽 예약 실행");
    expect(html).toContain('aria-label="외부 트리거 매일 새벽 예약 실행, 코드 밖, 확인할 수 없음"');
    const first = renderToStaticMarkup(<TriggerCard trigger={model.triggers[0]!} intro="매일 새벽 예약 실행에서 시작하는 묶음, " selected={false} onSelect={() => {}} />);
    expect(first).toBe(html.replace('aria-label="', 'aria-label="매일 새벽 예약 실행에서 시작하는 묶음, ')); // 2-13 R446
    expect(html).toContain('class="card is-outside"');
    expect(html).toContain('data-key="trigger:1" ');
    expect(html).toContain('aria-pressed="false"');
    const selected = renderToStaticMarkup(<TriggerCard trigger={model.triggers[0]!} selected onSelect={() => {}} />);
    expect(selected).toMatch(/is-selected.*aria-pressed="true"/);
  });

  it("R282: into the lane below, the line comes down past the start of its name; other lines stay where they were", () => {
    const main = layoutOf(model, CLOSED);
    const outside = main.routes.find((r) => r.outside)!;
    expect(outside).toMatchObject({ from: -1, to: 1, kind: "drop", confirmed: false });
    expect(outside.points.map(([x]) => x)).toEqual([DROP_OUTSIDE_X, DROP_OUTSIDE_X]);
    const drop = layoutFlow(["a", "b"], [{ id: 1, lane: "a", height: CARD_H, scope: "main" }, { id: 2, lane: "b", height: CARD_H, scope: "main" }], [{ from: 1, to: 2, confirmed: true }]);
    expect(drop.routes[0]!.points.map(([x]) => x)).toEqual([DROP_X, DROP_X]);
  });

  it("R282: a first step farther down is one column on, and its line enters from the side", () => {
    const { boxes, routes } = layout;
    expect(boxes.get(4)!.x - boxes.get(-4)!.x).toBe(COL_W);
    expect(routes.find((r) => r.from === -4)).toMatchObject({ kind: "side", outside: true });
  });

  it("R282: the line is neither confirmed nor not", () => {
    const edge = wireEdges(layout).find((e) => e.id === "-1>1")!;
    expect(edge.data).toMatchObject({ confirmed: false, outside: true });
    expect(wireEdges(layout).filter((e) => e.data!.outside)).toHaveLength(2);
    const classOf = (outside: boolean) => /<g class="([^"]*)"/.exec(renderToStaticMarkup(<Wire points={[[0, 0], [48, 0]]} confirmed={false} outside={outside} />))![1];
    expect([classOf(true), classOf(false)]).toEqual(["wire is-outside", "wire is-unsure"]);
    // Nothing of the model stands for it: no "?" and no panel of a link.
    expect(model.wires.some((w) => w.from < 0)).toBe(false);
  });

  it("R283: in the order of Tab each trigger is right in front of the step it starts", () => {
    const nodes = stepNodes(model, layout);
    expect(nodes.map((n) => [n.id, n.type])).toEqual([["-1", "trigger"], ["1", "step"], ["2", "step"], ["3", "step"], ["5", "step"], ["-4", "trigger"], ["4", "step"]]);
    expect(stepNodes(model, layoutOf(model, CLOSED)).map((n) => n.id)).toEqual(["-1", "1", "2", "3", "5"]);
  });
});

describe("R263: the lines that stand out with a trigger", () => {
  const told = (selection: Selection, m = model, f = flow) => Object.fromEntries([...tonesOf(f, m, selection)].map(([id, t]) => [id, `${t.near ? "" : "far "}${t.side}`]));

  it("R263: from a trigger its own line leads on, and beyond it all that follows its step", () => {
    expect(told({ kind: "trigger", stepId: 1 })).toEqual({ "-1>1": "out", "1>2": "far out", "2>3": "far out", "3>5": "far out" });
  });

  it("R263: for a step the line from its own trigger is near, those that start the paths to it are far", () => {
    expect(told({ kind: "step", stepId: 1 })).toMatchObject({ "-1>1": "in", "1>2": "out" });
    expect(told({ kind: "step", stepId: 5 })).toEqual({ "3>5": "in", "2>3": "far in", "4>3": "far in", "1>2": "far in", "-1>1": "far in", "-4>4": "far in" });
    expect(told({ kind: "step", stepId: 2 })).not.toHaveProperty("-4>4");
  });

  it("R263: a group has those of the path of its owner", () => {
    const f = flowGraph({ steps: [step(1), step(2), group(3, 2), child(4, 3, 0)], links: [link(1, 2), link(2, 4)], entries: [entry(1, "main", nightly)] });
    expect(told({ kind: "step", stepId: 3 }, buildFlowModel(f, null), f)).toEqual({ "2>3": "in", "1>2": "far in", "-1>1": "far in" });
  });
});

describe("R283: a trigger is selected like a step", () => {
  const start = initialScreen(flow, model);
  const pick = (s: ScreenState, selection: Selection | null) => screenReducer(s, { kind: "select", selection }, model);

  it("R283: that of another path brings the path on the screen; taking the path away closes the panel", () => {
    const picked = pick(start, { kind: "trigger", stepId: 4 });
    expect([picked.showOther, picked.showDetached]).toEqual([true, false]);
    const gone = screenReducer(picked, { kind: "showScope", scope: "other", show: false }, model);
    expect([gone.selection, hidesSelected(picked, gone)]).toEqual([null, true]);
  });

  it("R283: that of the main path opens nothing and stays when the other path goes", () => {
    const picked = pick(start, { kind: "trigger", stepId: 1 });
    expect(picked).toEqual({ ...start, selection: { kind: "trigger", stepId: 1 } });
    expect(picked.openGroups).toBe(start.openGroups);
    const both = screenReducer(picked, { kind: "showScope", scope: "other", show: true }, model);
    expect(screenReducer(both, { kind: "showScope", scope: "other", show: false }, model).selection).toEqual(picked.selection);
  });

  it("R283: the camera goes to its card and not to that of its step", () => {
    const scene = { model, layout: layoutOf(model, CLOSED), openGroups: new Set<number>() };
    expect(focusTarget("trigger:1")).toEqual({ kind: "trigger", stepId: 1 });
    expect(selectionBox({ kind: "trigger", stepId: 1 }, scene)).toEqual(scene.layout.boxes.get(-1));
    expect(selectionBox({ kind: "trigger", stepId: 4 }, scene)).toBeNull();
    // Keyboard focus on it keeps it in view.
    const look = { scene, selection: null, focusKey: "trigger:1", acted: true, now: { x: -2000, y: 0, zoom: 1 } };
    expect(viewAfterResize(look, { width: 800, height: 600 })!.x).toBeGreaterThan(-100);
  });

  it("R283: a flow opens at its first step, not at the trigger, with both in view", () => {
    const layout = layoutOf(model, CLOSED);
    const view = firstView({ model, layout, openGroups: new Set() }, { width: 1440, height: 800 });
    for (const id of [-1, 1]) {
      const { x, y } = layout.boxes.get(id)!;
      expect(Math.min(x * view.zoom + view.x, y * view.zoom + view.y)).toBeGreaterThanOrEqual(0);
    }
  });

  it("R283: when its panel closes the focus goes back to its card, or to its step without one", () => {
    const before: Selection = { kind: "trigger", stepId: 1 };
    const move = focusMove({ before, now: null, opener: null, focused: null, hidden: false }, flow, model);
    expect(move).toEqual({ to: "firstOf", keys: ["trigger:1", "card:1"] });
  });
});

describe("R284: the panel of a trigger", () => {
  const draw = (stepId: number, f = flow, o: Partial<DetailPanelProps> = {}) => drawContent(f, { kind: "trigger", stepId }, o);
  const NOT_FOUND = "이 흐름을 시작하는 코드나 설정을 읽을 수 있는 레포에서 찾지 못했습니다.";

  it("R284: its name, what it is, that it does not count, and the line the analyzer saw", () => {
    const html = draw(1);
    expect(headings(html, 2)).toEqual(["매일 새벽 예약 실행"]);
    expect(textOf(html)).toMatch(new RegExp(`^매일 새벽 예약 실행 코드 밖의 예약 실행 , 확인 비율에 세지 않음 ${NOT_FOUND} 분석기가 아래 줄을 보고 적은 것이라 확인할 수 없습니다. 분석기가 본 줄 src/jobs.ts:5 `));
    expect(headings(html)).toEqual(["분석기가 본 줄", "다음 단계"]);
    expect(html).toContain("min-height:5lh"); // 3 to 7
    expect(textOf(html)).not.toMatch(/확인됨|확인 안 됨/);
    expect(codeNames(html)).toEqual(["src/jobs.ts:5"]);
  });

  it("R284: without a line it says only that nobody can check it", () => {
    const html = draw(4);
    expect(textOf(html)).toContain(`코드 밖의 이벤트 , 확인 비율에 세지 않음 ${NOT_FOUND} 분석기가 적은 것이라 확인할 수 없습니다. 다음 단계`);
    expect(headings(html)).toEqual(["다음 단계"]);
  });

  it("R284: a kind that is not known is not named", () => {
    const f = { ...flow, entries: [entry(1, "main", { ...hook, kind: "unknown" })] };
    expect(textOf(draw(1, f))).toContain("결제사 알림 코드 밖에서 시작 , 확인 비율에 세지 않음");
  });

  it("R284: the way to the step it starts", () => {
    expect(buttons(section(draw(1), "다음 단계"))).toEqual(["f1 , repo-night"]);
  });

  it("R275: the file of its line is one of the flow, whose code can be asked for", () => {
    expect(isFlowFile(flow, { repoKey: "night", path: "src/jobs.ts" })).toBe(true);
    expect(isFlowFile(without(flow), { repoKey: "night", path: "src/jobs.ts" })).toBe(false);
  });
});

describe("R285: the step that a trigger starts", () => {
  it("R285: names it first in front of it, as a way to its panel, and no link", () => {
    const html = section(drawContent(flow, { kind: "step", stepId: 1 }), "앞 단계");
    expect(buttons(html)).toEqual(["매일 새벽 예약 실행 , 코드 밖"]);
    expect(html).not.toContain("연결");
    expect(headings(drawContent(without(flow), { kind: "step", stepId: 1 }))).not.toContain("앞 단계");
    expect(section(drawContent(flow, { kind: "step", stepId: 3 }), "앞 단계")).not.toContain("코드 밖");
  });
});
