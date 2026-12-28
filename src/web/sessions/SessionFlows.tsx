// R193: the flows of a session, opened under its row by 「흐름 보기」.
import { useCallback, useEffect, useState } from "react";
import type { FlowListItem } from "../../shared/api";
import { getJson } from "../api";
import { Icon } from "../flow/icons";
import { useKeepFocus } from "../focusKeeper";
import { NO_SESSION_TEXT } from "../format";
import { ReadFailed } from "../ReadFailed";
import { useReread } from "../serverEvents";
import { readSessionFlows, type FlowsLoad } from "./data";
import { confirmedStepsText, olderFlowsText } from "./model";

/**
 * Reads the flows when opened, and again when `version` (the run whose flows are the latest) changes or the stream opens
 * again (R185). What is shown stays while it reads again. 「흐름 목록 다시 읽기」 goes as it is pressed (the list reads
 * anew): the screen's keeper gives the focus to the row's title (R228).
 */
export function SessionFlows({ workspaceId, sessionId, version }: { workspaceId: number; sessionId: string; version: string | null }) {
  const [state, setState] = useState<FlowsLoad>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void readSessionFlows(getJson, workspaceId, sessionId).then((next) => {
      // A later read that fails keeps the flows already shown.
      if (live) setState((before) => (next.kind === "failed" && before.kind === "ok" ? before : next));
    });
    return () => {
      live = false;
    };
  }, [workspaceId, sessionId, version, attempt]);
  useReread(() => setAttempt((n) => n + 1));
  useKeepFocus();
  const onRetry = useCallback(() => {
    setState({ kind: "loading" });
    setAttempt((n) => n + 1);
  }, []);
  return <SessionFlowsView state={state} onRetry={onRetry} />;
}

function FlowLinks({ flows, label }: { flows: FlowListItem[]; label: string }) {
  return (
    <ul className="s-flows" aria-label={label}>
      {flows.map((f) => (
        <li key={f.id}>
          <a href={`#/flows/${f.id}`}>{f.title}</a>
          <span className="confirmed">{confirmedStepsText(f)}</span>
        </li>
      ))}
    </ul>
  );
}

/** R193: the latest flows as links, the replaced ones in a disclosure in the same shape. */
export function SessionFlowsView({ state, onRetry }: { state: FlowsLoad; onRetry: () => void }) {
  // Not a live region: one that comes with its words may not be read (R228). 「흐름 보기」 keeps the focus and says it is expanded.
  if (state.kind === "loading") return <p>흐름 목록을 불러오는 중입니다.</p>;
  // Reading again cannot help without a session (R184).
  if (state.kind === "no_session") return <p role="alert">{NO_SESSION_TEXT}</p>;
  if (state.kind === "failed") {
    return (
      <div className="run-problem">
        <p role="alert">
          <ReadFailed text="흐름 목록을 불러오지 못했습니다." at={state.at} />
        </p>
        <button className="secondary small" type="button" onClick={onRetry}>
          흐름 목록 다시 읽기
        </button>
      </div>
    );
  }
  const latest = state.flows.filter((f) => f.status === "latest");
  const older = state.flows.filter((f) => f.status === "superseded");
  return (
    <>
      {latest.length > 0 && <FlowLinks flows={latest} label="흐름" />}
      {older.length > 0 && (
        <details className="older">
          <summary>
            {olderFlowsText(older.length)}
            <Icon name="chevron" />
          </summary>
          <FlowLinks flows={older} label="이전 분석의 흐름" />
        </details>
      )}
    </>
  );
}
