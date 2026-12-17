import { useCallback, useEffect, useRef, useState } from "react";
import { getJson } from "../api";
import { loadFlow, type FlowLoad } from "./data";

type State = { kind: "loading" } | FlowLoad;

const BASE_TITLE = "code-flow-viewer";

/** R129, R130: reads one flow and shows its title; the canvas, header and panel come in later tasks. */
export function FlowScreen({ flowId }: { flowId: number }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);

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

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return (
    <main className="page">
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
          <button type="button" onClick={retry}>다시 시도</button>
        </>
      )}
      {state.kind === "ok" && (
        <h1 ref={heading} tabIndex={-1}>{state.graph.flow.title}</h1>
      )}
    </main>
  );
}
