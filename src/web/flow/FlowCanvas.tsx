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
import { markPoint, OUTSIDE_LANE, PORT_Y, wireIdOf, type Box, type FlowLayout } from "./layout";
import type { FlowCard, FlowModel, FlowTrigger } from "./model";
import { PartJumps, PartTitles } from "./PartHeads";
import { cardsInOrder, partIntro } from "./parts";
import { StepCard, type StepCardProps } from "./StepCard";
import { tonesOf } from "./tones";
import { OUTSIDE_LABEL, TriggerCard } from "./TriggerCard";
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

/** `intro` is what the name of the first card of a part begins with (2-13 R446). */
type CardNode = Node<{ card: FlowCard; intro?: string }, "step">;
type TriggerNode = Node<{ trigger: FlowTrigger; intro?: string }, "trigger">;

/** What both kinds of nodes have: the place and size from the layout, and the two ports of the side links. */
const nodeAt = (id: number, { x, y, width, height }: Box) => ({
  id: String(id),
  position: { x, y },
  width,
  height,
  handles: [
    { type: "target" as const, position: Position.Left, x: 0, y: PORT_Y },
    { type: "source" as const, position: Position.Right, x: width, y: PORT_Y },
  ],
  domAttributes: { "aria-roledescription": undefined },
});

/**
 * The drawn cards in the order of Tab: part by part and in visit order (R164, 2-13 R438), each trigger right in front of
 * the step it starts (2-9 R283). Size and handles are given: React Flow would otherwise measure each new node first and
 * leave its lines out for that frame.
 */
export function stepNodes(model: FlowModel, layout: FlowLayout): (CardNode | TriggerNode)[] {
  const intros = new Map(layout.parts.map((p) => [p.first, partIntro(p.title)]));
  return cardsInOrder(model, layout).flatMap((card): (CardNode | TriggerNode)[] => {
    const triggers = model.triggers.filter((t) => t.cardId === card.id && layout.boxes.has(t.id));
    return [
      ...triggers.map((trigger): TriggerNode => ({ ...nodeAt(trigger.id, layout.boxes.get(trigger.id)!), type: "trigger", data: { trigger, intro: intros.get(`trigger:${trigger.stepId}`) } })),
      { ...nodeAt(card.id, layout.boxes.get(card.id)!), type: "step", data: { card, intro: intros.get(`card:${card.id}`) } },
    ];
  });
}

/** R147: the confirmed lines first. A line drawn later lies on top, so the dashes stay visible where two lines share a stretch. */
export function wireEdges(layout: FlowLayout): WireEdge[] {
  return layout.routes
    .toSorted((a, b) => Number(b.confirmed) - Number(a.confirmed))
    .map(({ from, to, confirmed, outside = false, points }) => ({
      id: wireIdOf({ from, to }),
      type: "wire",
      source: String(from),
      target: String(to),
      domAttributes: { "aria-hidden": true, "aria-label": undefined, "aria-roledescription": undefined },
      data: { points, confirmed, outside },
    }));
}

/** What the cards need beside their own content. A context and not node data, so that a selection builds no new nodes (R169). */
type CardContext = Pick<FlowCanvasProps, "openGroups" | "repoName" | "onToggleGroup"> &
  Pick<StepCardProps, "selectedStepId" | "onSelect"> & {
    /** The step whose trigger is selected. */
    selectedTrigger: number | null;
    onSelectTrigger: StepCardProps["onSelect"];
  };
const Cards = createContext<CardContext | null>(null);

const StepNode = memo(function StepNode({ data: { card, intro } }: NodeProps<CardNode>) {
  const { openGroups, selectedStepId, repoName, onSelect, onToggleGroup } = useContext(Cards)!;
  // A selection renders every StepNode, for the context, but only the StepCard that loses it and the one that gets it.
  const holdsSelection = card.id === selectedStepId || card.children.some((c) => c.id === selectedStepId);
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <StepCard card={card} intro={intro} open={openGroups.has(card.id)} selectedStepId={holdsSelection ? selectedStepId : null} repoName={repoName} onSelect={onSelect} onToggle={onToggleGroup} />
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
});

const TriggerNodeView = memo(function TriggerNodeView({ data: { trigger, intro } }: NodeProps<TriggerNode>) {
  const { selectedTrigger, onSelectTrigger } = useContext(Cards)!;
  return (
    <>
      <TriggerCard trigger={trigger} intro={intro} selected={trigger.stepId === selectedTrigger} onSelect={onSelectTrigger} />
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
});

const nodeTypes = { step: StepNode, trigger: TriggerNodeView };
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
  const { start, onFocus, onUserMove, showPart } = useCamera(canvas, { model, layout, openGroups }, selection, held || covered);
  const nodes = useMemo(() => stepNodes(model, layout), [model, layout]);
  const edges = useMemo(() => wireEdges(layout), [layout]);
  const marks = useMemo(() => {
    const wires = new Map(model.wires.map((w) => [w.id, w]));
    return layout.routes.filter((r) => !r.confirmed && !r.outside).map((r) => {
      const wire = wires.get(wireIdOf(r))!;
      return { wire, at: markPoint(layout, r), name: wireName(flow, model, wire) };
    });
  }, [flow, model, layout]);

  const tones = useMemo(() => tonesOf(flow, model, selection), [flow, model, selection]);
  const selectedStepId = selection?.kind === "step" ? selection.stepId : null;
  const selectedTrigger = selection?.kind === "trigger" ? selection.stepId : null;
  const selectedWireId = selection?.kind === "wire" ? selection.wireId : null;
  const selectStep = useCallback((stepId: number, key: string) => onSelect({ kind: "step", stepId }, key), [onSelect]);
  const selectTrigger = useCallback((stepId: number, key: string) => onSelect({ kind: "trigger", stepId }, key), [onSelect]);
  const cards = useMemo(
    () => ({ openGroups, selectedStepId, selectedTrigger, repoName, onSelect: selectStep, onSelectTrigger: selectTrigger, onToggleGroup }),
    [openGroups, selectedStepId, selectedTrigger, repoName, selectStep, selectTrigger, onToggleGroup],
  );

  // The cards are buttons, so every key belongs to them. `disableKeyboardA11y` also keeps the nodes from pointing at the
  // library's English instructions; the texts stay in the page, hidden and without a reference. The key codes are off
  // because Space and Shift would otherwise change what a drag does.
  return (
    <div className="flow-canvas" inert={covered} ref={canvas} onFocus={onFocus} onMouseDownCapture={keepFocus}>
      {start && (
        <Cards value={cards}>
          <SelectedWire value={selectedWireId}>
            <Tones value={tones}>
              {layout.parts.length > 0 && <PartJumps parts={layout.parts} canvas={canvas} onShow={showPart} />}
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
                <Lanes layout={layout} repoName={repoName} />
                <ViewportPortal>
                  {marks.map(({ wire, at, name }) => (
                    <WireMark key={wire.id} wire={wire} at={at} name={name} selected={wire.id === selectedWireId} onSelect={(wireId, key) => onSelect({ kind: "wire", wireId }, key)} />
                  ))}
                </ViewportPortal>
                <ZoomButtons layout={layout} onZoom={onUserMove} />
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
 * and down; so do the titles of the parts (2-13 R440). All of them lie behind the lines and cards: at a low zoom a name is
 * taller than the room above the cards. Every card has its repo in its own name (R165) and the first of a part its title
 * (R446), so both are hidden from assistive technology.
 */
function Lanes({ layout: { lanes, parts }, repoName }: { layout: FlowLayout; repoName: FlowCanvasProps["repoName"] }) {
  const { y, zoom } = useViewport();
  return (
    <div className="lanes" aria-hidden="true">
      {lanes.map((l) => (
        <div key={`${l.part} ${l.key}`} className="lane" style={{ transform: `translateY(${l.y * zoom + y}px)`, height: l.height * zoom }}>
          <span className="lane-name">{l.key === OUTSIDE_LANE ? OUTSIDE_LABEL : repoName(l.key)}</span>
        </div>
      ))}
      <PartTitles parts={parts} />
    </div>
  );
}

/** R163. The whole flow keeps the same margins as the first view, and more above a title, which grows upwards at a low zoom (2-13 R440). */
function ZoomButtons({ layout: { bounds, parts }, onZoom }: { layout: FlowLayout; onZoom: (e: object) => void }) {
  const { zoomIn, zoomOut, fitBounds } = useReactFlow();
  const fit = () => fitBounds(bounds, { padding: { left: `${MARGIN}px`, right: `${MARGIN_RIGHT}px`, top: `${parts.length > 0 ? MARGIN : MARGIN / 2}px`, bottom: `${MARGIN / 2}px` } });
  return (
    <div className="zoom-buttons" role="group" aria-label="흐름도 보기 조절" onClick={onZoom}>
      <button type="button" className="zoom-button" aria-label="확대" onClick={() => void zoomIn()}><Icon name="plus" /></button>
      <button type="button" className="zoom-button" aria-label="축소" onClick={() => void zoomOut()}><Icon name="minus" /></button>
      <button type="button" className="zoom-button" aria-label="전체 보기" onClick={() => void fit()}><Icon name="fit" /></button>
    </div>
  );
}
