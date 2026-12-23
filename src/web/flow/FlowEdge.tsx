// The lines between the cards and the "?" button on an unconfirmed one (2-5 R147, R149, R165).
import { createContext, memo, useContext } from "react";
import type { Edge, EdgeProps } from "@xyflow/react";
import type { FlowGraph } from "../../shared/api";
import { REASON_LABELS } from "../../shared/verdicts";
import { Icon } from "./icons";
import { MARK_SIZE, type Point } from "./layout";
import type { FlowModel, FlowWire } from "./model";
import type { LineTones, Tone } from "./tones";

/** The id of an edge is the id of its FlowWire. A line from outside the code has none (2-9 R282). */
export type WireEdge = Edge<{ points: Point[]; confirmed: boolean; outside: boolean }, "wire">;

const CORNER = 8;
/** The line stops this far before the card; the arrow tip covers the rest. */
const TIP = { length: 8, half: 5, gap: 1 };

/** The path through the points of a route, with round corners, and the arrow tip at its end. Every segment is horizontal or vertical. */
export function wirePath(points: Point[]): { line: string; tip: string } {
  const [ex, ey] = points.at(-1)!;
  const [px, py] = points.at(-2)!;
  const dx = Math.sign(ex - px);
  const dy = Math.sign(ey - py);
  const back = (by: number): Point => [ex - dx * by, ey - dy * by];
  const line: Point[] = [...points.slice(0, -1), back(TIP.length - TIP.gap)];

  const length = (a: Point, b: Point): number => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
  const toward = (from: Point, to: Point, by: number): Point => [from[0] + Math.sign(to[0] - from[0]) * by, from[1] + Math.sign(to[1] - from[1]) * by];
  const d = line.slice(1, -1).map((corner, i) => {
    const before = line[i]!;
    const after = line[i + 2]!;
    const r = Math.min(CORNER, length(before, corner) / 2, length(corner, after) / 2);
    return `L${toward(corner, before, r)}Q${corner} ${toward(corner, after, r)}`;
  });

  const [bx, by] = back(TIP.length);
  return {
    line: `M${line[0]}${d.join("")}L${line.at(-1)}`,
    tip: `M${bx - dy * TIP.half},${by - dx * TIP.half}L${back(TIP.gap)}L${bx + dy * TIP.half},${by + dx * TIP.half}z`,
  };
}

/** The selected wire. A context and not edge data, so that a selection builds no new edges (R169). */
export const SelectedWire = createContext<string | null>(null);
/** The lines that stand out for the selection (2-9 R265). A context for the same reason. */
export const Tones = createContext<LineTones>(new Map());

export const FlowEdge = memo(function FlowEdge({ id, data }: EdgeProps<WireEdge>) {
  return <Wire {...data!} selected={useContext(SelectedWire) === id} tone={useContext(Tones).get(id)} />;
});

/** R149: one line, solid, dashed or, from outside the code, dotted, inside an `<svg>`. The legend draws its lines with it too (R155). */
export function Wire({ points, confirmed, outside, selected, tone }: { points: Point[]; confirmed: boolean; outside?: boolean; selected?: boolean; tone?: Tone }) {
  const { line, tip } = wirePath(points);
  const classes = ["wire", outside ? "is-outside" : !confirmed && "is-unsure", selected && "is-selected", tone && `is-${tone.side}`, tone && !tone.near && "is-far"];
  return (
    <g className={classes.filter(Boolean).join(" ")}>
      <path className="wire-line" d={line} />
      <path className="wire-tip" d={tip} />
    </g>
  );
}

/** R165: the name of the "?": the two cards the line joins and the reasons of its unconfirmed links, each once. */
export function wireName(flow: FlowGraph, model: FlowModel, wire: FlowWire): string {
  const nameOf = (id: number): string => model.cards.find((c) => c.id === id)!.name;
  const reasons = new Set(wire.links.map((i) => flow.links[i]!.verdict).flatMap((v) => (v.confirmed ? [] : [REASON_LABELS[v.reason]])));
  // R140: a line from an owner to its group may hold no link at all.
  if (wire.links.length === 0) reasons.add(REASON_LABELS.no_evidence);
  return `확인 안 된 연결: ${nameOf(wire.from)}에서 ${nameOf(wire.to)}(으)로. ${[...reasons].join(", ")}`;
}

/** Size and place of the "?" whose middle is at the given point. */
export const markStyle = ([x, y]: Point) => ({ width: MARK_SIZE, height: MARK_SIZE, transform: `translate(${x - MARK_SIZE / 2}px, ${y - MARK_SIZE / 2}px)` });

export interface WireMarkProps {
  wire: FlowWire;
  /** The middle of the button, in flow coordinates. */
  at: Point;
  name: string;
  selected: boolean;
  /** With the data-key of the button (R164). */
  onSelect: (wireId: string, openerKey: string) => void;
}

/** R149. `nopan` keeps React Flow from turning a press into a drag of the canvas. */
export function WireMark({ wire, at, name, selected, onSelect }: WireMarkProps) {
  const key = `wire:${wire.id}`;
  return (
    <button
      type="button"
      className="wire-mark nopan"
      style={markStyle(at)}
      data-key={key}
      aria-label={name}
      aria-pressed={selected}
      onClick={() => onSelect(wire.id, key)}
    >
      <Icon name="question" />
    </button>
  );
}
