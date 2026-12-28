// The parts of a flow that no line connects (2-13 R431~R437): each is laid out alone and put below the one before, with
// room for a title. Also which part is out of sight, and where the view goes to show one (R439~R446). Pure.
import { NODE_KIND_LABELS } from "../../shared/labels";
import { HEAD_MARGIN, MARGIN, revealViewport, type Rect, type Size, type Viewport } from "./camera";
import { connectedParts, layoutFlow, OUTSIDE_LANE, type FlowLayout, type Gaps, type LayoutCard, type LayoutInput, type LayoutPart } from "./layout";
import type { FlowCard, FlowEntry, FlowModel } from "./model";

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

/** R438: the drawn cards in the order they are drawn and Tab goes: part by part, in each in visit order. */
export function cardsInOrder(model: FlowModel, { parts, boxes }: FlowLayout): FlowCard[] {
  if (parts.length === 0) return model.cards.filter((c) => boxes.has(c.id));
  const byId = new Map(model.cards.map((c) => [c.id, c]));
  return parts.flatMap((p) => p.cards.map((id) => byId.get(id)!));
}

/** The title of what no entry leads to. */
export const DETACHED_TITLE = "시작점에서 이어지지 않는 단계";
/** R439: what stands in front of the name of the first entry. */
export const TITLE_START = "시작";
export const moreEntries = (more: number): string => `외 ${more}곳`;

/** R439: the title of a part as one text. */
export function titleText(title: LayoutPart["title"]): string {
  if (!title) return DETACHED_TITLE;
  return [TITLE_START, title.name, ...(title.kind ? [NODE_KIND_LABELS[title.kind]] : []), ...(title.more > 0 ? [moreEntries(title.more)] : [])].join(" ");
}

/** R446: what the name of the first card of a part begins with. The titles themselves are hidden from assistive technology. */
export function partIntro(title: LayoutPart["title"]): string {
  if (!title) return `${DETACHED_TITLE}, `;
  return `${title.name}${title.more > 0 ? ` ${moreEntries(title.more)}` : ""}에서 시작하는 묶음, `;
}

/** R440: a title keeps this height on the screen however far the diagram is zoomed out, and grows upwards for it. */
const TITLE_MIN = 28;
export const titleHeight = (zoom: number): number => Math.max(TITLE_MIN, PART_HEAD * zoom);
/** The upper end of a title on the screen when the diagram's origin is at 0. */
const titleTop = (part: LayoutPart, zoom: number): number => (part.y + PART_HEAD) * zoom - titleHeight(zoom);

/** Below this width the button at the upper edge lies over the start of a title that is at the top (R442). */
const NARROW = 640;
const UNDER_BUTTON = 52;
/** R442: the free room above the title of a part that the view goes to. The first part has no button above it. */
export const headRoom = (index: number, width: number): number => (index > 0 && width < NARROW ? UNDER_BUTTON : HEAD_MARGIN);

/** How much of the canvas a title needs at its lower and upper edge to be seen. */
const SEEN_BELOW = 40;
const SEEN_ABOVE = 32;

/** R443: the nearest parts whose titles are out of sight below and above, each null when there is none. */
export function edgeParts(parts: LayoutPart[], { y, zoom }: Viewport, { width, height }: Size): { above: number | null; below: number | null } {
  if (width === 0 || height === 0) return { above: null, below: null };
  const top = (p: LayoutPart): number => titleTop(p, zoom) + y;
  const below = parts.findIndex((p) => top(p) > height - SEEN_BELOW);
  const above = parts.findLastIndex((_, i) => i + 1 < parts.length && top(parts[i + 1]!) < headRoom(i + 1, width) + SEEN_ABOVE);
  return { above: above < 0 ? null : above, below: below < 0 ? null : below };
}

/**
 * The box that brings the title of a part into view together with the card `beside` it (R441, R445). It ends at the
 * title's own margin and is as wide as the card, so it moves nothing sideways that the card does not.
 */
export function headRect(parts: LayoutPart[], index: number, beside: Rect, zoom: number, { width }: Size): Rect {
  const part = parts[index]!;
  const y = (titleTop(part, zoom) + MARGIN - headRoom(index, width)) / zoom;
  return { x: beside.x, y, width: beside.width, height: part.y + PART_HEAD - y };
}

/** R443: the view that has the title of a part at the top, moved sideways only as far as its first card needs. */
export function partView(parts: LayoutPart[], index: number, first: Rect, now: Viewport, size: Size): Viewport {
  const at = { ...now, y: headRoom(index, size.width) - titleTop(parts[index]!, now.zoom) };
  return { ...at, x: (revealViewport(first, at, size) ?? at).x };
}
