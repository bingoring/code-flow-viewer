import { describe, it, expect } from "vitest";
import {
  CARD_H,
  CARD_W,
  COL_W,
  PORT_Y,
  cardHeight,
  childBox,
  layoutFlow,
  markPoint,
  type Box,
  type FlowLayout,
  type LayoutCard,
  type LayoutWire,
  type Point,
  type Route,
} from "../../src/web/flow/layout";
import { buildFlowModel, type FlowModel } from "../../src/web/flow/model";
import type { FlowGraph } from "../../src/shared/api";
import { child, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";

// ---------------------------------------------------------------------------------------------------------------------
// The checks of a layout

type Seg = [Point, Point];
type Rect = { x: number; y: number; width: number; height: number };

type ProblemKind =
  | "bad-number" // a coordinate that is not a finite number
  | "missing-card" // a card without a box
  | "overlap" // two boxes cover each other
  | "through-card" // a forward line runs through a card's inside
  | "looks-connected" // two cards without a link are joined by one unbroken horizontal line and an arrow
  | "vertical-overlap" // the vertical part of an unconfirmed line lies on the vertical part of another line
  | "shared-stretch"; // two lines with other ends run the same way over one stretch: it reads as a link between the far ends
interface Problem {
  kind: ProblemKind;
  detail: string;
}

const segmentsOf = (r: Route): Seg[] => r.points.slice(1).map((p, i) => [r.points[i]!, p]);
const idOf = (r: Route): string => `${r.from}>${r.to}`;

/** True when the (horizontal or vertical) segment runs through the inside of the box. */
function crosses([a, b]: Seg, box: Rect): boolean {
  const pad = 0.01;
  return (
    Math.min(a[0], b[0]) < box.x + box.width - pad &&
    Math.max(a[0], b[0]) > box.x + pad &&
    Math.min(a[1], b[1]) < box.y + box.height - pad &&
    Math.max(a[1], b[1]) > box.y + pad
  );
}

/** Length of the stretch the two collinear segments have in common when both run the same way, else 0. */
function commonRun([a, b]: Seg, [c, d]: Seg): number {
  const horizontal = a[1] === b[1] && c[1] === d[1] && Math.abs(a[1] - c[1]) < 1;
  const vertical = a[0] === b[0] && c[0] === d[0] && Math.abs(a[0] - c[0]) < 1;
  if (!horizontal && !vertical) return 0;
  const k = horizontal ? 0 : 1;
  const first = Math.sign(b[k] - a[k]);
  if (first === 0 || first !== Math.sign(d[k] - c[k])) return 0;
  return Math.min(Math.max(a[k], b[k]), Math.max(c[k], d[k])) - Math.max(Math.min(a[k], b[k]), Math.min(c[k], d[k]));
}

function numberProblems(layout: FlowLayout, cards: LayoutCard[]): Problem[] {
  const problems: Problem[] = [];
  for (const c of cards) {
    const b = layout.boxes.get(c.id);
    if (!b) problems.push({ kind: "missing-card", detail: `${c.id}` });
    else if (![b.x, b.y, b.width, b.height].every(Number.isFinite)) problems.push({ kind: "bad-number", detail: `card ${c.id}` });
  }
  for (const r of layout.routes) if (!r.points.flat().every(Number.isFinite)) problems.push({ kind: "bad-number", detail: `route ${idOf(r)}` });
  return problems;
}

function overlapProblems(boxes: [number, Box][]): Problem[] {
  const problems: Problem[] = [];
  for (const [i, [idA, a]] of boxes.entries()) {
    for (const [idB, b] of boxes.slice(i + 1)) {
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) problems.push({ kind: "overlap", detail: `${idA} ${idB}` });
    }
  }
  return problems;
}

function throughProblems(layout: FlowLayout, forward: Route[]): Problem[] {
  const problems: Problem[] = [];
  for (const r of forward) {
    for (const [id, box] of layout.boxes) {
      if (segmentsOf(r).some((s) => crosses(s, box))) problems.push({ kind: "through-card", detail: `${idOf(r)} through ${id}` });
    }
  }
  return problems;
}

/** Cards on one row whose line from the right edge of the first to the left edge of the second is drawn without a break. */
function connectedLookProblems(layout: FlowLayout): Problem[] {
  const linked = new Set(layout.routes.map(idOf));
  const horizontals = layout.routes.flatMap((r) =>
    segmentsOf(r)
      .filter(([a, b]) => a[1] === b[1])
      .map(([a, b]) => ({ route: r, y: a[1], from: Math.min(a[0], b[0]), to: Math.max(a[0], b[0]) })),
  );
  const problems: Problem[] = [];
  for (const [s, bs] of layout.boxes) {
    for (const [t, bt] of layout.boxes) {
      if (s === t || linked.has(`${s}>${t}`) || bs.y !== bt.y || bt.x <= bs.x) continue;
      const y = bs.y + PORT_Y;
      const x0 = bs.x + bs.width;
      const x1 = bt.x;
      if (!horizontals.some((h) => h.route.from === s && h.y === y && h.from === x0)) continue;
      if (!horizontals.some((h) => h.route.to === t && h.y === y && h.to === x1)) continue;
      let reached = x0;
      for (const h of horizontals.filter((h) => h.y === y && h.to > x0 && h.from < x1).sort((a, b) => a.from - b.from)) {
        if (h.from <= reached) reached = Math.max(reached, h.to);
      }
      if (reached >= x1) problems.push({ kind: "looks-connected", detail: `${s} ${t}` });
    }
  }
  return problems;
}

function verticalOverlapProblems(forward: Route[]): Problem[] {
  const verticals = (r: Route) => segmentsOf(r).filter(([a, b]) => a[0] === b[0]);
  const problems: Problem[] = [];
  for (const r of forward.filter((r) => !r.confirmed)) {
    for (const other of forward.filter((o) => o !== r)) {
      const hit = verticals(r).some(([a, b]) =>
        verticals(other).some(([c, d]) => Math.abs(a[0] - c[0]) < 0.5 && Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1])) - Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])) > 0.5),
      );
      if (hit) problems.push({ kind: "vertical-overlap", detail: `${idOf(r)} ${idOf(other)}` });
    }
  }
  return problems;
}

/** Two lines with other starts and ends that run the same way over a stretch, where the first start has no link to the second end. */
function sharedStretchProblems(forward: Route[], linked: Set<string>): Problem[] {
  const problems: Problem[] = [];
  for (const p of forward) {
    for (const q of forward) {
      if (p === q || p.from === q.from || p.to === q.to || linked.has(`${p.from}>${q.to}`)) continue;
      if (segmentsOf(p).some((s) => segmentsOf(q).some((t) => commonRun(s, t) > 0.5))) problems.push({ kind: "shared-stretch", detail: `${idOf(p)} ${idOf(q)}` });
    }
  }
  return problems;
}

function problemsOf(layout: FlowLayout, cards: LayoutCard[]): Problem[] {
  const forward = layout.routes.filter((r) => r.kind !== "back");
  return [
    ...numberProblems(layout, cards),
    ...overlapProblems([...layout.boxes]),
    ...throughProblems(layout, forward),
    ...connectedLookProblems(layout),
    ...verticalOverlapProblems(forward),
    ...sharedStretchProblems(forward, new Set(layout.routes.map(idOf))),
  ];
}
const kindsOf = (problems: Problem[]): ProblemKind[] => [...new Set(problems.map((p) => p.kind))];

// ---------------------------------------------------------------------------------------------------------------------
// Proof that each check sees what it is for: a small broken layout per kind, and the same layout mended

const cardsOf = (spec: string, scope: LayoutCard["scope"] = "main"): LayoutCard[] =>
  spec.trim().split(/\s+/).map((s) => {
    const [id, lane] = s.split(":");
    return { id: Number(id), lane: lane!, scope, height: CARD_H };
  });

/** "1>2 2>4?": a wire per word, "?" for an unconfirmed one. */
const wiresOf = (spec: string): LayoutWire[] =>
  spec.trim().split(/\s+/).filter(Boolean).map((s) => {
    const [from, to] = s.replace("?", "").split(">");
    return { from: Number(from), to: Number(to), confirmed: !s.endsWith("?") };
  });

const boxAt = (x: number, y: number): Box => ({ x, y, width: CARD_W, height: CARD_H, col: Math.round(x / COL_W), row: 0 });
const lineOf = (from: number, to: number, points: Point[], confirmed = true): Route => ({ from, to, confirmed, kind: "side", points });
const draft = (boxes: Record<number, Box>, routes: Route[]): FlowLayout => ({
  boxes: new Map(Object.entries(boxes).map(([id, b]) => [Number(id), b])),
  lanes: [],
  routes,
  bounds: { x: 0, y: 0, width: 0, height: 0 },
});

// Cards 1 and 2 on the left, 3 and 4 right of them; the port of a card is 32px below its top.
const quad = { 1: boxAt(0, 40), 2: boxAt(0, 140), 3: boxAt(232, 240), 4: boxAt(232, 340) };
const quadCards = cardsOf("1:a 2:a 3:b 4:b");
const into3: Point[] = [[184, 72], [208, 72], [208, 272], [232, 272]];
const into4 = (turn: number): Point[] => [[184, 172], [turn, 172], [turn, 372], [232, 372]];

interface BrokenCase {
  name: string;
  kind: ProblemKind;
  cards: LayoutCard[];
  broken: FlowLayout;
  mended: FlowLayout;
}
const brokenCases: BrokenCase[] = [
  {
    name: "a coordinate that is not a number",
    kind: "bad-number",
    cards: quadCards,
    broken: draft({ ...quad, 3: boxAt(Number.NaN, 240) }, []),
    mended: draft(quad, []),
  },
  {
    name: "a card without a box",
    kind: "missing-card",
    cards: quadCards,
    broken: draft({ 1: quad[1], 2: quad[2], 3: quad[3] }, []),
    mended: draft(quad, []),
  },
  {
    name: "two cards on top of each other",
    kind: "overlap",
    cards: quadCards,
    broken: draft({ ...quad, 4: boxAt(100, 240) }, []),
    mended: draft(quad, []),
  },
  {
    name: "a line through a card in its way",
    kind: "through-card",
    cards: cardsOf("1:a 2:a 3:a"),
    broken: draft({ 1: boxAt(0, 40), 2: boxAt(232, 40), 3: boxAt(464, 40) }, [lineOf(1, 3, [[184, 72], [464, 72]])]),
    mended: draft({ 1: boxAt(0, 40), 2: boxAt(232, 40), 3: boxAt(464, 40) }, [lineOf(1, 2, [[184, 72], [232, 72]]), lineOf(2, 3, [[416, 72], [464, 72]])]),
  },
  {
    // 1>4 leaves card 1 and 3>2 enters card 2 on the same height: one line from card 1 to card 2, without a link.
    name: "two cards joined by lines of other links",
    kind: "looks-connected",
    cards: cardsOf("1:a 2:a 3:b 4:b"),
    broken: draft(
      { 1: boxAt(0, 40), 2: boxAt(232, 40), 3: boxAt(0, 140), 4: boxAt(232, 140) },
      [lineOf(1, 4, [[184, 72], [208, 72], [208, 172], [232, 172]]), lineOf(3, 2, [[184, 172], [200, 172], [200, 72], [232, 72]])],
    ),
    // Mended: card 4 a row lower and the turn of 3>2 right of the turn of 1>4, so the two lines meet nowhere.
    mended: draft(
      { 1: boxAt(0, 40), 2: boxAt(232, 40), 3: boxAt(0, 140), 4: boxAt(232, 240) },
      [lineOf(1, 4, [[184, 72], [208, 72], [208, 272], [232, 272]]), lineOf(3, 2, [[184, 172], [216, 172], [216, 72], [232, 72]])],
    ),
  },
  {
    name: "the vertical part of an unconfirmed line on another vertical part",
    kind: "vertical-overlap",
    cards: quadCards,
    broken: draft(quad, [lineOf(1, 3, into3, false), lineOf(2, 4, into4(208))]),
    mended: draft(quad, [lineOf(1, 3, into3, false), lineOf(2, 4, into4(200))]),
  },
  {
    // Both confirmed: not a vertical overlap (confirmed lines into one card share a turn), but still one stretch for two links.
    name: "two lines with other ends over one stretch",
    kind: "shared-stretch",
    cards: quadCards,
    broken: draft(quad, [lineOf(1, 3, into3), lineOf(2, 4, into4(208))]),
    mended: draft(quad, [lineOf(1, 3, into3), lineOf(2, 4, into4(200))]),
  },
];

describe("R141~R147: the checks of a layout", () => {
  for (const c of brokenCases) {
    it(`R145: finds ${c.name} and passes the mended layout`, () => {
      expect(kindsOf(problemsOf(c.broken, c.cards))).toContain(c.kind);
      expect(problemsOf(c.mended, c.cards)).toEqual([]);
    });
  }

  it("R147: lines of unconfirmed links over one vertical stretch are found, those of confirmed links are not a vertical overlap", () => {
    const [vertical, shared] = [brokenCases[5]!, brokenCases[6]!];
    expect(kindsOf(problemsOf(vertical.broken, vertical.cards))).toContain("vertical-overlap");
    expect(kindsOf(problemsOf(shared.broken, shared.cards))).not.toContain("vertical-overlap");
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Random flows through buildFlowModel

/** A small seeded random number generator (mulberry32), so that a failure can be rerun from its seed and flow number. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A flow of 20..99 steps in 2..6 repos: a forest grown from the main entry along links (a step mostly stays in its
 * parent's repo), steps that join an earlier step, groups with up to 5 children (30% in another repo), other entries and
 * steps nothing leads to. About one link in eight and one step in twenty is unconfirmed. Links run from lower to higher ids.
 */
function randomFlow(r: () => number): FlowGraph {
  const stepTotal = 20 + Math.floor(r() * 80);
  const repoCount = 2 + Math.floor(r() * 5);
  const anyRepo = (): string => `r${Math.floor(r() * repoCount)}`;
  const steps = [step(1, "r0")];
  const repoOf = new Map([[1, "r0"]]);
  const links: ReturnType<typeof link>[] = [];
  const entries = [entry(1, "main")];
  const linked = new Set<string>();
  const connect = (from: number, to: number): void => {
    if (from === to || linked.has(`${from}>${to}`)) return;
    linked.add(`${from}>${to}`);
    links.push(link(from, to, r() > 0.12 ? null : "string_missing"));
  };
  const reason = (sure: number) => (r() > sure ? null : ("symbol_missing" as const));
  const heads = [1]; // steps that later steps may follow
  let id = 1;
  while (steps.length < stepTotal) {
    const x = r();
    id++;
    if (x < 0.1) {
      // A step nothing leads to: another entry (6%) or a detached one (4%).
      const repo = anyRepo();
      steps.push(step(id, repo, { reason: reason(0.95) }));
      repoOf.set(id, repo);
      heads.push(id);
      if (x < 0.06) entries.push(entry(id, "other"));
      continue;
    }
    const parent = heads[Math.max(0, heads.length - 1 - Math.floor(r() * r() * 6))]!;
    const repo = r() < 0.25 ? anyRepo() : repoOf.get(parent)!;
    steps.push(step(id, repo, { reason: reason(0.95) }));
    repoOf.set(id, repo);
    connect(parent, id);
    heads.push(id);
    if (r() < 0.15) connect(heads[Math.floor(r() * (heads.length - 1))]!, id);
    if (r() < 0.08) {
      const groupId = ++id;
      steps.push(group(groupId, heads.at(-1)!));
      const count = 1 + Math.floor(r() * 5);
      for (let i = 0; i < count; i++) {
        const childId = ++id;
        steps.push(child(childId, groupId, i, r() < 0.3 ? anyRepo() : repo, { reason: reason(0.9) }));
        connect(heads.at(-1)!, childId);
        if (r() < 0.15) heads.push(childId);
      }
    }
  }
  return flowGraph({ steps, links, entries });
}

interface View {
  /** Show the cards of the other entries and the detached ones (R139). */
  toggles: boolean;
  /** Open every group. */
  open: boolean;
}

/** The cards and wires that the screen hands to layoutFlow (business-logic-model §2.3). */
function viewOf(model: FlowModel, { toggles, open }: View): { cards: LayoutCard[]; wires: LayoutWire[]; layout: FlowLayout } {
  const shown = model.cards.filter((c) => toggles || c.scope === "main");
  const ids = new Set(shown.map((c) => c.id));
  const cards = shown.map((c): LayoutCard => ({ id: c.id, lane: c.lane, scope: c.scope, height: cardHeight(c.children.length, open && c.kind === "group") }));
  const wires = model.wires.filter((w) => ids.has(w.from) && ids.has(w.to)).map((w): LayoutWire => ({ from: w.from, to: w.to, confirmed: w.confirmed }));
  return { cards, wires, layout: layoutFlow(model.lanes, cards, wires) };
}

const closed: View = { toggles: false, open: false };
const everything: View = { toggles: true, open: true };
const views: View[] = [closed, { toggles: true, open: false }, { toggles: false, open: true }, everything];

/** The column and row of every card shown in the closed view that belongs to the main path. */
const mainPlaces = (model: FlowModel, layout: FlowLayout): Map<number, [col: number, row: number]> =>
  new Map(model.cards.filter((c) => c.scope === "main").map((c) => [c.id, [layout.boxes.get(c.id)!.col, layout.boxes.get(c.id)!.row]]));

describe("R141~R147: layout of the shop flow", () => {
  const model = buildFlowModel(shopGraph(), null);
  const shopViews = [closed, { toggles: false, open: true }, { toggles: true, open: false }].map((v) => viewOf(model, v));

  it("R143: the shop is 1,808px wide", () => {
    expect(shopViews[0]!.layout.bounds.width).toBe(1808);
  });

  it("R145: the three views of the shop have no problem", () => {
    for (const v of shopViews) expect(problemsOf(v.layout, v.cards)).toEqual([]);
  });

  it("R144: the main path stays in its columns whether a group is open or the other entry is shown", () => {
    const [base, ...others] = shopViews.map((v) => mainPlaces(model, v.layout));
    for (const places of others) expect(places).toEqual(base);
  });

  it("R146: an opened group is taller by its children and the row below moves down with it", () => {
    const [shut, open] = shopViews;
    const g = (v: (typeof shopViews)[number]) => v.layout.boxes.get(4)!;
    expect(g(shut!).height).toBe(CARD_H);
    expect(g(open!).height).toBe(CARD_H + 3 * 36 + 8);
    expect(g(open!).y).toBe(g(shut!).y);
    expect(open!.layout.lanes.at(-1)!.y).toBeGreaterThan(shut!.layout.lanes.at(-1)!.y);
  });
});

describe("R141~R147: layout of special flows", () => {
  it("R141: a flow without cards has an empty layout", () => {
    expect(layoutFlow(["a"], [], [])).toEqual({ boxes: new Map(), lanes: [], routes: [], bounds: { x: 0, y: 0, width: 0, height: 0 } });
  });

  it("R143: a link that goes back to an earlier card is drawn as exactly one back line", () => {
    const flow = flowGraph({ steps: [step(1), step(2), step(3), step(4, "other")], links: [link(1, 2), link(2, 3), link(3, 1), link(3, 4)], entries: [entry(1, "main")] });
    const v = viewOf(buildFlowModel(flow, null), closed);
    expect(v.layout.routes.filter((r) => r.kind === "back").map(idOf)).toEqual(["3>1"]);
    expect(problemsOf(v.layout, v.cards)).toEqual([]);
  });

  it("R141: a lane without a visible card is left out and the order of the others stays", () => {
    const layout = layoutFlow(["a", "b", "c"], cardsOf("1:a 2:c"), []);
    expect(layout.lanes.map((l) => l.key)).toEqual(["a", "c"]);
  });

  it("R145: next steps of one card in the same lane get rows of their own (plan review 1)", () => {
    const cards = cardsOf("1:api 2:worker 3:worker 4:worker");
    const layout = layoutFlow(["api", "worker"], cards, wiresOf("1>2 2>4 1>3"));
    expect(layout.boxes.get(3)!.row).not.toBe(layout.boxes.get(4)!.row);
    expect(problemsOf(layout, cards)).toEqual([]);
  });

  it("R147: turns of two lines into one card are at different x and the unconfirmed one's mark is 8px off the other line (plan review 2)", () => {
    const cards = cardsOf("1:api 2:api 3:api 4:worker");
    const layout = layoutFlow(["api", "worker"], cards, wiresOf("1>2 1>3 2>4 3>4?"));
    const route = (id: string) => layout.routes.find((r) => idOf(r) === id)!;
    expect(route("2>4").points[1]![0]).not.toBe(route("3>4").points[1]![0]);
    const mark = markPoint(layout, route("3>4"));
    expect(Math.min(...segmentsOf(route("2>4")).map((s) => distance(mark, s)))).toBeGreaterThanOrEqual(8);
  });

  it("R147: three unconfirmed lines from one card have three different marks (plan review 3)", () => {
    const cards = cardsOf("1:L1 2:L0 3:L0 4:L0 5:L1 6:L1");
    const layout = layoutFlow(["L0", "L1"], cards, wiresOf("1>2 1>3 3>4? 3>5? 3>6?"));
    const marks = layout.routes.filter((r) => !r.confirmed).map((r) => markPoint(layout, r).join(","));
    expect(marks).toHaveLength(3);
    expect(new Set(marks).size).toBe(3);
    expect(problemsOf(layout, cards)).toEqual([]);
  });

  it("R147: 9>5 and 11>6 share no stretch (plan review 4)", () => {
    const cards = cardsOf("4:L0 11:L0 5:L0 6:L0 14:L0 7:L0 8:L1 9:L1 10:L1");
    const layout = layoutFlow(["L0", "L1"], cards, wiresOf("4>11 6>14 11>5 11>6 7>8 8>6 9>5"));
    const shared = problemsOf(layout, cards).filter((p) => p.kind === "shared-stretch");
    expect(shared.filter((p) => p.detail.includes("9>5") && p.detail.includes("11>6"))).toEqual([]);
    expect(problemsOf(layout, cards)).toEqual([]);
  });

  it("R141: a repo that only another entry and a child step use does not come between the lanes of the main path (plan review 5)", () => {
    const flow = flowGraph({
      steps: [step(1, "api"), group(2, 1), child(3, 2, 0, "auth"), step(4, "worker"), step(5, "auth")],
      links: [link(1, 3), link(1, 4)],
      entries: [entry(1, "main"), entry(5, "other")],
    });
    const model = buildFlowModel(flow, null);
    expect(model.lanes).toEqual(["api", "worker", "auth"]);
    const before = viewOf(model, closed).layout;
    const after = viewOf(model, { toggles: true, open: false }).layout;
    expect(before.lanes.map((l) => l.key)).toEqual(["api", "worker"]);
    expect(after.lanes.map((l) => l.key)).toEqual(["api", "worker", "auth"]);
    expect(after.boxes.get(4)!.x).toBe(before.boxes.get(4)!.x);
  });
});

describe("R141~R147: layout of random flows", () => {
  const SEED = 20261217;
  const FLOWS = 200;

  it("R145: 200 random flows have no overlap, no line through a card, no unbroken line between unlinked cards and a main path that stays put", () => {
    const rand = seeded(SEED);
    let sharing = 0;
    for (let n = 0; n < FLOWS; n++) {
      const where = `seed ${SEED}, flow ${n}`;
      const model = buildFlowModel(randomFlow(rand), null);
      const base = mainPlaces(model, viewOf(model, closed).layout);
      for (const view of views) {
        const v = viewOf(model, view);
        const problems = problemsOf(v.layout, v.cards);
        expect(problems.filter((p) => p.kind !== "shared-stretch"), `${where}, view ${JSON.stringify(view)}`).toEqual([]);
        expect(mainPlaces(model, v.layout), `${where}, view ${JSON.stringify(view)}: the main path moved`).toEqual(base);
        if (view === views[1] && problems.length > 0) sharing++;
      }
    }
    // A known remaining risk (business-rules §3): the planning tests found 0 to 3 of 200.
    expect(sharing, `flows with a shared stretch, seed ${SEED}`).toBeLessThanOrEqual(5);
  });

  it("R145: the layout of the same random flow is the same each time", () => {
    const model = buildFlowModel(randomFlow(seeded(SEED)), null);
    expect(viewOf(model, everything).layout).toEqual(viewOf(model, everything).layout);
  });
});

/** Distance of a point to a horizontal or vertical segment. */
function distance([x, y]: Point, [a, b]: Seg): number {
  const dx = Math.max(Math.min(a[0], b[0]) - x, 0, x - Math.max(a[0], b[0]));
  const dy = Math.max(Math.min(a[1], b[1]) - y, 0, y - Math.max(a[1], b[1]));
  return Math.hypot(dx, dy);
}

describe("R146: card and child line sizes", () => {
  it("R146: a shut card is 64px, an open group 64 + 36 per child + 8", () => {
    expect([cardHeight(3, false), cardHeight(0, true), cardHeight(3, true)]).toEqual([64, 72, 180]);
  });

  it("R163: a child line sits 36px below the one before, inside the card, and the last ends above the card's bottom", () => {
    const card = boxAt(232, 100);
    card.height = cardHeight(3, true);
    const lines = [0, 1, 2].map((i) => childBox(card, i));
    expect(lines.map((l) => l.y - card.y)).toEqual([64, 100, 136]);
    for (const l of lines) {
      expect(l.x).toBeGreaterThan(card.x);
      expect(l.x + l.width).toBeLessThan(card.x + card.width);
      expect(l.y + l.height).toBeLessThanOrEqual(card.y + card.height);
    }
    expect(lines[0]!.y + lines[0]!.height).toBeLessThanOrEqual(lines[1]!.y);
  });
});
