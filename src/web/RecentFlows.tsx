import { useCallback, useEffect, useState } from "react";
import { getJson } from "./api";
import { loadRecentFlows, type RecentFlow } from "./flow/data";
import { formatTime, NO_SESSION_TEXT } from "./format";

export type RecentFlowsState = { kind: "loading" } | { kind: "no_session" } | { kind: "error" } | { kind: "ok"; flows: RecentFlow[] };

/** R131: the list of recent flows on the first page (2-6's session list replaces it). */
export function RecentFlows() {
  const [state, setState] = useState<RecentFlowsState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    setState({ kind: "loading" });
    void loadRecentFlows(getJson, abort.signal).then((r) => {
      if (abort.signal.aborted) return;
      setState(r === "error" || r === "no_session" ? { kind: r } : { kind: "ok", flows: r });
    });
    return () => abort.abort();
  }, [attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return <RecentFlowsView state={state} onRetry={retry} />;
}

export function RecentFlowsView({ state, onRetry }: { state: RecentFlowsState; onRetry: () => void }) {
  return (
    <section className="recent" aria-labelledby="recent-title">
      <h2 id="recent-title">최근 흐름</h2>
      {state.kind === "loading" && <p role="status">최근 흐름을 불러오는 중입니다.</p>}
      {state.kind === "no_session" && <p role="status">{NO_SESSION_TEXT}</p>}
      {state.kind === "error" && (
        <>
          <p role="alert" className="problem">최근 흐름을 불러오지 못했습니다.</p>
          <button type="button" onClick={onRetry}>다시 시도</button>
        </>
      )}
      {state.kind === "ok" && state.flows.length === 0 && <p>아직 분석한 흐름이 없습니다.</p>}
      {state.kind === "ok" && state.flows.length > 0 && (
        <ul className="recent-list">
          {state.flows.map((f) => (
            <li key={f.flowId}>
              <a href={`#/flows/${f.flowId}`}>{f.title}</a>
              <span className="recent-meta">
                {f.workspaceName}
                {f.finishedAt !== null && ` · ${formatTime(f.finishedAt)}`} · {f.confirmedSteps}/{f.countedSteps} 단계 확인됨
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
