// The flow diagram (2-5 R147, R163~R169). React Flow only moves the view and draws; every place comes from layout.ts.
import { createContext, memo, useCallback, useContext, useMemo, useRef } from "react";
import { Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, useViewport, ViewportPortal, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import type { FlowGraph } from "../../shared/api";
import { MARGIN, MARGIN_RIGHT } from "./camera";
import "./flow.css";
import { FlowEdge, SelectedWire, WireMark, wireName, type WireEdge } from "./FlowEdge";
import type { Selection } from "./FlowScreen";
import { Icon } from "./icons";
import { markPoint, PORT_Y, type FlowLayout } from "./layout";
import type { FlowCard, FlowModel } from "./model";
import { StepCard, type StepCardProps } from "./StepCard";
import { useCamera } from "./useCamera";

export interface FlowCanvasProps {
  flow: FlowGraph;
  model: FlowModel;
  /** Of the cards on the screen; a card without a box is not drawn. */
  layout: FlowLayout;
  selection: Selection | null;
  openGroups: ReadonlySet<number>;
  repoName: (repoKey: string) => string;
  onSelect: (selection: Selection | null) => void;
  onToggleGroup: (groupId: number) => void;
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
      id: `${from}>${to}`,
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
  // Only the card that holds the selection hears of it; the others stay as they are.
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

function Canvas({ flow, model, layout, selection, openGroups, repoName, onSelect, onToggleGroup }: FlowCanvasProps) {
  const canvas = useRef<HTMLDivElement>(null);
  const { start, onFocus } = useCamera(canvas, { model, layout, openGroups }, selection);
  const nodes = useMemo(() => stepNodes(model, layout), [model, layout]);
  const edges = useMemo(() => wireEdges(layout), [layout]);
  const marks = useMemo(() => {
    const wires = new Map(model.wires.map((w) => [w.id, w]));
    return layout.routes.filter((r) => !r.confirmed).map((r) => {
      const wire = wires.get(`${r.from}>${r.to}`)!;
      return { wire, at: markPoint(layout, r), name: wireName(flow, model, wire) };
    });
  }, [flow, model, layout]);

  const selectedStepId = selection?.kind === "step" ? selection.stepId : null;
  const selectedWireId = selection?.kind === "wire" ? selection.wireId : null;
  const selectStep = useCallback((stepId: number) => onSelect({ kind: "step", stepId }), [onSelect]);
  const cards = useMemo(() => ({ openGroups, selectedStepId, repoName, onSelect: selectStep, onToggleGroup }), [openGroups, selectedStepId, repoName, selectStep, onToggleGroup]);

  // The cards are buttons, so every key belongs to them: `disableKeyboardA11y` also leaves out the library's English
  // instructions, and the key codes are off because Space and Shift would otherwise change what a drag does.
  return (
    <div className="flow-canvas" ref={canvas} onFocus={onFocus}>
      {start && (
        <Cards value={cards}>
          <SelectedWire value={selectedWireId}>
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
              onPaneClick={() => onSelect(null)}
            >
              <LaneBands lanes={layout.lanes} />
              <ViewportPortal>
                {marks.map(({ wire, at, name }) => (
                  <WireMark key={wire.id} wire={wire} at={at} name={name} selected={wire.id === selectedWireId} onSelect={(wireId) => onSelect({ kind: "wire", wireId })} />
                ))}
              </ViewportPortal>
              <LaneNames lanes={layout.lanes} repoName={repoName} />
              <ZoomButtons bounds={layout.bounds} />
            </ReactFlow>
          </SelectedWire>
        </Cards>
      )}
    </div>
  );
}

/** The lanes run over the whole width whatever the view, so they follow it only up and down. */
function LaneBands({ lanes }: { lanes: FlowLayout["lanes"] }) {
  const { y, zoom } = useViewport();
  return (
    <div className="lane-bands">
      {lanes.map((l) => <div key={l.key} className="lane-band" style={{ transform: `translateY(${l.y * zoom + y}px)`, height: l.height * zoom }} />)}
    </div>
  );
}

/** The repo names stay at the left edge. Every card has its repo in its own name (R165), so they are hidden from assistive technology. */
function LaneNames({ lanes, repoName }: { lanes: FlowLayout["lanes"]; repoName: FlowCanvasProps["repoName"] }) {
  const { y, zoom } = useViewport();
  return (
    <div className="lane-names" aria-hidden="true">
      {lanes.map((l) => <span key={l.key} className="lane-name" style={{ transform: `translateY(${l.y * zoom + y}px)` }}>{repoName(l.key)}</span>)}
    </div>
  );
}

/** R163. The whole flow keeps the same margins as the first view. */
function ZoomButtons({ bounds }: { bounds: FlowLayout["bounds"] }) {
  const { zoomIn, zoomOut, fitBounds } = useReactFlow();
  const fit = () => fitBounds(bounds, { padding: { left: `${MARGIN}px`, right: `${MARGIN_RIGHT}px`, y: `${MARGIN / 2}px` } });
  return (
    <div className="zoom-buttons" role="group" aria-label="흐름도 보기 조절">
      <button type="button" className="zoom-button" aria-label="확대" onClick={() => void zoomIn()}><Icon name="plus" /></button>
      <button type="button" className="zoom-button" aria-label="축소" onClick={() => void zoomOut()}><Icon name="minus" /></button>
      <button type="button" className="zoom-button" aria-label="전체 보기" onClick={() => void fit()}><Icon name="fit" /></button>
    </div>
  );
}
