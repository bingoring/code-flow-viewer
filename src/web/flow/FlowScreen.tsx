import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type Ref, type RefObject } from "react";
import type { FlowGraph } from "../../shared/api";
import { getJson } from "../api";
import { NO_SESSION_TEXT } from "../format";
import { ReadFailed } from "../ReadFailed";
import { serverEventOf } from "../reload";
import { APP_TITLE, documentTitleOf } from "../route";
import { useReread, useServerEvent } from "../serverEvents";
import { NO_EXTRAS, openFlow, snippetReader, type FlowExtras, type FlowLoad, type FlowPart, type FlowReader } from "./data";
import { DetailPanel } from "./DetailPanel";
import { useExplaining } from "./Explaining";
import { FlowCanvas } from "./FlowCanvas";
import { FlowHeader } from "./FlowHeader";
import { closedBy, focusMove, skipToTimeline } from "./focus";
import { keepPanel } from "./keepPlace";
import { buildFlowModel, layoutOf, repoNameOf, type FlowModel } from "./model";
import { hidesSelected, initialScreen, screenReducer, type ScreenAction, type ScreenState, type ToggledScope } from "./screenState";
import { Timeline } from "./Timeline";

export type State = { kind: "loading" } | FlowLoad;

export type Selection =
  | { kind: "step"; stepId: number }
  | { kind: "wire"; wireId: string }
  /** What starts the step from outside the code. */
  | { kind: "trigger"; stepId: number }
  | { kind: "activity"; seq: number };

type ExplanationReader = Pick<FlowReader, "rereadExplanations" | "explainingStarted">;

/** Reads one flow and what comes after it (R130). `retry` reads all of it again, `retryPart` one part alone. */
function useFlow(flowId: number) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [extras, setExtras] = useState<FlowExtras>(NO_EXTRAS);
  const [attempt, setAttempt] = useState(0);
  const reader = useRef<FlowReader>(null);

  useEffect(() => {
    setState({ kind: "loading" });
    setExtras(NO_EXTRAS);
    const onExtras = (more: Partial<FlowExtras>): void => {
      const draw = (): void => setExtras((e) => ({ ...e, ...more }));
      // R488: the panel that is open gets longer above what is read in it.
      if (more.explanations) keepPanel(document.querySelector<HTMLElement>(".panel"), draw);
      else draw();
    };
    const opened = openFlow(getJson, flowId, { onLoad: setState, onExtras });
    reader.current = opened;
    return () => opened.close();
  }, [flowId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const retryPart = useCallback((part: FlowPart) => reader.current?.retry(part), []);
  const explanations = useMemo<ExplanationReader>(() => ({
    rereadExplanations: () => reader.current?.rereadExplanations(),
    explainingStarted: () => reader.current?.explainingStarted(),
  }), []);
  return { state, extras, retry, retryPart, explanations };
}

/** R129, R130: reads one flow and shows its header, diagram and timeline, and a panel for what is selected. */
export function FlowScreen({ flowId }: { flowId: number }) {
  const { state, extras, retry, retryPart, explanations } = useFlow(flowId);
  const heading = useRef<HTMLHeadingElement>(null);
  const main = useRef<HTMLElement>(null);

  // 2-14: explanations come while the flow is on the screen: a call has ended, the job has begun or ended, or the stream was cut off.
  const runId = state.kind === "ok" ? state.graph.flow.runId : null;
  useServerEvent("analysis", (data) => {
    const e = serverEventOf("analysis", data);
    if (e?.kind === "analysis" && (runId === null || e.data.runId === runId)) explanations.rereadExplanations();
  });
  useServerEvent("status", explanations.rereadExplanations);
  useReread(explanations.rereadExplanations);

  const title = state.kind === "ok" ? state.graph.flow.title : null;
  useEffect(() => {
    if (title === null) return;
    document.title = documentTitleOf({ page: "flow", flowId }, title);
    heading.current?.focus();
    return () => {
      document.title = APP_TITLE;
    };
  }, [flowId, title]);

  const onRetry = useCallback(() => {
    // The retry button disappears; keep keyboard focus on an element that stays.
    main.current?.focus();
    retry();
  }, [retry]);

  return <FlowScreenView state={state} extras={extras} onRetry={onRetry} onRetryPart={retryPart} explanationReader={explanations} mainRef={main} headingRef={heading} />;
}

export interface FlowScreenViewProps {
  state: State;
  extras: FlowExtras;
  onRetry: () => void;
  /** Reads a part alone again (R130). */
  onRetryPart: (part: FlowPart) => void;
  explanationReader: ExplanationReader;
  mainRef?: Ref<HTMLElement>;
  headingRef?: RefObject<HTMLHeadingElement | null>;
}

export function FlowScreenView({ state, extras, onRetry, onRetryPart, explanationReader, mainRef, headingRef }: FlowScreenViewProps) {
  return (
    <main className={state.kind === "ok" ? "flow-screen" : "page"} ref={mainRef} tabIndex={-1}>
      {state.kind === "loading" && <p role="status">흐름을 불러오는 중입니다.</p>}
      {state.kind === "no_session" && <p role="status">{NO_SESSION_TEXT}</p>}
      {state.kind === "not_found" && (
        <>
          <p role="alert">흐름을 찾을 수 없습니다.</p>
          <p><a href="#/">세션 목록</a></p>
        </>
      )}
      {state.kind === "error" && (
        <>
          <p role="alert" className="problem"><ReadFailed text="흐름을 불러오지 못했습니다." at={state.at} /></p>
          <button type="button" onClick={onRetry}>다시 시도</button>
          <p><a href="#/">세션 목록</a></p>
        </>
      )}
      {state.kind === "ok" && <LoadedFlow load={state} extras={extras} onRetryPart={onRetryPart} explanationReader={explanationReader} headingRef={headingRef} />}
    </main>
  );
}

/** The element with a data-key in the diagram or the timeline, or null when it is not on the screen. */
const keyed = (key: string): HTMLElement | null => document.querySelector(`[data-key="${key}"]`);

/**
 * R156, R164, R246: selects something and closes the panel, and moves the focus afterwards. `select` takes the data-key of the
 * element that was pressed in the diagram or the timeline; a button of the panel has none.
 */
function useSelect(dispatch: (action: ScreenAction) => void, state: ScreenState, flow: FlowGraph, model: FlowModel, flowTitle: FlowScreenViewProps["headingRef"]) {
  const panelTitle = useRef<HTMLHeadingElement>(null);
  const opener = useRef<string | null>(null);

  const last = useRef(state);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = state;
    if (before.selection === state.selection) {
      // R246: what had the focus may lie below the panel now.
      if (before.full !== state.full && !panelTitle.current?.closest(".panel")!.contains(document.activeElement)) panelTitle.current?.focus();
      return;
    }
    // R245: below the diagram it is the box of the panel that scrolls, and it stays (R247).
    const box = panelTitle.current?.closest(".panel");
    if (box) box.scrollTop = 0;
    const hidden = hidesSelected(before, state);
    const move = focusMove({ before: before.selection, now: state.selection, opener: opener.current, focused: document.activeElement, hidden }, flow, model);
    if (move?.to === "panelTitle") panelTitle.current?.focus();
    if (move?.to === "opener") keyed(move.key)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (move?.to === "firstOf") (move.keys.map(keyed).find((el) => el !== null) ?? flowTitle?.current)?.focus();
  }, [state]);

  const select = useCallback((next: Selection, openerKey: string | null = null): void => {
    opener.current = openerKey;
    dispatch({ kind: "select", selection: next });
  }, [dispatch]);
  const close = useCallback(() => dispatch({ kind: "select", selection: null }), [dispatch]);
  return { select, close, panelTitle };
}

/** R164: no link, because another hash is another screen (R129). */
export function SkipButton({ covered = false }: { covered?: boolean }) {
  return <button type="button" className="flow-button skip-button" inert={covered} onClick={() => skipToTimeline(document)}>세션이 한 일로 건너뛰기</button>;
}

/** A flow on the screen, with what is selected, opened and shown in it. */
function LoadedFlow({ load: { graph: { flow } }, extras, onRetryPart, explanationReader, headingRef }: { load: Extract<FlowLoad, { kind: "ok" }> } & Pick<FlowScreenViewProps, "extras" | "onRetryPart" | "explanationReader" | "headingRef">) {
  // R130: the cards are drawn without the chips of changed code first and get them when the answer comes.
  const codeStatus = extras.codeStatus?.kind === "ok" ? extras.codeStatus.value : null;
  const run = extras.run?.kind === "ok" ? extras.run.value.analysis : null;
  const repoName = useMemo(() => repoNameOf(run), [run]);
  const model = useMemo(() => buildFlowModel(flow, codeStatus), [flow, codeStatus]);

  const [state, dispatch] = useReducer((s: ScreenState, action: ScreenAction) => screenReducer(s, action, model), null, () => initialScreen(flow, model));
  const { selection, openGroups, showOther, showDetached, full } = state;
  const { select, close, panelTitle } = useSelect(dispatch, state, flow, model, headingRef);
  const toggleGroup = useCallback((groupId: number) => dispatch({ kind: "toggleGroup", groupId }), []);
  const showScope = useCallback((scope: ToggledScope, show: boolean) => dispatch({ kind: "showScope", scope, show }), []);
  const [dragged, setDragged] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const setFull = useCallback((on: boolean) => {
    dispatch({ kind: "full", full: on });
    setLegendOpen(false);
  }, []);

  // R164: the one place that listens for Esc.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const closed = closedBy(e, legendOpen, full);
      if (closed === "legend") setLegendOpen(false);
      if (closed === "full") setFull(false);
      if (closed === "panel") close();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [legendOpen, full, setFull, close]);

  // R169: a selection must not lay the flow out again.
  const layout = useMemo(() => layoutOf(model, { openGroups, showOther, showDetached }), [model, openGroups, showOther, showDetached]);

  // R489: only the header and the panel of a step get the explanations. What the diagram is drawn from stays the same.
  const explaining = useExplaining(flow, extras.explanations, explanationReader, headingRef);
  const explanationOf = useMemo(() => new Map((extras.explanations?.kind === "ok" ? extras.explanations.value.explanations : []).map((e) => [e.nodeKey, e])), [extras.explanations]);
  const selectedKey = selection?.kind === "step" ? flow.steps.find((s) => s.id === selection.stepId)?.node?.key : undefined;

  const readSnippet = useMemo(() => snippetReader(getJson, flow.id), [flow.id]);
  const retrySessionView = (): void => onRetryPart("sessionView");

  return (
    <div className={full ? "flow-grid is-full" : "flow-grid"}>
      <FlowHeader
        flow={flow}
        run={extras.run}
        model={model}
        codeStatus={extras.codeStatus}
        latestFlows={extras.latest}
        explaining={explaining}
        showOther={showOther}
        showDetached={showDetached}
        onShow={showScope}
        onRetry={onRetryPart}
        legendOpen={legendOpen}
        onLegendOpen={setLegendOpen}
        covered={full}
        headingRef={headingRef}
      />
      {flow.steps.length === 0 ? (
        <p className="flow-empty">이 흐름에는 단계가 없습니다.</p>
      ) : (
        <>
          <SkipButton covered={full} />
          <FlowCanvas
            flow={flow}
            model={model}
            layout={layout}
            selection={selection}
            openGroups={openGroups}
            repoName={repoName}
            onSelect={select}
            onClose={close}
            onToggleGroup={toggleGroup}
            covered={full}
            held={dragged}
          />
        </>
      )}
      {selection && (
        <DetailPanel
          flow={flow}
          model={model}
          selection={selection}
          explanation={(selectedKey !== undefined && explanationOf.get(selectedKey)) || null}
          repoName={repoName}
          codeStatus={extras.codeStatus}
          sessionView={extras.sessionView}
          onRetrySessionView={retrySessionView}
          readSnippet={readSnippet}
          onSelect={select}
          onClose={close}
          full={full}
          onFull={setFull}
          onHold={setDragged}
          titleRef={panelTitle}
        />
      )}
      <Timeline
        flow={flow}
        items={model.timeline}
        sessionView={extras.sessionView}
        onRetrySessionView={retrySessionView}
        selection={selection}
        onSelect={select}
        covered={full}
      />
    </div>
  );
}
