// The flow diagram (2-5 R147, R163~R169). React Flow only moves the view and draws; every place comes from layout.ts.
import { createContext, memo, useCallback, useContext, useMemo, useRef } from "react";
import { Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, useViewport, ViewportPortal, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { FlowGraph } from "../../shared/api";
import { MARGIN, MARGIN_RIGHT } from "./camera";
import "./flow.css";
import { FlowEdge, SelectedWire, Tones, WireMark, wireName, type WireEdge } from "./FlowEdge";
import { keepFocus } from "./focus";
import type { Selection } from "./FlowScreen";
import { Icon } from "./icons";
import { markPoint, PORT_Y, wireIdOf, type FlowLayout } from "./layout";
import type { FlowCard, FlowModel } from "./model";
import { StepCard, type StepCardProps } from "./StepCard";
import { tonesOf } from "./tones";
import { useCamera } from "./useCamera";

export interface FlowCanvasProps {
  flow: FlowGraph;
  model: FlowModel;
  /** Of the cards on the screen; a card without a box is not drawn. */
  layout: FlowLayout;
  selection: Selection | null;
  openGroups: ReadonlySet<number>;
  repoName: (repoKey: string) => string;
  /** With the data-key of the card, child line or 「?」 that was pressed (R164). */
  onSelect: (selection: Selection, openerKey: string) => void;
  /** A press on an empty part of the diagram. */
  onClose: () => void;
  onToggleGroup: (groupId: number) => void;
  /** Whether the panel lies on it (R244). */
  covered?: boolean;
  /** Whether its size is not settled: the view waits (R243). */
  held?: boolean;
}

type CardNode = Node<{ card: FlowCard }, "step">;

/**
 * The drawn cards in visit order, the order of Tab (R164). Size and handles are given: React Flow would otherwise measure
 * each new node first and leave its lines out for that frame.
 */
export function stepNodes(model: FlowModel, layout: FlowLayout): CardNode[] {
  return model.cards.flatMap((card): CardNode[] => {
    const box = layout.boxes.get(card.id);
    if (!box) return [];
    return [{
      id: String(card.id),
      type: "step",
      position: { x: box.x, y: box.y },
      width: box.width,
      height: box.height,
      handles: [
        { type: "target", position: Position.Left, x: 0, y: PORT_Y },
        { type: "source", position: Position.Right, x: box.width, y: PORT_Y },
      ],
      domAttributes: { "aria-roledescription": undefined },
      data: { card },
    }];
  });
}

/** R147: the confirmed lines first. A line drawn later lies on top, so the dashes stay visible where two lines share a stretch. */
export function wireEdges(layout: FlowLayout): WireEdge[] {
  return layout.routes
    .toSorted((a, b) => Number(b.confirmed) - Number(a.confirmed))
    .map(({ from, to, confirmed, points }) => ({
      id: wireIdOf({ from, to }),
      type: "wire",
      source: String(from),
      target: String(to),
      domAttributes: { "aria-hidden": true, "aria-label": undefined, "aria-roledescription": undefined },
      data: { points, confirmed },
    }));
}

/** What the cards need beside their own content. A context and not node data, so that a selection builds no new nodes (R169). */
type CardContext = Pick<FlowCanvasProps, "openGroups" | "repoName" | "onToggleGroup"> & Pick<StepCardProps, "selectedStepId" | "onSelect">;
const Cards = createContext<CardContext | null>(null);

const StepNode = memo(function StepNode({ data: { card } }: NodeProps<CardNode>) {
  const { openGroups, selectedStepId, repoName, onSelect, onToggleGroup } = useContext(Cards)!;
  // A selection renders every StepNode, for the context, but only the StepCard that loses it and the one that gets it.
  const holdsSelection = card.id === selectedStepId || card.children.some((c) => c.id === selectedStepId);
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <StepCard card={card} open={openGroups.has(card.id)} selectedStepId={holdsSelection ? selectedStepId : null} repoName={repoName} onSelect={onSelect} onToggle={onToggleGroup} />
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
});

const nodeTypes = { step: StepNode };
const edgeTypes = { wire: FlowEdge };

/**
 * R165: what the library's props cannot change. Its root has `role="application"`, which turns off the reading keys of a
 * screen reader, and it wraps every line in an `<svg>` that is read as an image without a name.
 */
function fixRoles(root: HTMLDivElement | null): void {
  root?.setAttribute("role", "group");
  root?.querySelector(".react-flow__edges")?.setAttribute("aria-hidden", "true");
}

export function FlowCanvas(props: FlowCanvasProps) {
  return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>;
}

function Canvas({ flow, model, layout, selection, openGroups, repoName, onSelect, onClose, onToggleGroup, covered = false, held = false }: FlowCanvasProps) {
  const canvas = useRef<HTMLDivElement>(null);
  const { start, onFocus, onUserMove } = useCamera(canvas, { model, layout, openGroups }, selection, held || covered);
  const nodes = useMemo(() => stepNodes(model, layout), [model, layout]);
  const edges = useMemo(() => wireEdges(layout), [layout]);
  const marks = useMemo(() => {
    const wires = new Map(model.wires.map((w) => [w.id, w]));
    return layout.routes.filter((r) => !r.confirmed).map((r) => {
      const wire = wires.get(wireIdOf(r))!;
      return { wire, at: markPoint(layout, r), name: wireName(flow, model, wire) };
    });
  }, [flow, model, layout]);

  const tones = useMemo(() => tonesOf(flow, model, selection), [flow, model, selection]);
  const selectedStepId = selection?.kind === "step" ? selection.stepId : null;
  const selectedWireId = selection?.kind === "wire" ? selection.wireId : null;
  const selectStep = useCallback((stepId: number, key: string) => onSelect({ kind: "step", stepId }, key), [onSelect]);
  const cards = useMemo(() => ({ openGroups, selectedStepId, repoName, onSelect: selectStep, onToggleGroup }), [openGroups, selectedStepId, repoName, selectStep, onToggleGroup]);

  // The cards are buttons, so every key belongs to them. `disableKeyboardA11y` also keeps the nodes from pointing at the
  // library's English instructions; the texts stay in the page, hidden and without a reference. The key codes are off
  // because Space and Shift would otherwise change what a drag does.
  return (
    <div className="flow-canvas" inert={covered} ref={canvas} onFocus={onFocus} onMouseDownCapture={keepFocus}>
      {start && (
        <Cards value={cards}>
          <SelectedWire value={selectedWireId}>
            <Tones value={tones}>
              <ReactFlow
                ref={fixRoles}
                aria-label="흐름도"
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                defaultViewport={start}
                minZoom={0.15}
                maxZoom={1.5}
                panOnScroll
                zoomOnDoubleClick={false}
                nodesDraggable={false}
                nodesConnectable={false}
                nodesFocusable={false}
                edgesFocusable={false}
                elementsSelectable={false}
                disableKeyboardA11y
                deleteKeyCode={null}
                selectionKeyCode={null}
                multiSelectionKeyCode={null}
                panActivationKeyCode={null}
                onMoveStart={onUserMove}
                onMove={onUserMove}
                onPaneClick={onClose}
              >
                <Lanes lanes={layout.lanes} repoName={repoName} />
                <ViewportPortal>
                  {marks.map(({ wire, at, name }) => (
                    <WireMark key={wire.id} wire={wire} at={at} name={name} selected={wire.id === selectedWireId} onSelect={(wireId, key) => onSelect({ kind: "wire", wireId }, key)} />
                  ))}
                </ViewportPortal>
                <ZoomButtons bounds={layout.bounds} onZoom={onUserMove} />
              </ReactFlow>
            </Tones>
          </SelectedWire>
        </Cards>
      )}
    </div>
  );
}

/**
 * The lanes run over the whole width and their names stay at the left edge whatever the view, so they follow it only up
 * and down. Both lie behind the lines and cards: at a low zoom a name is taller than the room above the cards. Every card
 * has its repo in its own name (R165), so the names are hidden from assistive technology.
 */
function Lanes({ lanes, repoName }: { lanes: FlowLayout["lanes"]; repoName: FlowCanvasProps["repoName"] }) {
  const { y, zoom } = useViewport();
  return (
    <div className="lanes" aria-hidden="true">
      {lanes.map((l) => (
        <div key={l.key} className="lane" style={{ transform: `translateY(${l.y * zoom + y}px)`, height: l.height * zoom }}>
          <span className="lane-name">{repoName(l.key)}</span>
        </div>
      ))}
    </div>
  );
}

/** R163. The whole flow keeps the same margins as the first view. */
function ZoomButtons({ bounds, onZoom }: { bounds: FlowLayout["bounds"]; onZoom: (e: object) => void }) {
  const { zoomIn, zoomOut, fitBounds } = useReactFlow();
  const fit = () => fitBounds(bounds, { padding: { left: `${MARGIN}px`, right: `${MARGIN_RIGHT}px`, y: `${MARGIN / 2}px` } });
  return (
    <div className="zoom-buttons" role="group" aria-label="흐름도 보기 조절" onClick={onZoom}>
      <button type="button" className="zoom-button" aria-label="확대" onClick={() => void zoomIn()}><Icon name="plus" /></button>
      <button type="button" className="zoom-button" aria-label="축소" onClick={() => void zoomOut()}><Icon name="minus" /></button>
      <button type="button" className="zoom-button" aria-label="전체 보기" onClick={() => void fit()}><Icon name="fit" /></button>
    </div>
  );
}
