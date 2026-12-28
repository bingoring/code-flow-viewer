import { describe, it, expect } from "vitest";
import {
  CARD_H,
  CARD_W,
  COL_W,
  OUTSIDE_LANE,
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
import { buildFlowModel, layoutOf, triggerWire, visibleFlow, type FlowModel } from "../../src/web/flow/model";
import type { FlowGraph, Trigger } from "../../src/shared/api";
import { child, entry, flowGraph, group, link, shopGraph, step } from "../helpers/flowGraph";

// ---------------------------------------------------------------------------------------------------------------------
// The checks of a layout

type Seg = [Point, Point];
type Rect = { x: number; y: number; width: number; height: number };

type ProblemKind =
  | "bad-number" // a coordinate that is not a finite number
  | "missing-card" // a card without a box
  | "missing-route" // a wire without a route, or with more than one
  | "loose-end" // a route that does not start and end on the edges of its own two cards
  | "overlap" // two boxes cover each other
  | "through-card" // a line runs through a card's inside
  | "looks-connected" // two cards without a link are joined by one unbroken horizontal line and an arrow
  | "vertical-overlap" // the vertical part of an unconfirmed line lies on the vertical part of another line
  | "back-overlap" // a line back lies on a stretch of another line, whichever way that one runs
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
  for (const l of layout.lanes) if (![l.y, l.height].every(Number.isFinite)) problems.push({ kind: "bad-number", detail: `lane ${l.key}` });
  if (!Object.values(layout.bounds).every(Number.isFinite)) problems.push({ kind: "bad-number", detail: "bounds" });
  return problems;
}

/** Every wire has exactly one route, and a route starts on the edge of its first card and ends on the edge of its second. */
function routeProblems(layout: FlowLayout, wires: LayoutWire[]): Problem[] {
  const problems: Problem[] = [];
  for (const w of wires) {
    const routes = layout.routes.filter((r) => r.from === w.from && r.to === w.to);
    if (routes.length !== 1) problems.push({ kind: "missing-route", detail: `${w.from}>${w.to}: ${routes.length} routes` });
  }
  for (const r of layout.routes) {
    const from = layout.boxes.get(r.from);
    const to = layout.boxes.get(r.to);
    if (!from || !to || r.points.length < 2) continue;
    if (!onEdge(r.points[0]!, from) || !onEdge(r.points.at(-1)!, to)) problems.push({ kind: "loose-end", detail: idOf(r) });
  }
  return problems;
}

/** True when the point lies on the outline of the box. */
function onEdge([x, y]: Point, b: Rect): boolean {
  const inside = x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;
  return inside && (x === b.x || x === b.x + b.width || y === b.y || y === b.y + b.height);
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

function throughProblems(layout: FlowLayout): Problem[] {
  const problems: Problem[] = [];
  for (const r of layout.routes) {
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

function backOverlapProblems(routes: Route[]): Problem[] {
  const problems: Problem[] = [];
  for (const [i, p] of routes.entries()) {
    for (const q of routes.slice(i + 1)) {
      if (p.kind !== "back" && q.kind !== "back") continue;
      if (segmentsOf(p).some((s) => segmentsOf(q).some(([c, d]) => commonRun(s, [c, d]) > 0.5 || commonRun(s, [d, c]) > 0.5))) problems.push({ kind: "back-overlap", detail: `${idOf(p)} ${idOf(q)}` });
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

function problemsOf(layout: FlowLayout, cards: LayoutCard[], wires: LayoutWire[]): Problem[] {
  const forward = layout.routes.filter((r) => r.kind !== "back");
  return [
    ...numberProblems(layout, cards),
    ...routeProblems(layout, wires),
    ...overlapProblems([...layout.boxes]),
    ...throughProblems(layout),
    ...backOverlapProblems(layout.routes),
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

/** Two segments that cross in the inside of both. */
function cross(s: [Point, Point], t: [Point, Point]): boolean {
  const upright = ([a, b]: [Point, Point]): boolean => a[0] === b[0];
  if (upright(s) === upright(t)) return false;
  const [v, h] = upright(s) ? [s, t] : [t, s];
  const inside = (at: number, a: number, b: number): boolean => at > Math.min(a, b) && at < Math.max(a, b);
  return inside(v[0][0], h[0][0], h[1][0]) && inside(h[0][1], v[0][1], v[1][1]);
}

/** The lines back that run above a line back whose stretch below the same row lies wholly inside theirs. */
function longerAbove(layout: FlowLayout): string[] {
  const level = layout.routes
    .filter((r) => r.kind === "back")
    .flatMap((r) => [r.points.slice(1, 3), ...(r.points.length === 6 ? [r.points.slice(3, 5)] : [])].map(([a, b]) => ({ id: idOf(r), y: a![1], from: Math.min(a![0], b![0]), to: Math.max(a![0], b![0]) })));
  const cardBetween = (y1: number, y2: number): boolean => [...layout.boxes.values()].some((b) => b.y > y1 && b.y < y2);
  return level.flatMap((a) => level.filter((b) => a.id !== b.id && a.y < b.y && !cardBetween(a.y, b.y) && a.from < b.from && a.to > b.to).map((b) => `${a.id} above ${b.id}`));
}

const boxAt = (x: number, y: number): Box => ({ x, y, width: CARD_W, height: CARD_H, col: Math.round(x / COL_W), row: 0 });
const lineOf = (from: number, to: number, points: Point[], confirmed = true, kind: Route["kind"] = "side"): Route => ({ from, to, confirmed, kind, points });
/** The wires that a list of routes draws. */
const wiresOfRoutes = (routes: Route[]): LayoutWire[] => routes.map((r) => ({ from: r.from, to: r.to, confirmed: r.confirmed }));
const draft = (boxes: Record<number, Box>, routes: Route[]): FlowLayout => ({
  boxes: new Map(Object.entries(boxes).map(([id, b]) => [Number(id), b])),
  lanes: [],
  routes,
  parts: [],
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
  {
    // The second line climbs to the height of the first and runs along it for 10px, then leaves: a horizontal shared stretch.
    name: "two lines with other ends over one horizontal stretch",
    kind: "shared-stretch",
    cards: quadCards,
    broken: draft(quad, [lineOf(1, 3, into3), lineOf(2, 4, [[184, 172], [200, 172], [200, 72], [210, 72], [210, 372], [232, 372]])]),
    mended: draft(quad, [lineOf(1, 3, into3), lineOf(2, 4, into4(200))]),
  },
  {
    name: "a drop line through a card in its column",
    kind: "through-card",
    cards: cardsOf("1:a 2:b 3:c"),
    broken: draft({ 1: boxAt(0, 40), 2: boxAt(0, 140), 3: boxAt(0, 240) }, [lineOf(1, 3, [[36, 104], [36, 240]], true, "drop")]),
    mended: draft({ 1: boxAt(0, 40), 2: boxAt(0, 140), 3: boxAt(0, 240) }, [lineOf(1, 2, [[36, 104], [36, 140]], true, "drop"), lineOf(2, 3, [[36, 204], [36, 240]], true, "drop")]),
  },
  {
    // A line back that runs against another one: neither the same way nor unconfirmed, but no end can be told from the other.
    name: "a line back on the line of another link",
    kind: "back-overlap",
    cards: quadCards,
    broken: draft(quad, [lineOf(1, 3, into3), lineOf(4, 2, [[300, 404], [300, 420], [208, 420], [208, 220], [100, 220], [100, 204]], true, "back")]),
    mended: draft(quad, [lineOf(1, 3, into3), lineOf(4, 2, [[300, 404], [300, 420], [192, 420], [192, 220], [100, 220], [100, 204]], true, "back")]),
  },
  {
    name: "a wire without a route",
    kind: "missing-route",
    cards: quadCards,
    broken: draft(quad, []),
    mended: draft(quad, [lineOf(1, 3, into3)]),
  },
  {
    name: "a side line that stops 2px before its card",
    kind: "loose-end",
    cards: quadCards,
    broken: draft(quad, [lineOf(1, 3, [[184, 72], [208, 72], [208, 272], [230, 272]])]),
    mended: draft(quad, [lineOf(1, 3, into3)]),
  },
  {
    name: "a side line that starts 6px after its card",
    kind: "loose-end",
    cards: quadCards,
    broken: draft(quad, [lineOf(1, 3, [[190, 72], [208, 72], [208, 272], [232, 272]])]),
    mended: draft(quad, [lineOf(1, 3, into3)]),
  },
  {
    name: "a drop line that does not reach its card",
    kind: "loose-end",
    cards: cardsOf("1:a 2:b"),
    broken: draft({ 1: boxAt(0, 40), 2: boxAt(0, 140) }, [lineOf(1, 2, [[36, 104], [36, 138]], true, "drop")]),
    mended: draft({ 1: boxAt(0, 40), 2: boxAt(0, 140) }, [lineOf(1, 2, [[36, 104], [36, 140]], true, "drop")]),
  },
];

describe("R141~R147: the checks of a layout", () => {
  for (const c of brokenCases) {
    it(`R145: finds ${c.name} and passes the mended layout`, () => {
      const wires = wiresOfRoutes(c.mended.routes);
      expect(kindsOf(problemsOf(c.broken, c.cards, wires))).toContain(c.kind);
      expect(problemsOf(c.mended, c.cards, wires)).toEqual([]);
    });
  }

  it("R147: lines of unconfirmed links over one vertical stretch are found, those of confirmed links are not a vertical overlap", () => {
    const [vertical, shared] = [brokenCases[5]!, brokenCases[6]!];
    expect(kindsOf(problemsOf(vertical.broken, vertical.cards, wiresOfRoutes(vertical.mended.routes)))).toContain("vertical-overlap");
    expect(kindsOf(problemsOf(shared.broken, shared.cards, wiresOfRoutes(shared.mended.routes)))).not.toContain("vertical-overlap");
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
    if (r() < 0.08 && steps.length < 97) {
      const owner = heads.at(-1)!;
      const groupId = ++id;
      steps.push(group(groupId, owner));
      const count = Math.min(1 + Math.floor(r() * 5), 98 - steps.length); // at most 99 steps in all
      for (let i = 0; i < count; i++) {
        const childId = ++id;
        const childRepo = r() < 0.3 ? anyRepo() : repo;
        steps.push(child(childId, groupId, i, childRepo, { reason: reason(0.9) }));
        repoOf.set(childId, childRepo);
        connect(owner, childId);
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

/** The same with the triggers, from the function that the screen calls. */
function triggerViewOf(model: FlowModel, { toggles, open }: View): { cards: LayoutCard[]; wires: LayoutWire[]; layout: FlowLayout } {
  const openGroups = new Set(open ? model.cards.filter((c) => c.kind === "group").map((c) => c.id) : []);
  const show = { showOther: toggles, showDetached: toggles };
  const { cards, wires } = viewOf(model, { toggles, open });
  const { triggers } = visibleFlow(model, show);
  return {
    cards: [...triggers.map((t): LayoutCard => ({ id: t.id, lane: OUTSIDE_LANE, scope: t.scope, height: CARD_H })), ...cards],
    wires: [...triggers.map(triggerWire), ...wires],
    layout: layoutOf(model, { openGroups, ...show }),
  };
}

const closed: View = { toggles: false, open: false };
const everything: View = { toggles: true, open: true };
const views: View[] = [closed, { toggles: true, open: false }, { toggles: false, open: true }, everything];

/** Cards of up to three lanes with links in any direction. */
function randomCards(rand: () => number): { lanes: string[]; cards: LayoutCard[]; wires: LayoutWire[] } {
  const count = 3 + Math.floor(rand() * 9);
  const lanes = ["a", "b", "c"].slice(0, 1 + Math.floor(rand() * 3));
  const cards = Array.from({ length: count }, (_, i): LayoutCard => ({
    id: i + 1,
    lane: lanes[Math.floor(rand() * lanes.length)]!,
    scope: i > 0 && rand() < 0.15 ? "detached" : "main",
    height: CARD_H,
  }));
  const wires: LayoutWire[] = [];
  for (let i = 0; i < count * 1.7; i++) {
    const [from, to] = [1 + Math.floor(rand() * count), 1 + Math.floor(rand() * count)];
    if (from !== to && !wires.some((w) => w.from === from && w.to === to)) wires.push({ from, to, confirmed: rand() < 0.4 });
  }
  return { lanes, cards, wires };
}

/** A model whose groups make some of its cards go round (the steps of a stored flow never do), with steps of another entry and detached ones. */
function cyclicModel(rand: () => number): FlowModel {
  const count = 6 + Math.floor(rand() * 6);
  const oneOf = (from: number, to: number): number => from + Math.floor(rand() * (to - from + 1));
  const steps = Array.from({ length: count }, (_, i) => step(i + 1, rand() < 0.6 ? "api" : "worker"));
  const links: ReturnType<typeof link>[] = [];
  const connect = (from: number, to: number): void => {
    if (from !== to && !links.some((l) => l.fromStepId === from && l.toStepId === to)) links.push(link(from, to, rand() < 0.6 ? null : "string_missing"));
  };
  for (let i = 2; i <= count; i++) connect(oneOf(1, i - 1), i);
  // Nothing leads to the children, so the way from them back to the steps before their owner is no circle of steps.
  const owner = oneOf(1, count);
  steps.push(group(50, owner), ...Array.from({ length: 4 }, (_, i) => child(51 + i, 50, i, "api")));
  for (let id = 60; id < 65; id++) {
    steps.push(step(id, rand() < 0.4 ? "api" : "worker"));
    connect(id === 60 || rand() < 0.5 ? oneOf(51, 54) : id - 1, id);
    connect(id, oneOf(1, owner));
  }
  for (let id = 80; id < 86; id++) {
    steps.push(step(id, rand() < 0.6 ? "api" : "worker"));
    connect(id, oneOf(2, count));
    if (rand() < 0.5) connect(id, oneOf(2, count));
  }
  return buildFlowModel(flowGraph({ steps, links, entries: [entry(1, "main"), entry(80, "other"), entry(81, "other"), entry(82, "other")] }), null);
}

/**
 * A flow of 2..4 parts, the first from the main entry and each later one from another entry or from nothing. Most have a
 * group that makes their cards go round, and most lead to an earlier part, so that a toggle can move a part by a column.
 */
function partsModel(rand: () => number): FlowModel {
  const upTo = (n: number): number => Math.floor(rand() * n);
  const repo = (): string => (rand() < 0.7 ? "api" : "worker");
  const trigger = (): Trigger | null => (rand() < 0.4 ? { kind: "schedule", name: "nightly", line: null } : null);
  const steps: ReturnType<typeof step>[] = [];
  const links: ReturnType<typeof link>[] = [];
  const entries: ReturnType<typeof entry>[] = [];
  const connect = (from: number, to: number): void => {
    if (from !== to && !links.some((l) => l.fromStepId === from && l.toStepId === to)) links.push(link(from, to));
  };
  const before: number[] = [];
  const count = 2 + upTo(3);
  for (let part = 1; part <= count; part++) {
    const chain = Array.from({ length: 1 + upTo(5) }, (_, i) => part * 100 + i);
    steps.push(...chain.map((id) => step(id, repo())));
    for (const id of chain.slice(1)) connect(id - 1, id);
    if (rand() < 0.7) {
      const owner = upTo(chain.length);
      const [groupId, first, second] = [part * 100 + 20, part * 100 + 21, part * 100 + 22];
      steps.push(group(groupId, chain[owner]!), child(first, groupId, 0, repo()), child(second, groupId, 1, repo()));
      if (rand() < 0.6) connect(chain[owner]!, second);
      for (const id of Array.from({ length: 1 + upTo(6) }, (_, i) => part * 100 + 30 + i)) {
        steps.push(step(id, repo()));
        connect(first, id);
        connect(id, chain[upTo(owner + 1)]!);
        if (rand() < 0.5) connect(chain[0]!, id);
      }
    }
    if (part > 1 && rand() < 0.7) connect(chain[upTo(chain.length)]!, before[upTo(before.length)]!);
    before.push(...chain);
    if (part === 1 || rand() < 0.5) entries.push(entry(chain[0]!, part === 1 ? "main" : "other", trigger()));
  }
  if (rand() < 0.5) entries.reverse();
  if (rand() < 0.5) steps.reverse();
  return buildFlowModel(flowGraph({ steps, links, entries }), null);
}

/** The x and row of every main path card: the place it has to keep whatever the view shows. */
const mainPlaces = (model: FlowModel, layout: FlowLayout): Map<number, [x: number, row: number]> =>
  new Map(model.cards.filter((c) => c.scope === "main").map((c) => [c.id, [layout.boxes.get(c.id)!.x, layout.boxes.get(c.id)!.row]]));

/** mainPlaces for every setting of the two toggles. */
const placesOfToggles = (model: FlowModel): Map<number, [x: number, row: number]>[] =>
  [[false, false], [true, false], [false, true], [true, true]].map(([showOther, showDetached]) =>
    mainPlaces(model, layoutOf(model, { openGroups: new Set(), showOther: showOther!, showDetached: showDetached! })));

/** The bounds that the boxes and lanes of a layout give. */
function boundsOf(layout: FlowLayout): FlowLayout["bounds"] {
  const boxes = [...layout.boxes.values()];
  const x = Math.min(...boxes.map((b) => b.x));
  const last = layout.lanes.at(-1)!;
  return { x, y: 0, width: Math.max(...boxes.map((b) => b.x + b.width)) - x, height: last.y + last.height };
}

describe("R141~R147: layout of the shop flow", () => {
  const model = buildFlowModel(shopGraph(), null);
  const shopViews = [closed, { toggles: false, open: true }, { toggles: true, open: false }].map((v) => viewOf(model, v));

  it("R143: the shop is 1,808px wide and its bounds follow its boxes and lanes", () => {
    expect(shopViews[0]!.layout.bounds.width).toBe(1808);
    for (const v of shopViews) expect(v.layout.bounds).toEqual(boundsOf(v.layout));
  });

  it("R145: the three views of the shop have no problem", () => {
    for (const v of shopViews) expect(problemsOf(v.layout, v.cards, v.wires)).toEqual([]);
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
    expect(layoutFlow(["a"], [], [])).toEqual({ boxes: new Map(), lanes: [], routes: [], parts: [], bounds: { x: 0, y: 0, width: 0, height: 0 } });
  });

  it("R143: a link that goes back to an earlier card is drawn as exactly one back line", () => {
    const flow = flowGraph({ steps: [step(1), step(2), step(3), step(4, "other")], links: [link(1, 2), link(2, 3), link(3, 1), link(3, 4)], entries: [entry(1, "main")] });
    const v = viewOf(buildFlowModel(flow, null), closed);
    expect(v.layout.routes.filter((r) => r.kind === "back").map(idOf)).toEqual(["3>1"]);
    expect(problemsOf(v.layout, v.cards, v.wires)).toEqual([]);
  });

  it("R389: a line back to a card with another card below it goes around that card", () => {
    const cards = cardsOf("1:web 2:web 3:web 4:api");
    const wires = wiresOf("1>2 1>3 2>4 4>2");
    const layout = layoutFlow(["web", "api"], cards, wires);
    expect(layout.routes.find((r) => idOf(r) === "4>2")!.kind).toBe("back");
    expect([layout.boxes.get(3)!.col, layout.boxes.get(3)!.row]).toEqual([1, 1]); // card 3 is the one in the way
    expect(problemsOf(layout, cards, wires)).toEqual([]);
  });

  it("R389: a line back in one row runs below all its cards, also an opened group between its ends", () => {
    const cards = cardsOf("1:a 2:a 3:a 4:b").map((c) => (c.id === 2 ? { ...c, height: cardHeight(3, true) } : c));
    const wires = wiresOf("1>2 2>3 3>1");
    const layout = layoutFlow(["a", "b"], cards, wires);
    expect(problemsOf(layout, cards, wires)).toEqual([]);
    const lowest = Math.max(...layout.routes.at(-1)!.points.map(([, y]) => y));
    expect(lowest).toBeGreaterThan(layout.boxes.get(2)!.y + cardHeight(3, true));
    expect(lowest).toBeLessThan(layout.lanes[0]!.height);
  });

  it("R389: lines back have a height and ends of their own, and the shorter one runs higher", () => {
    const cards = cardsOf("1:a 2:a 3:a 4:a");
    const wires = wiresOf("1>2 2>3 3>4 4>1 3>2? 4>3");
    const layout = layoutFlow(["a"], cards, wires);
    expect(problemsOf(layout, cards, wires)).toEqual([]);
    const height = (id: string): number => layout.routes.find((r) => idOf(r) === id)!.points[1]![1];
    expect(height("4>1")).toBeGreaterThan(height("3>2"));
    expect(height("4>1")).toBeLessThan(layout.lanes[0]!.height);
  });

  it("R389: lines back that share a card nest: the shorter one is higher, and no end of the longer one crosses it", () => {
    for (const [cards, wires] of [
      ["1:a 2:a 3:a 4:a", "1>2 2>3 3>4 3>1 4>1"],
      ["1:a 2:a 3:a 4:a", "1>2 2>3 3>4 4>1 4>2"],
      ["1:a 2:a 3:a 4:a 5:a", "1>2 2>3 3>4 4>5 3>1 5>3 5>1"],
    ] as const) {
      const layout = layoutFlow(["a"], cardsOf(cards), wiresOf(wires));
      const back = layout.routes.filter((r) => r.kind === "back");
      expect(back.length).toBeGreaterThan(1);
      expect(back.flatMap((a) => back.filter((b) => b !== a && segmentsOf(a).some((s) => segmentsOf(b).some((t) => cross(s, t)))).map((b) => `${idOf(a)} ${idOf(b)}`)), wires).toEqual([]);
    }
    // By where the lines run, not by where their cards are: 3>1 and 2>1 turn in the same gap.
    const layout = layoutFlow(["a", "b"], cardsOf("1:a 2:b 3:b"), wiresOf("3>1 2>1 2>3 1>2"));
    expect(longerAbove(layout)).toEqual([]);
  });

  it("R389: however many lines meet at a card or in a gap, each can be told from the next; the lines ahead keep their turns", () => {
    const many = Array.from({ length: 12 }, (_, i) => i + 2);
    const cards = cardsOf(["1:a", "14:a", ...many.map((id) => `${id}:b`)].join(" "));
    const ahead = `1>14 ${many.map((id) => `14>${id}`).join(" ")}`;
    const wires = wiresOf(`${ahead} ${many.map((id) => `${id}>1?`).join(" ")}`);
    const layout = layoutFlow(["a", "b"], cards, wires);
    expect(problemsOf(layout, cards, wires)).toEqual([]);
    const back = layout.routes.filter((r) => r.kind === "back");
    expect(back).toHaveLength(12);
    const turns = back.map((r) => r.points[2]![0]).sort((a, b) => a - b);
    expect(Math.min(...turns.slice(1).map((x, i) => x - turns[i]!))).toBe(8);
    const ends = back.map((r) => r.points.at(-1)![0]).sort((a, b) => a - b);
    expect(Math.min(...ends.slice(1).map((x, i) => x - ends[i]!))).toBeGreaterThan(8);
    // The gap is wider for them, and only that one.
    const without = layoutFlow(["a", "b"], cards, wiresOf(ahead));
    const x = (l: FlowLayout, id: number): number => l.boxes.get(id)!.x;
    expect(x(without, 14) - x(without, 1)).toBe(COL_W);
    expect(x(layout, 14) - x(layout, 1)).toBeGreaterThan(COL_W + 11 * 8 - 24);
    const turnOf = (l: FlowLayout, id: string): number => {
      const r = l.routes.find((o) => idOf(o) === id)!;
      return l.boxes.get(r.to)!.x - r.points[1]![0];
    };
    for (const id of many) expect(turnOf(layout, `14>${id}`)).toBeCloseTo(turnOf(without, `14>${id}`));
  });

  it("R389: the bounds take in a line back that runs right of the last card", () => {
    const cards = cardsOf("1:a 2:b");
    const layout = layoutFlow(["a", "b"], cards, wiresOf("1>2 2>1"));
    expect(layout.boxes.get(2)!.col).toBe(0);
    const right = Math.max(...layout.routes.flatMap((r) => r.points.map(([x]) => x)));
    expect(right).toBeGreaterThan(CARD_W);
    expect(layout.bounds).toMatchObject({ x: 0, width: right });
  });

  it("R389: no line of a random flow with links back runs through a card or on a line back, and the cards keep their places", () => {
    const rand = seeded(20261224);
    let backs = 0;
    let turns = 0;
    for (let n = 0; n < 1500; n++) {
      const count = 3 + Math.floor(rand() * 10);
      const lanes = ["a", "b", "c"].slice(0, 1 + Math.floor(rand() * 3));
      const cards = Array.from({ length: count }, (_, i): LayoutCard => ({
        id: i + 1,
        lane: lanes[Math.floor(rand() * lanes.length)]!,
        scope: i > 0 && rand() < 0.15 ? "other" : "main",
        height: rand() < 0.2 ? cardHeight(1 + Math.floor(rand() * 4), true) : CARD_H,
      }));
      const wires: LayoutWire[] = [];
      for (let i = 0; i < count * 1.6; i++) {
        const [from, to] = [1 + Math.floor(rand() * count), 1 + Math.floor(rand() * count)];
        if (from !== to && !wires.some((w) => w.from === from && w.to === to)) wires.push({ from, to, confirmed: rand() < 0.7 });
      }
      const layout = layoutFlow(lanes, cards, wires);
      const problems = problemsOf(layout, cards, wires);
      // Two links ahead that cross may share a stretch (business-rules §3 of 2-5); a line back never does.
      const forward = new Set(layout.routes.filter((r) => r.kind !== "back").map(idOf));
      const known = (p: Problem): boolean => ["shared-stretch", "looks-connected"].includes(p.kind) && p.detail.split(" ").every((id) => !id.includes(">") || forward.has(id));
      expect(problems.filter((p) => !known(p)), `flow ${n}`).toEqual([]);
      expect(longerAbove(layout), `flow ${n}`).toEqual([]);
      const back = layout.routes.filter((r) => r.kind === "back");
      backs += back.length;
      turns += back.filter((r) => r.points.length === 6).length;
      const ahead = layoutFlow(lanes, cards, wires.filter((w) => !back.some((r) => r.from === w.from && r.to === w.to)));
      if (cards.every((c) => c.scope === "main")) for (const c of cards) expect([layout.boxes.get(c.id)!.col, layout.boxes.get(c.id)!.row], `flow ${n}`).toEqual([ahead.boxes.get(c.id)!.col, ahead.boxes.get(c.id)!.row]);
    }
    expect(backs).toBeGreaterThan(2000);
    expect(turns).toBeGreaterThan(1000);
  });

  it("R144, R389: a line that a toggle adds to a gap of lines back does not move the main path", () => {
    // A group card stands for its children, so the cards 1 > 2 > 5 > 1 go round although the steps do not.
    const flow = flowGraph({
      steps: [step(100), step(1), group(2, 1), child(3, 2, 0), step(5, "worker"), step(10), step(11), step(12), step(13), step(20), step(21)],
      links: [link(100, 1), link(100, 10), link(100, 11), link(10, 12), link(11, 13), link(3, 5), link(5, 1), link(20, 12, "string_missing"), link(21, 13, "string_missing")],
      entries: [entry(100, "main"), entry(20, "other")],
    });
    const model = buildFlowModel(flow, null);
    const places = [[false, false], [true, false], [false, true], [true, true]].map(([showOther, showDetached]) =>
      mainPlaces(model, layoutOf(model, { openGroups: new Set(), showOther: showOther!, showDetached: showDetached! })));
    expect(places[0]!.get(12)![0]).toBeGreaterThan(2 * COL_W);
    for (const p of places) expect(p).toEqual(places[0]);
  });

  it("R144, R389: neither does it in random flows with links back", () => {
    const rand = seeded(7);
    let wider = 0;
    for (let n = 0; n < 600; n++) {
      const model = cyclicModel(rand);
      const show = { openGroups: new Set<number>(), showOther: false, showDetached: false };
      const base = layoutOf(model, show);
      const all = [{ showOther: true }, { showDetached: true }, { showOther: true, showDetached: true }].map((o) => layoutOf(model, { ...show, ...o }));
      const cols = (l: FlowLayout) => model.cards.filter((c) => c.scope === "main").map((c) => l.boxes.get(c.id)!.col);
      const xs = (l: FlowLayout) => model.cards.filter((c) => c.scope === "main").map((c) => l.boxes.get(c.id)!.x);
      for (const l of all) expect([cols(l), xs(l)], `flow ${n}`).toEqual([cols(base), xs(base)]);
      if ([...base.boxes.values()].some((b) => b.x !== b.col * COL_W)) wider++;
    }
    expect(wider).toBeGreaterThan(20);
  });

  it("R144, R389: what a toggle adds before the main path does not change which of its lines is the one back", () => {
    const api = (id: number) => step(id, "api");
    const trigger: Trigger = { kind: "schedule", name: "nightly", line: null };
    // The cards 1 > 7 > 11 > 1 go round. The other entry comes first, with its trigger, and leads into the middle of them.
    const other = flowGraph({
      steps: [step(1, "web"), step(3, "web"), step(5, "worker"), api(7), group(11, 7), child(14, 11, 0, "api")],
      links: [link(5, 7), link(14, 1), link(3, 1), link(1, 7)],
      entries: [entry(5, "other", trigger), entry(3, "main")],
    });
    // The detached step 4 leads to 9, one of the cards 7 > 12 > 9 > 11 > 16 > 7 that go round.
    const detached = flowGraph({
      steps: [api(1), api(2), api(4), api(7), api(9), api(11), group(12, 7), child(13, 12, 0, "api"), group(16, 11), child(17, 16, 0, "api"), child(18, 16, 1, "api")],
      links: [link(1, 2), link(4, 9), link(2, 17), link(13, 9), link(18, 7), link(9, 11)],
      entries: [entry(1, "main")],
    });
    for (const flow of [other, detached]) {
      const places = placesOfToggles(buildFlowModel(flow, null));
      for (const p of places) expect(p).toEqual(places[0]);
    }
  });

  it.each([3, 7])("R144, R389: %i lines back whose gap changes with a toggle do not move the main path", (count) => {
    // The cards 21 > 22 > 30.. > 21 of the other entry go round, and the detached step 90 before them moves them by a column.
    const around = Array.from({ length: count }, (_, i) => 30 + i);
    const chain = [1, 2, 3, 4, 5, 6];
    const model = buildFlowModel(flowGraph({
      steps: [...[...chain, 20, 21, 90].map((id) => step(id, "api")), group(22, 21), child(23, 22, 0, "api"), child(24, 22, 1, "api"), ...around.map((id) => step(id, "worker"))],
      links: [...chain.slice(1).map((id) => link(id - 1, id)), link(20, 21), link(21, 24), link(90, 20), ...around.flatMap((id) => [link(23, id), link(id, 21), link(20, id)])],
      entries: [entry(1, "main"), entry(20, "other")],
    }), null);
    const places = placesOfToggles(model);
    for (const p of places) expect(p).toEqual(places[0]);
  });

  it("R144, R389: neither does any toggle in random flows of several parts that go round", () => {
    const rand = seeded(20261228);
    let backs = 0;
    for (let n = 0; n < 1000; n++) {
      const model = partsModel(rand);
      const places = placesOfToggles(model);
      for (const p of places) expect(p, `flow ${n}`).toEqual(places[0]);
      backs += layoutOf(model, { openGroups: new Set(), showOther: true, showDetached: true }).routes.filter((r) => r.kind === "back").length;
    }
    expect(backs).toBeGreaterThan(3000);
  });

  it("R389: a gap left of the first column is widened to the left", () => {
    // Card 2 stands left of the main path, and the lines back to it turn in the gap at its right.
    const cards = [...cardsOf("1:a"), ...cardsOf("2:a 3:a 4:a 5:b 6:b 7:b 8:b").map((c) => ({ ...c, scope: "other" as const }))];
    const layout = layoutFlow(["a", "b"], cards, wiresOf("2>3 3>4 4>1 5>6 6>7 7>8 8>2 3>5 3>6 7>2 6>2 5>2"));
    const col = (c: number): number | undefined => [...layout.boxes.values()].find((b) => b.col === c)?.x;
    expect(layout.boxes.get(1)).toMatchObject({ col: 0, x: 0 });
    expect(layout.routes.filter((r) => r.kind === "back" && r.points.length === 6).length).toBeGreaterThan(2);
    expect(Math.min(...[...layout.boxes.values()].map((b) => b.x - b.col * COL_W))).toBeLessThan(0);
    for (const [c, x] of [-1, -2, -3].map((c) => [c, col(c)] as const)) if (x !== undefined) expect(x).toBeLessThanOrEqual(c * COL_W);
    expect(problemsOf(layout, cards, wiresOf("2>3 3>4 4>1 5>6 6>7 7>8 8>2 3>5 3>6 7>2 6>2 5>2")).filter((p) => p.kind !== "shared-stretch")).toEqual([]);
  });

  it("R389: the gap right before the first column is widened to the left too", () => {
    // Two lines back go to card 4, which stands left of the main path, and turn in the gap between it and card 1.
    const cards = [...cardsOf("1:a"), ...cardsOf("2:b 3:a 4:b 5:b").map((c) => ({ ...c, scope: "other" as const }))];
    const wires = wiresOf("5>3 4>2 4>1 4>5 5>4 4>3 3>4");
    const layout = layoutFlow(["a", "b"], cards, wires);
    expect(layout.boxes.get(1)).toMatchObject({ col: 0, x: 0 });
    expect(layout.boxes.get(4)!.col).toBe(-1);
    expect(layout.boxes.get(4)!.x).toBeLessThan(-COL_W);
    expect(problemsOf(layout, cards, wires)).toEqual([]);
  });

  it("R389: lines that run below one row are 12px apart, so that a mark on one covers no other", () => {
    const cards = cardsOf("1:a 2:a 3:a 4:a 5:a");
    const layout = layoutFlow(["a"], cards, wiresOf("1>2 2>3 3>4 4>5 5>1? 5>2? 4>1? 4>2? 3>1?"));
    const ys = layout.routes.filter((r) => r.kind === "back").map((r) => r.points[1]![1]).sort((a, b) => a - b);
    expect(ys).toHaveLength(5);
    expect(ys.slice(1).map((y, i) => y - ys[i]!)).toEqual([12, 12, 12, 12]);
  });

  it("R390: no place on a line covers less than the one its mark has", () => {
    // Worse by the first of: another mark, a line nearer than 8px, a card, a line at the rim; then by how near the nearest line is.
    const costOf = (layout: FlowLayout, route: Route, before: Point[], p: Point): number => {
      const line = Math.min(12, ...layout.routes.filter((r) => r !== route).flatMap(segmentsOf).map((s) => distance(p, s)));
      const onCard = [...layout.boxes.values()].some((b) => p[0] + 12 > b.x + 0.01 && p[0] - 12 < b.x + b.width - 0.01 && p[1] + 12 > b.y + 0.01 && p[1] - 12 < b.y + b.height - 0.01);
      const onMark = before.some((m) => Math.abs(m[0] - p[0]) < 23.99 && Math.abs(m[1] - p[1]) < 23.99);
      return (onMark ? 1000 : 0) + (line < 7.99 ? 200 : 0) + (onCard ? 100 : 0) + (12 - line);
    };
    const rand = seeded(42);
    let marks = 0;
    const kinds = new Set<string>();
    // From each of four cards to each of four others, in one lane and in two: some marks have no place beside the ones before.
    const dense = ["a", "b"].map((second) => ({
      lanes: [...new Set(["a", second])],
      cards: cardsOf([1, 2, 3, 4, 5, 6, 7, 8].map((id) => `${id}:${id % 2 ? "a" : second}`).join(" ")),
      wires: wiresOf([1, 2, 3, 4].flatMap((from) => [5, 6, 7, 8].map((to) => `${from}>${to}?`)).join(" ")),
    }));
    for (const [n, { lanes, cards, wires }] of [...Array.from({ length: 200 }, () => randomCards(rand)), ...dense].entries()) {
      const layout = layoutFlow(lanes, cards, wires);
      const before: Point[] = [];
      for (const r of layout.routes.filter((o) => !o.confirmed)) {
        const mark = markPoint(layout, r);
        const got = costOf(layout, r, before, mark);
        const places = segmentsOf(r).flatMap(([a, b]) => {
          const steps = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2);
          return Array.from({ length: steps + 1 }, (_, i): Point => [a[0] + ((b[0] - a[0]) * i) / Math.max(1, steps), a[1] + ((b[1] - a[1]) * i) / Math.max(1, steps)]);
        });
        const best = Math.min(...places.map((p) => costOf(layout, r, before, p)));
        expect(got, `flow ${n}, ${idOf(r)} at ${mark}`).toBeLessThanOrEqual(best + 0.2);
        kinds.add(got < 0.01 ? "free" : got < 5 ? "rim" : got < 150 ? "card" : got < 250 ? "line" : got < 400 ? "both" : "mark");
        before.push(mark);
        marks++;
      }
    }
    expect(marks).toBeGreaterThan(1000);
    expect([...kinds].sort()).toEqual(expect.arrayContaining(["card", "free", "line", "mark", "rim"]));
  });

  it("R390: of the free places the mark has the one nearest to the middle of its line, on whichever stretch", () => {
    const long = lineOf(1, 4, [[184, 72], [400, 72], [400, 300], [800, 300]], false);
    const free = draft({ 1: boxAt(0, 40), 4: boxAt(800, 268) }, [long]);
    expect(markPoint(free, long)).toEqual([400, 278]); // 422 of 844px
    const crossing = lineOf(8, 9, [[300, 270], [500, 270]]);
    const crossed = draft({ 1: boxAt(0, 40), 4: boxAt(800, 268) }, [long, crossing]);
    expect(markPoint(crossed, long)).toEqual([400, 282]);
    const wide = lineOf(8, 9, [[300, 274], [500, 274]]);
    expect(markPoint(draft({ 1: boxAt(0, 40), 4: boxAt(800, 268) }, [long, wide]), long)).toEqual([400, 286]);
    const middle = lineOf(8, 9, [[300, 278], [500, 278]]);
    expect(markPoint(draft({ 1: boxAt(0, 40), 4: boxAt(800, 268) }, [long, middle]), long)).toEqual([400, 266]); // as near on both sides: the one nearer to the start
  });

  it("R390: the marks of two unconfirmed lines do not cover each other", () => {
    const layout = layoutFlow(["r0", "r2", "r1"], cardsOf("1:r0 2:r2 3:r1 4:r2"), wiresOf("1>2? 1>3? 2>4?"));
    const marks = layout.routes.map((r) => markPoint(layout, r));
    for (const [i, a] of marks.entries()) for (const b of marks.slice(i + 1)) expect(Math.abs(a[0] - b[0]) >= 24 || Math.abs(a[1] - b[1]) >= 24, `${a} ${b}`).toBe(true);
    expect(layout.routes.map((r) => markPoint(layout, r))).toEqual(marks); // asked again, the same places
  });

  it("R390: the mark covers no other line where its own has room for it", () => {
    const layout = layoutFlow(["a"], cardsOf("1:a 2:a 3:a 4:a"), wiresOf("1>2 2>3 3>4 4>2 4>1?"));
    const line = layout.routes.find((r) => idOf(r) === "4>1")!;
    const others = layout.routes.filter((r) => r !== line).flatMap(segmentsOf);
    expect(Math.min(...others.map((s) => distance(markPoint(layout, line), s)))).toBeGreaterThanOrEqual(12);
  });

  it("R390: without room the mark sits where it is farthest from the other lines", () => {
    const long = lineOf(1, 4, [[184, 72], [800, 72]], false);
    const beside = lineOf(1, 5, [[184, 77], [800, 77]]);
    const across = [480, 492, 504].map((x, i) => lineOf(8 + i, 9, [[x, 0], [x, 200]]));
    const layout = draft({ 1: boxAt(0, 40), 4: boxAt(800, 40) }, [long, beside, ...across]);
    const mark = markPoint(layout, long);
    expect(Math.min(...[beside, ...across].flatMap(segmentsOf).map((s) => distance(mark, s)))).toBe(5);
    expect(Math.abs(mark[0] - 492)).toBeLessThan(40);
  });

  it.each(["a tree", "a star with lines both ways"])("R169, R390: a hundred steps with all their links unconfirmed, as %s, get their marks in a small part of a second", (shape) => {
    const cards = Array.from({ length: 100 }, (_, i): LayoutCard => ({ id: i + 1, lane: `r${i % 4}`, scope: "main", height: CARD_H }));
    const rand = seeded(7);
    const wires = cards.slice(1).flatMap((c): LayoutWire[] => {
      if (shape !== "a tree") return [{ from: 1, to: c.id, confirmed: false }, { from: c.id, to: 1, confirmed: false }];
      const from = Math.max(1, Math.floor(c.id / 2));
      const second = 1 + Math.floor(rand() * (c.id - 1));
      return [from, ...(second === from ? [] : [second])].map((f) => ({ from: f, to: c.id, confirmed: false }));
    });
    expect(wires.length).toBeGreaterThan(180);
    const times = Array.from({ length: 5 }, () => {
      const layout = layoutFlow(["r0", "r1", "r2", "r3"], cards, wires);
      const from = performance.now();
      for (const r of layout.routes) markPoint(layout, r);
      return performance.now() - from;
    });
    expect(Math.min(...times)).toBeLessThan(250); // about 45ms on its own, a second before R390
  });

  it("R141: a lane without a visible card is left out and the order of the others stays", () => {
    const layout = layoutFlow(["a", "b", "c"], cardsOf("1:a 2:c"), []);
    expect(layout.lanes.map((l) => l.key)).toEqual(["a", "c"]);
  });

  it("R145: next steps of one card in the same lane get rows of their own (plan review 1)", () => {
    const cards = cardsOf("1:api 2:worker 3:worker 4:worker");
    const wires = wiresOf("1>2 2>4 1>3");
    const layout = layoutFlow(["api", "worker"], cards, wires);
    expect(layout.boxes.get(3)!.row).not.toBe(layout.boxes.get(4)!.row);
    expect(problemsOf(layout, cards, wires)).toEqual([]);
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
    const wires = wiresOf("1>2 1>3 3>4? 3>5? 3>6?");
    const layout = layoutFlow(["L0", "L1"], cards, wires);
    const marks = layout.routes.filter((r) => !r.confirmed).map((r) => markPoint(layout, r).join(","));
    expect(marks).toHaveLength(3);
    expect(new Set(marks).size).toBe(3);
    expect(problemsOf(layout, cards, wires)).toEqual([]);
  });

  it("R147: 9>5 and 11>6 share no stretch (plan review 4)", () => {
    const cards = cardsOf("4:L0 11:L0 5:L0 6:L0 14:L0 7:L0 8:L1 9:L1 10:L1");
    // 11>6 comes before 11>5: that order shows whether the turns of one gap are ordered (R147).
    const wires = wiresOf("4>11 6>14 11>6 11>5 7>8 8>6 9>5");
    const layout = layoutFlow(["L0", "L1"], cards, wires);
    const shared = problemsOf(layout, cards, wires).filter((p) => p.kind === "shared-stretch");
    expect(shared.filter((p) => p.detail.includes("9>5") && p.detail.includes("11>6"))).toEqual([]);
    expect(problemsOf(layout, cards, wires)).toEqual([]);
  });

  it("R147: the mark leaves the middle of a line when another line crosses close to it", () => {
    const long = lineOf(1, 4, [[184, 72], [800, 72]], false);
    const crossing = lineOf(8, 9, [[497, 0], [497, 200]]);
    const layout = draft({ 1: boxAt(0, 40), 4: boxAt(800, 40) }, [long, crossing]);
    const mark = markPoint(layout, long);
    expect(mark[1]).toBe(72);
    expect(distance(mark, segmentsOf(crossing)[0]!)).toBeGreaterThanOrEqual(8);
    expect(Math.abs(mark[0] - 492)).toBeLessThan(40); // and still near the middle
  });

  it("R147: the mark leaves the middle of a line when a card lies there", () => {
    const long = lineOf(1, 4, [[184, 72], [800, 72]], false);
    const layout = draft({ 1: boxAt(0, 40), 2: boxAt(400, 40), 4: boxAt(800, 40) }, [long]);
    const [x, y] = markPoint(layout, long);
    const covered = x + 12 > 400 && x - 12 < 584 && y + 12 > 40 && y - 12 < 104;
    expect(covered).toBe(false);
  });

  it("R142: a card that a main card leads to is placed as part of the main path, even when it is marked as another entry's", () => {
    const wires = wiresOf("1>2");
    const asOther: LayoutCard[] = [{ ...cardsOf("1:a")[0]! }, { ...cardsOf("2:a")[0]!, scope: "other" }];
    const asMain = cardsOf("1:a 2:a");
    expect(layoutFlow(["a"], asOther, wires)).toEqual(layoutFlow(["a"], asMain, wires));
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
    let marks = 0;
    let crowded = 0;
    for (let n = 0; n < FLOWS; n++) {
      const where = `seed ${SEED}, flow ${n}`;
      const flow = randomFlow(rand);
      const model = buildFlowModel(flow, null);
      expect(flow.steps.length, where).toBeLessThanOrEqual(99);
      expect(model.lanes.length, where).toBeLessThanOrEqual(6);
      const base = mainPlaces(model, viewOf(model, closed).layout);
      let shares = false;
      for (const view of views) {
        const v = viewOf(model, view);
        const problems = problemsOf(v.layout, v.cards, v.wires);
        expect(problems.filter((p) => p.kind !== "shared-stretch"), `${where}, view ${JSON.stringify(view)}`).toEqual([]);
        expect(mainPlaces(model, v.layout), `${where}, view ${JSON.stringify(view)}: the main path moved`).toEqual(base);
        expect(v.layout.bounds, `${where}, view ${JSON.stringify(view)}: bounds`).toEqual(boundsOf(v.layout));
        shares ||= problems.length > 0;
        for (const r of v.layout.routes.filter((r) => !r.confirmed)) {
          marks++;
          const mark = markPoint(v.layout, r);
          const others = v.layout.routes.filter((o) => o !== r).flatMap(segmentsOf);
          if (others.some((seg) => distance(mark, seg) < 8)) crowded++;
        }
      }
      if (shares) sharing++;
    }
    // A known remaining risk (business-rules §3): none of these 200 today, and at most one of 200 with the seeds 1 to 10.
    expect(sharing, `flows with a shared stretch, seed ${SEED}`).toBeLessThanOrEqual(5);
    // R147: a mark sits 8px off the other lines when it can. Today 1.6% do not; the plain middle of the line gives 21%.
    expect(crowded / marks, `marks within 8px of another line: ${crowded} of ${marks}`).toBeLessThanOrEqual(0.03);
  });

  it("2-9 R281, R282: with triggers in front of the entries the same flows have none of these problems either, and only the trigger can move the main path", () => {
    const rand = seeded(SEED);
    let triggers = 0;
    let turned = 0;
    for (let n = 0; n < FLOWS; n++) {
      const flow = randomFlow(rand);
      // Two of three entries: also a main path without a trigger next to other ones with it.
      const entries = flow.entries.map((e, i) => ({ ...e, trigger: (i + n) % 3 === 0 ? null : { kind: "event" as const, name: "t", line: null } }));
      const model = buildFlowModel({ ...flow, entries }, null);
      const base = mainPlaces(model, triggerViewOf(model, closed).layout);
      for (const view of views) {
        const where = `seed ${SEED}, flow ${n}, view ${JSON.stringify(view)}`;
        const { cards, wires, layout } = triggerViewOf(model, view);
        expect(problemsOf(layout, cards, wires).filter((p) => p.kind !== "shared-stretch"), where).toEqual([]);
        expect(mainPlaces(model, layout), `${where}: the main path moved`).toEqual(base);
        const outside = layout.routes.filter((r) => r.outside);
        expect(outside, where).toHaveLength(visibleFlow(model, { showOther: view.toggles, showDetached: view.toggles }).triggers.length);
        triggers += outside.length;
        turned += outside.filter((r) => r.kind === "side").length;
      }
    }
    // Both ways to draw the line are among them.
    expect(turned).toBeGreaterThan(50);
    expect(triggers - turned).toBeGreaterThan(50);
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
