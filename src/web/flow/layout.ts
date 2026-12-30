// Lane layout of a flow (2-5 R141~R147, 2-9 R281, R282). Pure: flow cards and wires in, coordinates out. A flow whose
// cards are not all connected is laid out part by part (./parts.ts).
import type { NodeKind } from "../../shared/analyzerSchema";

export const CARD_W = 184;
export const CARD_H = 64;
export const GAP_X = 48;
export const COL_W = CARD_W + GAP_X;
export const ROW_GAP = 24;
export const LANE_TOP = 40;
export const LANE_BOTTOM = 20;
export const LANE_GAP = 8;
/** Side links leave and enter a card this far below its top. */
export const PORT_Y = 32;
/** Drop links leave and enter a card this far right of its left edge. */
export const DROP_X = 36;
/** The line from outside the code comes down farther right, past a short name of the lane below (2-9 R282). */
export const DROP_OUTSIDE_X = 148;
/** The lane of what starts the flow from outside the code. No repo has this key. */
export const OUTSIDE_LANE = "\0outside";
/** Side links turn between these distances left of the card they enter, at most TURN_STEP apart. */
const TURN_FROM = 16;
const TURN_TO = 40;
const TURN_STEP = 8;
/** A line back runs this far below the cards of a row; every further one in the row TRACK lower: room for a "?" on each. */
const BACK_Y = 12;
const TRACK = 12;
/** Lines back leave and enter a card at its bottom between these distances from its left edge, at most 12px apart. */
const BACK_FROM = 72;
const BACK_TO = 176;
/** Size of the round button on an unconfirmed link. */
export const MARK_SIZE = 24;
/** An opened group lists its child steps below the card's own 64px, one every CHILD_STEP px, with CHILD_PAD below. */
export const CHILD_STEP = 36;
const CHILD_PAD = 8;
/** A child line is a little narrower than its card and leaves a gap to the next one. */
const CHILD_INSET = 8;
const CHILD_H = 32;

export type CardScope = "main" | "other" | "detached";
export interface LayoutCard {
  id: number;
  lane: string;
  height: number;
  scope: CardScope;
}
export interface LayoutWire {
  from: number;
  to: number;
  confirmed: boolean;
  /** From what is outside the code: neither confirmed nor not. */
  outside?: boolean;
}
export type Point = [x: number, y: number];
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  col: number;
  row: number;
}
export interface Route {
  from: number;
  to: number;
  confirmed: boolean;
  outside?: boolean;
  kind: "side" | "drop" | "back";
  points: Point[];
}
/** What an entry is called in the title of its part: the name of its trigger, or without one its step and the kind of that. */
export interface PartTitle {
  name: string;
  /** Null for the name of a trigger. */
  kind: NodeKind | null;
}
/** One of the parts of a flow that no line connects (2-13 R431). */
export interface LayoutPart {
  /** The upper end of the room for its title. */
  y: number;
  /** Its step cards in the order they are drawn, without its triggers. */
  cards: number[];
  /** Of its first entry, with the number of its other ones; null for what no entry leads to. */
  title: (PartTitle & { more: number }) | null;
  /** The data-key of its first card, which can be a trigger. */
  first: string;
}
export interface FlowLayout {
  boxes: Map<number, Box>;
  /** `part` is the index of the part a lane is in; a repo that two parts use has a lane in each. */
  lanes: { key: string; part: number; y: number; height: number }[];
  routes: Route[];
  /** Empty for a flow in one piece: it has no titles. */
  parts: LayoutPart[];
  bounds: { x: number; y: number; width: number; height: number };
}

/** R146: the height of a card; an opened group grows by its child lines. */
export function cardHeight(childCount: number, open: boolean): number {
  return open ? CARD_H + childCount * CHILD_STEP + CHILD_PAD : CARD_H;
}

/** R163: where the child line `index` of an opened group card sits, in flow coordinates. */
export function childBox(card: Box, index: number): { x: number; y: number; width: number; height: number } {
  return { x: card.x + CHILD_INSET, y: card.y + CARD_H + index * CHILD_STEP, width: card.width - 2 * CHILD_INSET, height: CHILD_H };
}

/** The id of the line between two cards: of its FlowWire, its route, its edge and its mark. */
export const wireIdOf = (w: { from: number; to: number }): string => `${w.from}>${w.to}`;

interface Ctx {
  cards: LayoutCard[];
  byId: Map<number, LayoutCard>;
  laneKeys: string[];
  laneNo: Map<string, number>;
  main: Set<number>;
  /** Wires without the ones that close a cycle. */
  forward: LayoutWire[];
}
interface Placement {
  col: Map<number, number>;
  row: Map<number, number>;
  rowCount: Map<string, number>;
}

export interface LayoutInput {
  /** Decides the order of the lanes; a lane without cards is left out. */
  laneOrder: string[];
  /** Cards keep this order on ties. */
  cards: LayoutCard[];
  wires: LayoutWire[];
}

/** By how much the gap left of a column is wider than GAP_X. */
export type Gaps = ReadonlyMap<number, number>;

/**
 * R389: the width of each gap that is enough for all of `views`: every part of the flow at every setting of the toggles.
 * With it no toggle moves a card of the main path (R144). The whole flow alone would not do: a toggle can move other
 * cards, and with them their lines back, to another gap.
 */
export function widestGaps(views: LayoutInput[]): Gaps {
  const gaps = new Map<number, number>();
  for (const v of views) for (const [gap, by] of widerGaps(arrange(v.laneOrder, v.cards, v.wires))) gaps.set(gap, Math.max(by, gaps.get(gap) ?? 0));
  return gaps;
}

/** R141: the places of cards that make up one part. Its gaps are at least as wide as `gaps` says. */
export function layoutFlow(laneOrder: string[], cards: LayoutCard[], wires: LayoutWire[], gaps: Gaps = new Map()): FlowLayout {
  if (cards.length === 0) return { boxes: new Map(), lanes: [], routes: [], parts: [], bounds: { x: 0, y: 0, width: 0, height: 0 } };
  return draw(arrange(laneOrder, cards, wires), gaps);
}

interface Arranged {
  ctx: Ctx;
  p: Placement;
  wires: LayoutWire[];
  isBack: (w: LayoutWire) => boolean;
  /** Per column, the turns of the lines ahead in the gap left of it. */
  turnsIn: Map<number, string[]>;
}

function arrange(laneOrder: string[], cards: LayoutCard[], wires: LayoutWire[]): Arranged {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const known = wires.filter((w) => w.from !== w.to && byId.has(w.from) && byId.has(w.to));
  const laneKeys = laneOrder.filter((k) => cards.some((c) => c.lane === k));
  const main = reachFromMain(cards, known);
  // The main path first: nothing leads out of it, so what a toggle adds does not change which of its lines go back (R144).
  const back = closingWires([...cards.filter((c) => main.has(c.id)), ...cards.filter((c) => !main.has(c.id))], known);
  const ctx: Ctx = {
    cards,
    byId,
    laneKeys,
    laneNo: new Map(laneKeys.map((k, i) => [k, i])),
    main,
    forward: known.filter((w) => !back.has(wireIdOf(w))),
  };
  // R143: a wire to the neighbour lane drops straight down (or up) inside one column. One whose column is occupied in
  // between becomes a normal wire and everything is placed again; the set only shrinks, so this ends.
  const drops = new Set(ctx.forward.filter((w) => isNeighbourLane(ctx, w)).map(wireIdOf));
  for (;;) {
    const p = place(ctx, drops);
    const blocked = ctx.forward.filter((w) => drops.has(wireIdOf(w)) && p.col.get(w.from) === p.col.get(w.to) && isBlocked(ctx, p, w));
    if (blocked.length === 0) {
      const isBack = (w: LayoutWire): boolean => back.has(wireIdOf(w));
      const turning = known.filter((w) => !isBack(w) && p.col.get(w.from) !== p.col.get(w.to));
      const turnsIn = new Map([...Map.groupBy(turning, (w) => p.col.get(w.to)!)].map(([c, of]) => [c, [...new Set(of.map(turnKey))]]));
      return { ctx, p, wires: known, isBack, turnsIn };
    }
    for (const w of blocked) drops.delete(wireIdOf(w));
  }
}

/** R147: the confirmed wires into one card share a turn; every unconfirmed wire gets its own. Turns of one gap never share an x. */
const turnKey = (w: LayoutWire): string => (w.confirmed ? `${w.to}` : `${w.to}<${w.from}`);

/** R142: whatever a main card leads to belongs to the main path too. */
function reachFromMain(cards: LayoutCard[], wires: LayoutWire[]): Set<number> {
  const main = new Set(cards.filter((c) => c.scope === "main").map((c) => c.id));
  for (const id of main) for (const w of wires) if (w.from === id) main.add(w.to);
  return main;
}

/** The wires that close a cycle in a depth-first walk over the cards in the order given. */
function closingWires(cards: LayoutCard[], wires: LayoutWire[]): Set<string> {
  const outgoing = Map.groupBy(wires, (w) => w.from);
  const state = new Map<number, "open" | "done">();
  const closing = new Set<string>();
  for (const c of cards) {
    if (state.has(c.id)) continue;
    const stack = [{ id: c.id, next: 0 }];
    state.set(c.id, "open");
    while (stack.length > 0) {
      const top = stack.at(-1)!;
      const w = outgoing.get(top.id)?.[top.next++];
      if (w === undefined) {
        state.set(top.id, "done");
        stack.pop();
      } else if (state.get(w.to) === "open") closing.add(wireIdOf(w));
      else if (!state.has(w.to)) {
        state.set(w.to, "open");
        stack.push({ id: w.to, next: 0 });
      }
    }
  }
  return closing;
}

function isNeighbourLane(ctx: Ctx, w: LayoutWire): boolean {
  const lane = (id: number) => ctx.laneNo.get(ctx.byId.get(id)!.lane)!;
  return ctx.main.has(w.from) === ctx.main.has(w.to) && Math.abs(lane(w.from) - lane(w.to)) === 1;
}

/** Longest-path column of each id; a drop wire has length 0, any other 1. */
function columns(ids: Set<number>, forward: LayoutWire[], drops: Set<string>): Map<number, number> {
  const wires = forward.filter((w) => ids.has(w.from) && ids.has(w.to));
  const outgoing = Map.groupBy(wires, (w) => w.from);
  const waiting = new Map([...ids].map((id) => [id, 0]));
  for (const w of wires) waiting.set(w.to, waiting.get(w.to)! + 1);
  const col = new Map([...ids].map((id) => [id, 0]));
  const ready = [...ids].filter((id) => waiting.get(id) === 0);
  for (const id of ready) {
    for (const w of outgoing.get(id) ?? []) {
      col.set(w.to, Math.max(col.get(w.to)!, col.get(id)! + (drops.has(wireIdOf(w)) ? 0 : 1)));
      waiting.set(w.to, waiting.get(w.to)! - 1);
      if (waiting.get(w.to) === 0) ready.push(w.to);
    }
  }
  return col;
}

function place(ctx: Ctx, drops: Set<string>): Placement {
  const { cards, byId, laneKeys, laneNo, main, forward } = ctx;
  const laneOf = (id: number) => byId.get(id)!.lane;
  const col = columns(main, forward, drops);
  const row = new Map<number, number>();
  const rowCount = new Map(laneKeys.map((k) => [k, 0]));
  const taken = new Map(laneKeys.map((k) => [k, new Set<string>()]));
  const order = new Map(cards.map((c, i) => [c.id, i]));

  // R145: rows, column by column. A card takes the row of its previous step in the same lane, else the first free one.
  const putRows = (ids: Set<number>): void => {
    if (ids.size === 0) return;
    const firstRow = new Map(rowCount); // cards placed later stay below the ones placed before
    const out = forward.filter((w) => ids.has(w.from));
    const last = Math.max(...[...ids].map((id) => col.get(id)!), ...out.map((w) => col.get(w.to)!));
    for (let c = Math.min(...[...ids].map((id) => col.get(id)!)); c <= last; c++) {
      // A wire that passes this column keeps its row free.
      for (const w of out) if (col.get(w.from)! < c && c < col.get(w.to)!) taken.get(laneOf(w.from))!.add(`${c},${row.get(w.from)}`);
      // A wire that turns off right before this column keeps its row for the next steps of the card it leaves: any other
      // card there would look like a next step too.
      const turning = out.filter((w) => col.get(w.from)! < c && col.get(w.to)! === c);
      const isFree = (id: number, r: number): boolean => {
        if (taken.get(laneOf(id))!.has(`${c},${r}`)) return false;
        const inRow = turning.filter((w) => laneOf(w.from) === laneOf(id) && row.get(w.from) === r);
        return inRow.length === 0 || inRow.some((w) => w.to === id);
      };
      const here = [...ids]
        .filter((id) => col.get(id) === c)
        .map((id) => {
          const base = firstRow.get(laneOf(id))!;
          const before = forward.filter((w) => w.to === id && row.has(w.from) && laneOf(w.from) === laneOf(id)).map((w) => row.get(w.from)!);
          return { id, want: before.length > 0 ? Math.max(base, Math.min(...before)) : base };
        })
        .sort((a, b) => a.want - b.want || order.get(a.id)! - order.get(b.id)!);
      for (const { id, want } of here) {
        const lane = laneOf(id);
        let r = want;
        while (!isFree(id, r)) r++;
        taken.get(lane)!.add(`${c},${r}`);
        row.set(id, r);
        rowCount.set(lane, Math.max(rowCount.get(lane)!, r + 1));
      }
    }
  };

  putRows(main);

  // R144: other cards get their own columns, shifted so that they end right before the step they join. They never change
  // a column of the main path, and they stay out of the columns a main drop wire runs through.
  const shut = new Set<string>();
  for (const w of forward) {
    if (!main.has(w.from) || !main.has(w.to) || !drops.has(wireIdOf(w)) || col.get(w.from) !== col.get(w.to)) continue;
    const upper = laneNo.get(laneOf(w.from))! < laneNo.get(laneOf(w.to))! ? w.from : w.to;
    shut.add(`${laneOf(upper)} ${col.get(upper)}`);
  }
  const rest = new Set(cards.filter((c) => !main.has(c.id)).map((c) => c.id));
  for (const part of connectedParts(rest, forward)) {
    const own = columns(part, forward, drops);
    const joins = forward.filter((w) => part.has(w.from) && main.has(w.to));
    let shift = joins.length > 0 ? Math.min(...joins.map((w) => col.get(w.to)! - 1 - own.get(w.from)!)) : 0;
    while ([...part].some((id) => shut.has(`${laneOf(id)} ${own.get(id)! + shift}`))) shift--;
    for (const id of part) col.set(id, own.get(id)! + shift);
  }
  putRows(rest);
  return { col, row, rowCount };
}

/** The ids that wires connect, in any direction, in the order of `ids`. */
export function connectedParts(ids: Set<number>, wires: LayoutWire[]): Set<number>[] {
  const seen = new Set<number>();
  const parts: Set<number>[] = [];
  for (const start of ids) {
    if (seen.has(start)) continue;
    const part = new Set([start]);
    for (const id of part) {
      for (const w of wires) {
        const next = w.from === id ? w.to : w.to === id ? w.from : undefined;
        if (next !== undefined && ids.has(next)) part.add(next);
      }
    }
    for (const id of part) seen.add(id);
    parts.push(part);
  }
  return parts;
}

/** A drop wire is blocked when another card of its column sits below its upper end or above its lower end. */
function isBlocked(ctx: Ctx, p: Placement, w: LayoutWire): boolean {
  const a = ctx.byId.get(w.from)!;
  const b = ctx.byId.get(w.to)!;
  const [upper, lower] = ctx.laneNo.get(a.lane)! < ctx.laneNo.get(b.lane)! ? [a, b] : [b, a];
  return ctx.cards.some(
    (k) =>
      k.id !== a.id &&
      k.id !== b.id &&
      p.col.get(k.id) === p.col.get(a.id) &&
      ((k.lane === upper.lane && p.row.get(k.id)! > p.row.get(upper.id)!) || (k.lane === lower.lane && p.row.get(k.id)! < p.row.get(lower.id)!)),
  );
}

/** How far left of a column the turns of the lines ahead into it are: `count` of them, the `i`th. */
const turnAt = (i: number, count: number): number => TURN_FROM + i * Math.min(TURN_STEP, (TURN_TO - TURN_FROM) / Math.max(1, count - 1));

/** R389: the column whose left gap a line back goes up or down in; null when its cards are in one row. */
const gapOf = (ctx: Ctx, p: Placement, w: LayoutWire): number | null => (rowKey(ctx, p, w.from) === rowKey(ctx, p, w.to) ? null : p.col.get(w.to)! + 1);

interface Columns {
  x: (col: number) => number;
  /** The x at which a line back goes up or down. */
  backX: Map<string, number>;
}

/** R389: the lines back that go up or down in each gap. */
function backInGaps({ ctx, p, wires, isBack }: Arranged): Map<number, string[]> {
  const inGap = new Map<number, string[]>();
  for (const w of wires) {
    const gap = isBack(w) ? gapOf(ctx, p, w) : null;
    if (gap !== null) push(inGap, gap, wireIdOf(w));
  }
  return inGap;
}

/** R389: how far left of the column the `i`th line back in its gap is: left of all turns, TURN_STEP apart. */
function backAt({ turnsIn }: Arranged, gap: number, i: number): number {
  const count = turnsIn.get(gap)?.length ?? 0;
  return (count === 0 ? TURN_FROM : turnAt(count - 1, count) + TURN_STEP) + i * TURN_STEP;
}

/** R389: by how much each gap is wider than GAP_X. Without lines back every column is COL_W wide. */
const widerGaps = (a: Arranged): Map<number, number> => new Map([...backInGaps(a)].map(([gap, ids]) => [gap, Math.max(0, backAt(a, gap, ids.length - 1) - TURN_TO)]));

function columnsOf(a: Arranged, atLeast: Gaps): Columns {
  const wider = widerGaps(a);
  for (const [gap, by] of atLeast) wider.set(gap, Math.max(by, wider.get(gap) ?? 0));
  // Column 0 stays at 0, also with columns left of it (R144).
  const x = (col: number): number => col * COL_W + [...wider].reduce((sum, [gap, by]) => sum + (gap > 0 && gap <= col ? by : gap <= 0 && gap > col ? -by : 0), 0);
  return { x, backX: new Map([...backInGaps(a)].flatMap(([gap, ids]) => ids.map((id, i) => [id, x(gap) - backAt(a, gap, i)] as const))) };
}

interface BackPlan {
  /** Per wire, the x of its two ends. */
  ends: Map<string, { leave: number; enter: number }>;
  /** Per row, the wires that run below it, from the top. */
  below: Map<string, string[]>;
}

/**
 * R389: a line back runs below the row of the card it leaves and below the row of the card it enters, and changes between
 * them in the gap right of the card it enters. No card is ever in its way, and it shares no stretch with another line:
 * that would read as a link between other cards.
 */
function planBack(ctx: Ctx, p: Placement, wires: LayoutWire[], { x, backX }: Columns): BackPlan {
  const plan: BackPlan = { ends: new Map(), below: new Map() };
  const atCard = new Map<number, { id: string; end: "leave" | "enter"; toward: number }[]>();
  for (const w of wires) {
    const id = wireIdOf(w);
    plan.ends.set(id, { leave: 0, enter: 0 });
    push(atCard, w.from, { id, end: "leave", toward: backX.get(id) ?? x(p.col.get(w.to)!) });
    push(atCard, w.to, { id, end: "enter", toward: backX.get(id) ?? x(p.col.get(w.from)!) });
  }
  for (const [card, ends] of atCard) {
    const left = x(p.col.get(card)!);
    const step = Math.min(12, (BACK_TO - BACK_FROM) / Math.max(1, ends.length - 1));
    // Lines to the left, then lines to the right; of either the longer one farther out from under the shorter one.
    ends.sort((a, b) => Number(a.toward > left) - Number(b.toward > left) || b.toward - a.toward);
    ends.forEach((e, i) => (plan.ends.get(e.id)![e.end] = left + BACK_FROM + i * step));
  }
  // The shorter one runs higher: the ends of a longer one are then beside it and do not cross it.
  const spans = new Map<string, { id: string; span: number }[]>();
  for (const w of wires) {
    const id = wireIdOf(w);
    const { leave, enter } = plan.ends.get(id)!;
    const between = backX.get(id);
    push(spans, rowKey(ctx, p, w.from), { id, span: Math.abs(leave - (between ?? enter)) });
    if (between !== undefined) push(spans, rowKey(ctx, p, w.to), { id, span: Math.abs(enter - between) });
  }
  for (const [row, of] of spans) plan.below.set(row, of.sort((a, b) => a.span - b.span).map((w) => w.id));
  return plan;
}

const rowKey = (ctx: Ctx, p: Placement, id: number): string => `${p.row.get(id)!} ${ctx.byId.get(id)!.lane}`;

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** R146, R147: rows and columns to pixels. Every card of a lane row starts at the same y, so an opened group keeps the main path straight. */
function draw(arranged: Arranged, atLeast: Gaps): FlowLayout {
  const { ctx, p, wires, isBack, turnsIn } = arranged;
  const boxes = new Map<number, Box>();
  const lanes: FlowLayout["lanes"] = [];
  const columns = columnsOf(arranged, atLeast);
  const plan = planBack(ctx, p, wires.filter(isBack), columns);
  const rowBottom = new Map<string, number>();
  let laneY = 0;
  for (const key of ctx.laneKeys) {
    const mine = ctx.cards.filter((c) => c.lane === key);
    let y = laneY + LANE_TOP;
    let under = 0; // what the lines below the last row need
    for (let r = 0; r < p.rowCount.get(key)!; r++) {
      const inRow = mine.filter((c) => p.row.get(c.id) === r);
      for (const c of inRow) boxes.set(c.id, { x: columns.x(p.col.get(c.id)!), y, width: CARD_W, height: c.height, col: p.col.get(c.id)!, row: r });
      y += Math.max(0, ...inRow.map((c) => c.height));
      rowBottom.set(`${r} ${key}`, y);
      under = BACK_Y + ((plan.below.get(`${r} ${key}`)?.length ?? 0) - 1) * TRACK;
      y += Math.max(ROW_GAP, under + BACK_Y);
    }
    const height = y - Math.max(ROW_GAP, under + BACK_Y) + Math.max(LANE_BOTTOM, under + TRACK) - laneY;
    lanes.push({ key, part: 0, y: laneY, height });
    laneY += height + LANE_GAP;
  }

  for (const [c, keys] of turnsIn) {
    const enters = new Map<string, number>();
    const leaves = new Map<string, Set<number>>();
    for (const w of wires) {
      const s = boxes.get(w.from)!;
      const t = boxes.get(w.to)!;
      if (isBack(w) || t.col !== c || s.col === c) continue;
      const k = turnKey(w);
      enters.set(k, t.y);
      if (s.y !== t.y) (leaves.get(k) ?? leaves.set(k, new Set()).get(k)!).add(s.y);
    }
    turnsIn.set(c, orderTurns(keys, enters, leaves));
  }
  const turnX = (key: string, col: number): number => {
    const keys = turnsIn.get(col)!;
    return columns.x(col) - turnAt(keys.indexOf(key), keys.length);
  };
  const routes = wires.map((w): Route => {
    const s = boxes.get(w.from)!;
    const t = boxes.get(w.to)!;
    if (isBack(w)) {
      const id = wireIdOf(w);
      const { leave, enter } = plan.ends.get(id)!;
      const between = columns.backX.get(id);
      const below = (card: number): number => {
        const row = rowKey(ctx, p, card);
        return rowBottom.get(row)! + BACK_Y + plan.below.get(row)!.indexOf(id) * TRACK;
      };
      const y1 = below(w.from);
      const y2 = below(w.to);
      const change: Point[] = between === undefined ? [] : [[between, y1], [between, y2]];
      return { ...w, kind: "back", points: [[leave, s.y + s.height], [leave, y1], ...change, [enter, y2], [enter, t.y + t.height]] };
    }
    if (s.col === t.col) {
      const x = s.x + (w.outside ? DROP_OUTSIDE_X : DROP_X);
      return { ...w, kind: "drop", points: s.y < t.y ? [[x, s.y + s.height], [x, t.y]] : [[x, s.y], [x, t.y + t.height]] };
    }
    const x = turnX(turnKey(w), t.col);
    const y1 = s.y + PORT_Y;
    const y2 = t.y + PORT_Y;
    const end: Point = [t.x, y2];
    return { ...w, kind: "side", points: y1 === y2 ? [[s.x + s.width, y1], end] : [[s.x + s.width, y1], [x, y1], [x, y2], end] };
  });

  const xs = [...[...boxes.values()].flatMap((b) => [b.x, b.x + b.width]), ...routes.flatMap((r) => r.points.map(([x]) => x))];
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  return { boxes, lanes, routes, parts: [], bounds: { x: minX, y: 0, width: maxX - minX, height: laneY - LANE_GAP } };
}

/**
 * R147: the turns of one gap from right to left. A turn that enters a row stays right of every turn that leaves that row:
 * the two lines then never share a stretch, which would read as a link between their far ends.
 */
function orderTurns(keys: string[], enters: Map<string, number>, leaves: Map<string, Set<number>>): string[] {
  const left = [...keys];
  const sorted: string[] = [];
  while (left.length > 0) {
    const next = left.findIndex((k) => left.every((o) => o === k || !leaves.get(k)?.has(enters.get(o)!)));
    sorted.push(...left.splice(Math.max(0, next), 1));
  }
  return sorted;
}

type Segment = [Point, Point];
const marks = new WeakMap<FlowLayout, Map<string, Point>>();

/**
 * R147, R390: where the "?" button of an unconfirmed wire sits: the point of its line nearest to the middle where the
 * button covers no other line, no card and none of the buttons before it. The places of one layout are worked out once.
 */
export function markPoint(layout: FlowLayout, route: Route): Point {
  let placed = marks.get(layout);
  if (!placed) {
    marks.set(layout, (placed = new Map()));
    const lines = layout.routes.map((r) => ({ route: r, segments: segmentsOf(r) }));
    for (const r of layout.routes) if (!r.confirmed && !r.outside) placed.set(wireIdOf(r), findMark(layout, r, lines, [...placed.values()]));
  }
  return placed.get(wireIdOf(route)) ?? findMark(layout, route, layout.routes.map((r) => ({ route: r, segments: segmentsOf(r) })), []);
}

/** The least distance from a "?" to another line that still tells which line it is on. */
const LINE_CLEAR = 8;

/** Something beside a stretch of a line: from where to where along the stretch, and how far off it. */
interface Beside {
  lo: number;
  hi: number;
  off: number;
}

function findMark(layout: FlowLayout, route: Route, lines: { route: Route; segments: Segment[] }[], before: Point[]): Point {
  const half = MARK_SIZE / 2;
  let length = 0;
  const stretches = segmentsOf(route).map(([a, b]) => {
    const [along, across] = a[1] === b[1] ? ([0, 1] as const) : ([1, 0] as const);
    const way = b[along] < a[along] ? -1 : 1;
    const size = Math.abs(b[along] - a[along]);
    const from = length;
    length += size;
    /** Adds what is nearer than `r` to the stretch. */
    const add = (to: Beside[], [c, d]: Segment, r: number): void => {
      const off = Math.max(0, Math.min(c[across], d[across]) - a[across], a[across] - Math.max(c[across], d[across]));
      if (off >= r) return;
      const [p, q] = [(c[along] - a[along]) * way, (d[along] - a[along]) * way];
      const [lo, hi] = p < q ? [p, q] : [q, p];
      if (lo < size + r && hi > -r) to.push({ lo, hi, off });
    };
    const near = { lines: [] as Beside[], cards: [] as Beside[], buttons: [] as Beside[] };
    for (const l of lines) if (l.route !== route) for (const s of l.segments) add(near.lines, s, half);
    for (const c of layout.boxes.values()) add(near.cards, [[c.x, c.y], [c.x + c.width, c.y + c.height]], half);
    for (const m of before) add(near.buttons, [m, m], MARK_SIZE);
    return { ...near, from, size, at: (t: number): Point => (along === 0 ? [a[0] + way * t, a[1]] : [a[0], a[1] + way * t]) };
  });

  /** The place nearest to the middle, of two the one nearer to the start, with no line nearer than `r` and, if asked for, on no card and no button. */
  const free = (r: number, noCard: boolean, noButton: boolean): Point | null => {
    let best = { away: Infinity, p: null as Point | null };
    for (const s of stretches) {
      const want = length / 2 - s.from;
      if (Math.max(-want, want - s.size) >= best.away) continue;
      const shut: [lo: number, hi: number][] = [];
      for (const l of s.lines) {
        if (l.off >= r) continue;
        const by = Math.sqrt(r * r - l.off * l.off);
        shut.push([l.lo - by, l.hi + by]);
      }
      if (noCard) for (const c of s.cards) shut.push([c.lo - half, c.hi + half]);
      if (noButton) for (const b of s.buttons) shut.push([b.lo - MARK_SIZE, b.hi + MARK_SIZE]);
      shut.sort((p, q) => p[0] - q[0]);
      let open = 0; // where the next free part can begin
      for (const [lo, hi] of [...shut, [s.size, Infinity] as const]) {
        if (lo >= open) {
          const t = Math.min(Math.max(want, open), Math.min(lo, s.size));
          if (Math.abs(t - want) < best.away) best = { away: Math.abs(t - want), p: s.at(t) };
        }
        open = Math.max(open, hi);
        if (open > s.size) break;
      }
    }
    return best.p;
  };
  /** The same as far from the other lines as it goes, between `lo` and `hi`. */
  const farthest = (lo: number, hi: number, noCard: boolean, noButton: boolean): Point | null => {
    let found = free(hi, noCard, noButton);
    if (found) return found;
    found = free(lo, noCard, noButton);
    for (let i = 0; found && i < 6; i++) {
      const r = (lo + hi) / 2;
      const p = free(r, noCard, noButton);
      if (p) [found, lo] = [p, r];
      else hi = r;
    }
    return found;
  };
  // R390: a line at the button's rim is less bad than a card, a card less than a line nearer than LINE_CLEAR, and another button worst.
  const least = (noButton: boolean): Point | null =>
    farthest(LINE_CLEAR, half, true, noButton) ??
    farthest(LINE_CLEAR, half, false, noButton) ??
    farthest(0, LINE_CLEAR, true, noButton) ??
    farthest(0, LINE_CLEAR, false, noButton);
  return least(true) ?? least(false)!;
}

function segmentsOf(r: Route): Segment[] {
  return r.points.slice(1).map((p, i) => [r.points[i]!, p]);
}

/** Distance of a point to a horizontal or vertical segment. */
function distance([x, y]: Point, [a, b]: Segment): number {
  const dx = Math.max(Math.min(a[0], b[0]) - x, 0, x - Math.max(a[0], b[0]));
  const dy = Math.max(Math.min(a[1], b[1]) - y, 0, y - Math.max(a[1], b[1]));
  return Math.hypot(dx, dy);
}
