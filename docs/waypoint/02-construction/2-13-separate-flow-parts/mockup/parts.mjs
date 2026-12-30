// What 2-13 would add to the layout: the unconnected parts of a flow, each laid out alone and put below the one before.
import { Q } from "./data.mjs";

/** gap: only more room. head (recommended): a title above each part. */
export const SPLIT = Q.get("split") ?? "head";
const HEAD = { head: 48, gap: 0 }[SPLIT];
const GAP = { head: 40, gap: 88 }[SPLIT];

/** Cards that a line connects, in any direction, are one part. A part without a start is no part of its own: those come last, together. */
function partsOf(boxes, wires, starts) {
  const partOf = new Map(boxes.map((b) => [b.id, b.id]));
  const root = (id) => (partOf.get(id) === id ? id : root(partOf.get(id)));
  for (const w of wires) if (partOf.has(w.from) && partOf.has(w.to)) partOf.set(root(w.to), root(w.from));
  const parts = [...Map.groupBy(boxes, (b) => root(b.id)).values()];
  const hasStart = (part) => part.some((b) => starts.has(b.id));
  const rest = parts.filter((p) => !hasStart(p)).flat();
  const main = (part) => part.some((b) => b.scope === "main");
  return [...parts.filter(hasStart).sort((a, b) => Number(main(b)) - Number(main(a))), ...(rest.length > 0 ? [rest] : [])];
}

export function layoutParts(layoutFlow, laneOrder, boxes, wires, model) {
  const starts = new Map(model.entries.map((e) => [e.cardId, e]));
  const parts = SPLIT === "off" ? [boxes] : partsOf(boxes, wires, starts);
  if (parts.length < 2) return { ...layoutFlow(laneOrder, boxes, wires), parts: [] };
  const all = { boxes: new Map(), lanes: [], routes: [], parts: [] };
  let y = 0;
  for (const [i, part] of parts.entries()) {
    const ids = new Set(part.map((b) => b.id));
    // Its lanes in the order its own cards come in: another part may use the same repo first.
    const lanes = [...new Set([...laneOrder.slice(0, 1), ...part.map((b) => b.lane)])];
    const one = layoutFlow(lanes, part, wires.filter((w) => ids.has(w.from)));
    all.parts.push({ no: i + 1, y, title: part.flatMap((b) => starts.get(b.id)?.title ?? [])[0] ?? null });
    y += HEAD;
    for (const [id, box] of one.boxes) all.boxes.set(id, { ...box, y: box.y + y });
    for (const l of one.lanes) all.lanes.push({ ...l, y: l.y + y, part: i });
    for (const r of one.routes) all.routes.push({ ...r, points: r.points.map(([px, py]) => [px, py + y]) });
    y += one.bounds.height + GAP;
  }
  const xs = [...all.boxes.values()].flatMap((b) => [b.x, b.x + b.width]);
  const x = Math.min(...xs);
  return { ...all, bounds: { x, y: 0, width: Math.max(...xs) - x, height: y - GAP } };
}
