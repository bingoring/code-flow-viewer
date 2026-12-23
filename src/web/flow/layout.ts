// Lane layout of a flow (2-5 R141~R147, 2-9 R281, R282). Pure: flow cards and wires in, coordinates out.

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
/** Side links turn between these distances left of the card they enter, at most 8px apart. */
const TURN_FROM = 16;
const TURN_TO = 40;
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
export interface FlowLayout {
  boxes: Map<number, Box>;
  lanes: { key: string; y: number; height: number }[];
  routes: Route[];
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

/** R141. `laneOrder` decides the lane order; a lane without cards is left out. Cards keep their input order on ties. */
export function layoutFlow(laneOrder: string[], cards: LayoutCard[], wires: LayoutWire[]): FlowLayout {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const known = wires.filter((w) => w.from !== w.to && byId.has(w.from) && byId.has(w.to));
  if (cards.length === 0) return { boxes: new Map(), lanes: [], routes: [], bounds: { x: 0, y: 0, width: 0, height: 0 } };
  const laneKeys = laneOrder.filter((k) => cards.some((c) => c.lane === k));
  const back = closingWires(cards, known);
  const ctx: Ctx = {
    cards,
    byId,
    laneKeys,
    laneNo: new Map(laneKeys.map((k, i) => [k, i])),
    main: reachFromMain(cards, known),
    forward: known.filter((w) => !back.has(wireIdOf(w))),
  };
  // R143: a wire to the neighbour lane drops straight down (or up) inside one column. One whose column is occupied in
  // between becomes a normal wire and everything is placed again; the set only shrinks, so this ends.
  const drops = new Set(ctx.forward.filter((w) => isNeighbourLane(ctx, w)).map(wireIdOf));
  for (;;) {
    const p = place(ctx, drops);
    const blocked = ctx.forward.filter((w) => drops.has(wireIdOf(w)) && p.col.get(w.from) === p.col.get(w.to) && isBlocked(ctx, p, w));
    if (blocked.length === 0) return draw(ctx, p, known, back);
    for (const w of blocked) drops.delete(wireIdOf(w));
  }
}

/** R142: whatever a main card leads to belongs to the main path too. */
function reachFromMain(cards: LayoutCard[], wires: LayoutWire[]): Set<number> {
  const main = new Set(cards.filter((c) => c.scope === "main").map((c) => c.id));
  for (const id of main) for (const w of wires) if (w.from === id) main.add(w.to);
  return main;
}

/** The wires that close a cycle in a depth-first walk over the cards in input order. */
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

function connectedParts(ids: Set<number>, wires: LayoutWire[]): Set<number>[] {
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

/** R146, R147: rows and columns to pixels. Every card of a lane row starts at the same y, so an opened group keeps the main path straight. */
function draw(ctx: Ctx, p: Placement, wires: LayoutWire[], back: Set<string>): FlowLayout {
  const boxes = new Map<number, Box>();
  const lanes: FlowLayout["lanes"] = [];
  let laneY = 0;
  for (const key of ctx.laneKeys) {
    const mine = ctx.cards.filter((c) => c.lane === key);
    let y = laneY + LANE_TOP;
    for (let r = 0; r < p.rowCount.get(key)!; r++) {
      const inRow = mine.filter((c) => p.row.get(c.id) === r);
      for (const c of inRow) boxes.set(c.id, { x: p.col.get(c.id)! * COL_W, y, width: CARD_W, height: c.height, col: p.col.get(c.id)!, row: r });
      y += Math.max(0, ...inRow.map((c) => c.height)) + ROW_GAP;
    }
    const height = y - ROW_GAP + LANE_BOTTOM - laneY;
    lanes.push({ key, y: laneY, height });
    laneY += height + LANE_GAP;
  }

  // R147: the confirmed wires into one card share a turn; every unconfirmed wire gets its own. Turns of one gap never share an x.
  const turnKey = (w: LayoutWire): string => (w.confirmed ? `${w.to}` : `${w.to}<${w.from}`);
  const turnsIn = new Map<number, string[]>();
  for (const w of wires) {
    const t = boxes.get(w.to)!;
    if (back.has(wireIdOf(w)) || boxes.get(w.from)!.col === t.col) continue;
    const keys = turnsIn.get(t.col) ?? [];
    if (!keys.includes(turnKey(w))) keys.push(turnKey(w));
    turnsIn.set(t.col, keys);
  }
  const turning = wires.filter((w) => !back.has(wireIdOf(w)) && boxes.get(w.from)!.col !== boxes.get(w.to)!.col);
  for (const [c, keys] of turnsIn) {
    const enters = new Map<string, number>();
    const leaves = new Map<string, Set<number>>();
    for (const w of turning) {
      const s = boxes.get(w.from)!;
      const t = boxes.get(w.to)!;
      if (t.col !== c) continue;
      const k = turnKey(w);
      enters.set(k, t.y);
      if (s.y !== t.y) (leaves.get(k) ?? leaves.set(k, new Set()).get(k)!).add(s.y);
    }
    turnsIn.set(c, orderTurns(keys, enters, leaves));
  }
  const turnX = (w: LayoutWire, t: Box): number => {
    const keys = turnsIn.get(t.col)!;
    return t.x - TURN_FROM - keys.indexOf(turnKey(w)) * Math.min(8, (TURN_TO - TURN_FROM) / Math.max(1, keys.length - 1));
  };
  const routes = wires.map((w): Route => {
    const s = boxes.get(w.from)!;
    const t = boxes.get(w.to)!;
    if (back.has(wireIdOf(w))) {
      const x1 = s.x + DROP_X * 2;
      const x2 = t.x + DROP_X * 2;
      const y = Math.max(s.y + s.height, t.y + t.height) + 12;
      return { ...w, kind: "back", points: [[x1, s.y + s.height], [x1, y], [x2, y], [x2, t.y + t.height]] };
    }
    if (s.col === t.col) {
      const x = s.x + (w.outside ? DROP_OUTSIDE_X : DROP_X);
      return { ...w, kind: "drop", points: s.y < t.y ? [[x, s.y + s.height], [x, t.y]] : [[x, s.y], [x, t.y + t.height]] };
    }
    const x = turnX(w, t);
    const y1 = s.y + PORT_Y;
    const y2 = t.y + PORT_Y;
    const end: Point = [t.x, y2];
    return { ...w, kind: "side", points: y1 === y2 ? [[s.x + s.width, y1], end] : [[s.x + s.width, y1], [x, y1], [x, y2], end] };
  });

  const all = [...boxes.values()];
  const minX = Math.min(...all.map((b) => b.x));
  const maxX = Math.max(...all.map((b) => b.x + b.width));
  return { boxes, lanes, routes, bounds: { x: minX, y: 0, width: maxX - minX, height: laneY - LANE_GAP } };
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

/**
 * R147: where the "?" button of an unconfirmed wire sits: the point of its line nearest to the middle that is at least 8px
 * away from every other line and leaves the cards uncovered. Without such a point only the lines count, then the middle.
 */
export function markPoint(layout: FlowLayout, route: Route): Point {
  const others = layout.routes.filter((r) => r !== route).flatMap(segmentsOf);
  const points = segmentsOf(route).flatMap(([a, b]): Point[] => {
    const n = Math.max(1, Math.ceil((Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1])) / 4));
    return Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
  });
  const half = MARK_SIZE / 2;
  const alone = (p: Point) => others.every((s) => distance(p, s) >= 8);
  const uncovered = (p: Point) =>
    [...layout.boxes.values()].every((b) => p[0] + half <= b.x || p[0] - half >= b.x + b.width || p[1] + half <= b.y || p[1] - half >= b.y + b.height);
  const fromMiddle = points.map((p, i) => ({ p, d: Math.abs(i - (points.length - 1) / 2) })).sort((a, b) => a.d - b.d);
  const found = fromMiddle.find(({ p }) => alone(p) && uncovered(p)) ?? fromMiddle.find(({ p }) => alone(p)) ?? fromMiddle[0]!;
  return found.p;
}

function segmentsOf(r: Route): [Point, Point][] {
  return r.points.slice(1).map((p, i) => [r.points[i]!, p]);
}

/** Distance of a point to a horizontal or vertical segment. */
function distance([x, y]: Point, [a, b]: [Point, Point]): number {
  const dx = Math.max(Math.min(a[0], b[0]) - x, 0, x - Math.max(a[0], b[0]));
  const dy = Math.max(Math.min(a[1], b[1]) - y, 0, y - Math.max(a[1], b[1]));
  return Math.hypot(dx, dy);
}
