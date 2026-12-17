import { useCallback, useEffect, useRef, useState, type Ref } from "react";
import { getJson } from "../api";
import { loadFlow, type FlowLoad } from "./data";

export type State = { kind: "loading" } | FlowLoad;

const BASE_TITLE = "code-flow-viewer";

/** R129, R130: reads one flow and shows its title; the canvas, header and panel come in later tasks. */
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
    <main className="page" ref={mainRef} tabIndex={-1}>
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
      {state.kind === "ok" && <h1 ref={headingRef} tabIndex={-1}>{state.graph.flow.title}</h1>}
    </main>
  );
}
