import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import type { CodeStatusResponse } from "../../shared/api";
import { getJson } from "../api";
import { loadFlow, type FlowLoad } from "./data";
import { FlowCanvas } from "./FlowCanvas";
import { cardHeight, layoutFlow } from "./layout";
import { buildFlowModel, repoNameOf, visibleFlow } from "./model";

export type State = { kind: "loading" } | FlowLoad;

export type Selection =
  | { kind: "step"; stepId: number }
  | { kind: "wire"; wireId: string }
  | { kind: "activity"; seq: number };

const BASE_TITLE = "code-flow-viewer";

/** R129, R130: reads one flow and shows its title and diagram; the header, timeline and panel come in later tasks. */
export function FlowScreen({ flowId }: { flowId: number }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const main = useRef<HTMLElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    setState({ kind: "loading" });
    void loadFlow(getJson, flowId, abort.signal).then((r) => {
      if (!abort.signal.aborted) setState(r);
    });
    return () => abort.abort();
  }, [flowId, attempt]);

  const title = state.kind === "ok" ? state.graph.flow.title : null;
  useEffect(() => {
    if (title === null) return;
    document.title = `${title} · ${BASE_TITLE}`;
    heading.current?.focus();
    return () => {
      document.title = BASE_TITLE;
    };
  }, [title]);

  const retry = useCallback(() => {
    // The retry button disappears; keep keyboard focus on an element that stays.
    main.current?.focus();
    setAttempt((n) => n + 1);
  }, []);

  return <FlowScreenView state={state} onRetry={retry} mainRef={main} headingRef={heading} />;
}

export interface FlowScreenViewProps {
  state: State;
  onRetry: () => void;
  mainRef?: Ref<HTMLElement>;
  headingRef?: Ref<HTMLHeadingElement>;
}

export function FlowScreenView({ state, onRetry, mainRef, headingRef }: FlowScreenViewProps) {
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
      {state.kind === "ok" && (
        <>
          <h1 className="flow-title" ref={headingRef} tabIndex={-1}>{state.graph.flow.title}</h1>
          {state.graph.flow.steps.length === 0 ? <p className="flow-empty">이 흐름에는 단계가 없습니다.</p> : <Diagram load={state} />}
        </>
      )}
    </main>
  );
}

/** The diagram with what is selected and opened in it. */
function Diagram({ load: { graph, run, codeStatus } }: { load: Extract<FlowLoad, { kind: "ok" }> }) {
  const [status, setStatus] = useState<CodeStatusResponse | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<number>>(new Set());

  // R130: the cards are drawn without the chips of changed code first and get them when the answer comes.
  useEffect(() => {
    let gone = false;
    void codeStatus.then((r) => {
      if (!gone && r.kind === "ok") setStatus(r.value);
    });
    return () => {
      gone = true;
    };
  }, [codeStatus]);

  const repoName = useMemo(() => repoNameOf(run), [run]);
  const model = useMemo(() => buildFlowModel(graph.flow, status), [graph.flow, status]);
  // R169: a selection must not lay the flow out again.
  const layout = useMemo(() => {
    const { cards, wires } = visibleFlow(model, { showOther: false, showDetached: false });
    const boxes = cards.map((c) => ({ id: c.id, lane: c.lane, scope: c.scope, height: cardHeight(c.children.length, openGroups.has(c.id)) }));
    return layoutFlow(model.lanes, boxes, wires);
  }, [model, openGroups]);

  const toggleGroup = useCallback((id: number) => {
    setOpenGroups((open) => {
      const next = new Set(open);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  return (
    <FlowCanvas
      flow={graph.flow}
      model={model}
      layout={layout}
      selection={selection}
      openGroups={openGroups}
      repoName={repoName}
      onSelect={setSelection}
      onToggleGroup={toggleGroup}
    />
  );
}
