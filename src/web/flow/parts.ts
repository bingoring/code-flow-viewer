// The parts of a flow that no line connects (2-13 R431~R437): each is laid out alone and put below the one before, with
// room for a title. Pure.
import { connectedParts, layoutFlow, OUTSIDE_LANE, type FlowLayout, type Gaps, type LayoutCard, type LayoutInput, type LayoutPart } from "./layout";
import type { FlowEntry } from "./model";

/** Room for the title above the lanes of a part, and free room below a part. */
export const PART_HEAD = 48;
export const PART_GAP = 40;

/** What one part is laid out from, and the entries that start in it. */
export interface ViewPart {
  input: LayoutInput;
  entries: FlowEntry[];
}

/**
 * R431, R433: the parts of what is on the screen, in the order of their first entries. Everything that no entry leads to
 * is one part, the last. `entries` are those on the screen, in their order. A view in one piece comes back as it is (R434).
 */
export function splitView(view: LayoutInput, entries: FlowEntry[]): ViewPart[] {
  const pieces = connectedParts(new Set(view.cards.map((c) => c.id)), view.wires).map((ids) => ({ ids, entries: entries.filter((e) => ids.has(e.cardId)) }));
  const started = pieces.filter((p) => p.entries.length > 0).sort((a, b) => entries.indexOf(a.entries[0]!) - entries.indexOf(b.entries[0]!));
  const rest = pieces.filter((p) => p.entries.length === 0).flatMap((p) => [...p.ids]);
  const parts = rest.length > 0 ? [...started, { ids: new Set(rest), entries: [] }] : started;
  if (parts.length < 2) return [{ input: view, entries }];
  return parts.map(({ ids, entries }) => {
    const cards = view.cards.filter((c) => ids.has(c.id));
    return { input: { laneOrder: lanesOf(cards), cards, wires: view.wires.filter((w) => ids.has(w.from) && ids.has(w.to)) }, entries };
  });
}

/** R435: the lanes of a part in the order its own cards come in, those of the main path first: another part may use the same repos in another order. */
const lanesOf = (cards: LayoutCard[]): string[] => [...new Set([OUTSIDE_LANE, ...cards.filter((c) => c.scope === "main").map((c) => c.lane), ...cards.map((c) => c.lane)])];

/**
 * R435, R437: the parts below one another. The first one lies where a flow in one piece lies and has its title above
 * that, so a toggle that brings in or takes away another part moves no card of the main path.
 */
export function layoutParts(parts: ViewPart[], gaps: Gaps): FlowLayout {
  const laidOut = parts.map(({ input, entries }) => ({ input, entries, layout: layoutFlow(input.laneOrder, input.cards, input.wires, gaps) }));
  if (laidOut.length === 1) return laidOut[0]!.layout;
  const all: Omit<FlowLayout, "bounds"> = { boxes: new Map(), lanes: [], routes: [], parts: [] };
  let y = -PART_HEAD;
  for (const [part, { input, entries, layout }] of laidOut.entries()) {
    all.parts.push(partAt(y, input, entries));
    y += PART_HEAD;
    for (const [id, box] of layout.boxes) all.boxes.set(id, { ...box, y: box.y + y });
    for (const lane of layout.lanes) all.lanes.push({ ...lane, part, y: lane.y + y });
    for (const route of layout.routes) all.routes.push({ ...route, points: route.points.map(([px, py]) => [px, py + y]) });
    y += layout.bounds.height + PART_GAP;
  }
  const left = Math.min(...laidOut.map(({ layout: { bounds } }) => bounds.x));
  const right = Math.max(...laidOut.map(({ layout: { bounds } }) => bounds.x + bounds.width));
  return { ...all, bounds: { x: left, y: -PART_HEAD, width: right - left, height: y - PART_GAP + PART_HEAD } };
}

function partAt(y: number, { cards, wires }: LayoutInput, entries: FlowEntry[]): LayoutPart {
  const steps = cards.filter((c) => c.lane !== OUTSIDE_LANE).map((c) => c.id);
  const trigger = wires.find((w) => w.outside && w.to === steps[0]);
  const [first, ...others] = entries;
  return {
    y,
    cards: steps,
    title: first ? { ...first.title, more: others.length } : null,
    // The card of a trigger has the id of its step with a minus (2-9 R281).
    first: trigger ? `trigger:${-trigger.from}` : `card:${steps[0]}`,
  };
}
