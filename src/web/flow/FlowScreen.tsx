import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import { getJson } from "../api";
import { NO_EXTRAS, openFlow, snippetReader, type FlowExtras, type FlowLoad, type FlowReader } from "./data";
import { DetailPanel } from "./DetailPanel";
import { FlowCanvas } from "./FlowCanvas";
import { FlowHeader } from "./FlowHeader";
import { cardHeight, layoutFlow } from "./layout";
import { buildFlowModel, repoNameOf, visibleFlow } from "./model";
import { Timeline } from "./Timeline";

export type State = { kind: "loading" } | FlowLoad;

export type Selection =
  | { kind: "step"; stepId: number }
  | { kind: "wire"; wireId: string }
  | { kind: "activity"; seq: number };

const BASE_TITLE = "code-flow-viewer";

/** Reads one flow and what comes after it (R130). `retrySessionView` reads the session view alone again. */
function useFlow(flowId: number) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [extras, setExtras] = useState<FlowExtras>(NO_EXTRAS);
  const [attempt, setAttempt] = useState(0);
  const reader = useRef<FlowReader>(null);

  useEffect(() => {
    setState({ kind: "loading" });
    setExtras(NO_EXTRAS);
    const opened = openFlow(getJson, flowId, { onLoad: setState, onExtras: (more) => setExtras((e) => ({ ...e, ...more })) });
    reader.current = opened;
    return () => opened.close();
  }, [flowId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const retrySessionView = useCallback(() => reader.current?.retrySessionView(), []);
  return { state, extras, retry, retrySessionView };
}

/** R129, R130: reads one flow and shows its header, diagram and timeline, and a panel for what is selected. */
export function FlowScreen({ flowId }: { flowId: number }) {
  const { state, extras, retry, retrySessionView } = useFlow(flowId);
  const heading = useRef<HTMLHeadingElement>(null);
  const main = useRef<HTMLElement>(null);

  const title = state.kind === "ok" ? state.graph.flow.title : null;
  useEffect(() => {
    if (title === null) return;
    document.title = `${title} · ${BASE_TITLE}`;
    heading.current?.focus();
    return () => {
      document.title = BASE_TITLE;
    };
  }, [title]);

  const onRetry = useCallback(() => {
    // The retry button disappears; keep keyboard focus on an element that stays.
    main.current?.focus();
    retry();
  }, [retry]);

  return <FlowScreenView state={state} extras={extras} onRetry={onRetry} onRetrySessionView={retrySessionView} mainRef={main} headingRef={heading} />;
}

export interface FlowScreenViewProps {
  state: State;
  extras: FlowExtras;
  onRetry: () => void;
  /** Reads the session view alone again (R130). */
  onRetrySessionView: () => void;
  mainRef?: Ref<HTMLElement>;
  headingRef?: Ref<HTMLHeadingElement>;
}

export function FlowScreenView({ state, extras, onRetry, onRetrySessionView, mainRef, headingRef }: FlowScreenViewProps) {
  return (
    <main className={state.kind === "ok" ? "flow-screen" : "page"} ref={mainRef} tabIndex={-1}>
      {state.kind === "loading" && <p role="status">흐름을 불러오는 중입니다.</p>}
      {state.kind === "no_session" && <p role="status">화면을 열려면 열기 명령을 실행하세요.</p>}
      {state.kind === "not_found" && (
        <>
          <p role="alert">흐름을 찾을 수 없습니다.</p>
          <p><a href="#/">첫 화면</a></p>
        </>
      )}
      {state.kind === "error" && (
        <>
          <p role="alert" className="problem">흐름을 불러오지 못했습니다.</p>
          <button type="button" onClick={onRetry}>다시 시도</button>
        </>
      )}
      {state.kind === "ok" && <LoadedFlow load={state} extras={extras} onRetrySessionView={onRetrySessionView} headingRef={headingRef} />}
    </main>
  );
}

/** A flow on the screen, with what is selected, opened and shown in it. */
function LoadedFlow({ load: { graph, run }, extras, onRetrySessionView, headingRef }: { load: Extract<FlowLoad, { kind: "ok" }> } & Pick<FlowScreenViewProps, "extras" | "onRetrySessionView" | "headingRef">) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<number>>(new Set());
  const [showOther, setShowOther] = useState(false);
  const [showDetached, setShowDetached] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);

  // R164: the one place that listens for Esc, which closes one thing at a time: the legend first.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Escape" && legendOpen) setLegendOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [legendOpen]);

  const { flow } = graph;
  // R130: the cards are drawn without the chips of changed code first and get them when the answer comes.
  const codeStatus = extras.codeStatus?.kind === "ok" ? extras.codeStatus.value : null;
  const repoName = useMemo(() => repoNameOf(run), [run]);
  const model = useMemo(() => buildFlowModel(flow, codeStatus), [flow, codeStatus]);
  // R169: a selection must not lay the flow out again.
  const layout = useMemo(() => {
    const { cards, wires } = visibleFlow(model, { showOther, showDetached });
    const boxes = cards.map((c) => ({ id: c.id, lane: c.lane, scope: c.scope, height: cardHeight(c.children.length, openGroups.has(c.id)) }));
    return layoutFlow(model.lanes, boxes, wires);
  }, [model, openGroups, showOther, showDetached]);

  const panelTitle = useRef<HTMLHeadingElement>(null);
  /** A button of the panel goes with its panel, unlike a card or an item of the timeline, so it has its own way to select. */
  const selectFromPanel = useCallback((next: Selection) => setSelection(next), []);

  const readSnippet = useMemo(() => snippetReader(getJson, flow.id), [flow.id]);

  const toggleGroup = useCallback((id: number) => {
    setOpenGroups((open) => {
      const next = new Set(open);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  return (
    <>
      <FlowHeader
        flow={flow}
        run={run}
        model={model}
        codeStatus={extras.codeStatus}
        latestFlows={extras.latest}
        showOther={showOther}
        showDetached={showDetached}
        onShowOther={setShowOther}
        onShowDetached={setShowDetached}
        legendOpen={legendOpen}
        onLegendOpen={setLegendOpen}
        headingRef={headingRef}
      />
      {flow.steps.length === 0 ? (
        <p className="flow-empty">이 흐름에는 단계가 없습니다.</p>
      ) : (
        <FlowCanvas
          flow={flow}
          model={model}
          layout={layout}
          selection={selection}
          openGroups={openGroups}
          repoName={repoName}
          onSelect={setSelection}
          onToggleGroup={toggleGroup}
        />
      )}
      {selection && (
        <DetailPanel
          flow={flow}
          model={model}
          selection={selection}
          repoName={repoName}
          codeStatus={extras.codeStatus}
          sessionView={extras.sessionView}
          onRetrySessionView={onRetrySessionView}
          readSnippet={readSnippet}
          onSelect={selectFromPanel}
          onClose={() => setSelection(null)}
          titleRef={panelTitle}
        />
      )}
      <Timeline
        flow={flow}
        items={model.timeline}
        sessionView={extras.sessionView}
        onRetrySessionView={onRetrySessionView}
        selection={selection}
        onSelect={setSelection}
      />
    </>
  );
}
