import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type Ref, type RefObject } from "react";
import { getJson } from "../api";
import { NO_EXTRAS, openFlow, snippetReader, type FlowExtras, type FlowLoad, type FlowReader } from "./data";
import { DetailPanel } from "./DetailPanel";
import { FlowCanvas } from "./FlowCanvas";
import { FlowHeader } from "./FlowHeader";
import { cardHeight, layoutFlow } from "./layout";
import { buildFlowModel, repoNameOf, visibleFlow, type FlowModel } from "./model";
import { focusKeyOnClose, initialScreen, screenReducer, type ScreenAction, type ScreenState, type ToggledScope } from "./screenState";
import { Timeline, TIMELINE_TITLE_ID } from "./Timeline";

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
  headingRef?: RefObject<HTMLHeadingElement | null>;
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

/** The element with a data-key in the diagram or the timeline, or null when it is not on the screen. */
const keyed = (key: string): HTMLElement | null => document.querySelector(`[data-key="${key}"]`);

/**
 * R156, R164: the ways to select something and to close the panel. They differ in where the focus is once the panel is
 * there or gone: in a panel that opens, unless that was done from the timeline, and on what was selected when it closes.
 */
function useSelect(dispatch: (action: ScreenAction) => void, selection: Selection | null, model: FlowModel, flowTitle: FlowScreenViewProps["headingRef"]) {
  const panelTitle = useRef<HTMLHeadingElement>(null);
  const opener = useRef<string | null>(null);
  const focusNext = useRef<"panel" | "timeline" | "opener" | null>(null);

  const last = useRef(selection);
  useLayoutEffect(() => {
    const closed = last.current;
    const to = focusNext.current;
    last.current = selection;
    focusNext.current = null;
    if (to === "panel") panelTitle.current?.focus();
    // The focus is there already, but a panel that opens beside the timeline may leave no room for the item.
    if (to === "timeline") keyed(opener.current!)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (to === "opener" && closed) {
      const keys = focusKeyOnClose(opener.current, closed, model);
      (keys.map(keyed).find((el) => el !== null) ?? flowTitle?.current)?.focus();
    }
  }, [selection]);

  const ways = useMemo(() => {
    const select = (next: Selection, openerKey: string | null, focus: "panel" | "timeline"): void => {
      opener.current = openerKey;
      focusNext.current = focus;
      dispatch({ kind: "select", selection: next });
    };
    return {
      selectFromCanvas: (next: Selection, key: string) => select(next, key, "panel"),
      selectFromTimeline: (next: Selection, key: string) => select(next, key, "timeline"),
      // A button of the panel goes with its panel, so nothing can go back to it.
      selectFromPanel: (next: Selection) => select(next, null, "panel"),
      close: () => {
        focusNext.current = "opener";
        dispatch({ kind: "select", selection: null });
      },
    };
  }, [dispatch]);
  return { ...ways, panelTitle };
}

/** A flow on the screen, with what is selected, opened and shown in it. */
function LoadedFlow({ load: { graph, run }, extras, onRetrySessionView, headingRef }: { load: Extract<FlowLoad, { kind: "ok" }> } & Pick<FlowScreenViewProps, "extras" | "onRetrySessionView" | "headingRef">) {
  const { flow } = graph;
  // R130: the cards are drawn without the chips of changed code first and get them when the answer comes.
  const codeStatus = extras.codeStatus?.kind === "ok" ? extras.codeStatus.value : null;
  const repoName = useMemo(() => repoNameOf(run), [run]);
  const model = useMemo(() => buildFlowModel(flow, codeStatus), [flow, codeStatus]);

  const [state, dispatch] = useReducer((s: ScreenState, action: ScreenAction) => screenReducer(s, action, model), null, () => initialScreen(flow, model));
  const { selection, openGroups, showOther, showDetached } = state;
  const { selectFromCanvas, selectFromTimeline, selectFromPanel, close, panelTitle } = useSelect(dispatch, selection, model, headingRef);
  const toggleGroup = useCallback((groupId: number) => dispatch({ kind: "toggleGroup", groupId }), []);
  const showScope = useCallback((scope: ToggledScope, show: boolean) => dispatch({ kind: "showScope", scope, show }), []);
  const [legendOpen, setLegendOpen] = useState(false);

  // R164: the one place that listens for Esc, which closes one thing at a time: the legend first.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      if (legendOpen) setLegendOpen(false);
      else close();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [legendOpen, close]);

  // R169: a selection must not lay the flow out again.
  const layout = useMemo(() => {
    const { cards, wires } = visibleFlow(model, { showOther, showDetached });
    const boxes = cards.map((c) => ({ id: c.id, lane: c.lane, scope: c.scope, height: cardHeight(c.children.length, openGroups.has(c.id)) }));
    return layoutFlow(model.lanes, boxes, wires);
  }, [model, openGroups, showOther, showDetached]);

  const readSnippet = useMemo(() => snippetReader(getJson, flow.id), [flow.id]);

  return (
    <div className="flow-grid">
      <FlowHeader
        flow={flow}
        run={run}
        model={model}
        codeStatus={extras.codeStatus}
        latestFlows={extras.latest}
        showOther={showOther}
        showDetached={showDetached}
        onShow={showScope}
        legendOpen={legendOpen}
        onLegendOpen={setLegendOpen}
        headingRef={headingRef}
      />
      {flow.steps.length === 0 ? (
        <p className="flow-empty">이 흐름에는 단계가 없습니다.</p>
      ) : (
        <>
          {/* R164: no link, because another hash is another screen (R129). */}
          <button type="button" className="flow-button skip-button" onClick={() => document.getElementById(TIMELINE_TITLE_ID)?.focus()}>세션이 한 일로 건너뛰기</button>
          <FlowCanvas
            flow={flow}
            model={model}
            layout={layout}
            selection={selection}
            openGroups={openGroups}
            repoName={repoName}
            onSelect={selectFromCanvas}
            onClose={close}
            onToggleGroup={toggleGroup}
          />
        </>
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
          onClose={close}
          titleRef={panelTitle}
        />
      )}
      <Timeline
        flow={flow}
        items={model.timeline}
        sessionView={extras.sessionView}
        onRetrySessionView={onRetrySessionView}
        selection={selection}
        onSelect={selectFromTimeline}
      />
    </div>
  );
}
