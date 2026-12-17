---
artifact: layout-reference
build-spec: 2-5-flow-screen
status: DRAFT
updated: 2026-12-17
---

# 배치 함수 참조 구현: 2-5 Flow Screen

> 인덱스: [index.md](index.md). 규칙은 [business-rules.md](business-rules.md)의 R141~R147이다. 이 문서는 계획 중 시험에서 동작을 확인한 코드를 담는다. 작업 3이 `src/web/flow/layout.ts`로 옮기며, 옮긴 뒤에는 레포의 코드가 원본이다.

## 1. 시험한 범위와 결과 (2026-12-17)

시험은 임시 폴더에서 했고 레포에는 코드를 넣지 않았다. 실행 환경은 Node 24다.

| 시험 | 결과 |
|---|---|
| 예제 shop, 두 갈래가 오가는 흐름, 단계 100개 흐름 5개, 30개 흐름 2개 | 카드 겹침 0, 카드를 지나가는 연결선 0 |
| 무작위 흐름 1,000개(단계 20~99개, 레인 2~6개, 다른 진입 단계 3~14개, 묶음 펼침 포함) | 겹침 0, 카드를 지나가는 연결선 0, 빠지거나 숫자가 아닌 좌표 0, 가장 오래 걸린 배치 8.2ms |
| 예제 shop에서 묶음을 펼치거나 다른 진입 경로를 보일 때 | 주 경로 카드의 가로 위치 변화 0개 |
| 아래 TypeScript 코드와 먼저 시험한 자바스크립트 코드의 비교(흐름 1,002개, 되돌아가는 연결이 있는 흐름 포함) | 카드, 연결선, 레인, 전체 크기가 모두 같음 |

카드를 지나가는지 검사할 때 되돌아가는 연결(`back`)은 뺐다. 되돌아가는 연결은 카드 아래로 돌지만, 여러 줄이 있는 레인에서는 아래 줄의 카드 뒤를 지날 수 있다. 이 경우는 business-rules §3의 남는 위험에 적었다.

## 2. 코드

```ts
// Lane layout of a flow (2-5 R141~R147). Pure: flow cards and wires in, coordinates out.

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
  kind: "side" | "drop" | "back";
  points: Point[];
}
export interface FlowLayout {
  boxes: Map<number, Box>;
  lanes: { key: string; y: number; height: number }[];
  routes: Route[];
  bounds: { x: number; y: number; width: number; height: number };
}

const keyOf = (w: LayoutWire): string => `${w.from}>${w.to}`;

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
    forward: known.filter((w) => !back.has(keyOf(w))),
  };
  // R143: a wire to the neighbour lane drops straight down (or up) inside one column. One whose column is occupied in
  // between becomes a normal wire and everything is placed again; the set only shrinks, so this ends.
  const drops = new Set(ctx.forward.filter((w) => isNeighbourLane(ctx, w)).map(keyOf));
  for (;;) {
    const p = place(ctx, drops);
    const blocked = ctx.forward.filter((w) => drops.has(keyOf(w)) && p.col.get(w.from) === p.col.get(w.to) && isBlocked(ctx, p, w));
    if (blocked.length === 0) return draw(ctx, p, known, back);
    for (const w of blocked) drops.delete(keyOf(w));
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
      } else if (state.get(w.to) === "open") closing.add(keyOf(w));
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
      col.set(w.to, Math.max(col.get(w.to)!, col.get(id)! + (drops.has(keyOf(w)) ? 0 : 1)));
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
        while (taken.get(lane)!.has(`${c},${r}`)) r++;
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
    if (!main.has(w.from) || !main.has(w.to) || !drops.has(keyOf(w)) || col.get(w.from) !== col.get(w.to)) continue;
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

  // Wires into the same column turn at different x, 8px apart per target.
  const turnsIn = new Map<number, number>();
  const turnOf = new Map<number, number>();
  const routes = wires.map((w): Route => {
    const s = boxes.get(w.from)!;
    const t = boxes.get(w.to)!;
    if (back.has(keyOf(w))) {
      const x1 = s.x + DROP_X * 2;
      const x2 = t.x + DROP_X * 2;
      const y = Math.max(s.y + s.height, t.y + t.height) + 12;
      return { ...w, kind: "back", points: [[x1, s.y + s.height], [x1, y], [x2, y], [x2, t.y + t.height]] };
    }
    if (s.col === t.col) {
      const x = s.x + DROP_X;
      return { ...w, kind: "drop", points: s.y < t.y ? [[x, s.y + s.height], [x, t.y]] : [[x, s.y], [x, t.y + t.height]] };
    }
    if (!turnOf.has(w.to)) {
      const n = turnsIn.get(t.col) ?? 0;
      turnsIn.set(t.col, n + 1);
      turnOf.set(w.to, n);
    }
    const x = t.x - 18 - (turnOf.get(w.to)! % 3) * 8;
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
```
