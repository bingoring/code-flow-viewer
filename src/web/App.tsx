import { useCallback, useEffect, useState } from "react";
import type { ProbeResult, StatusResponse } from "../shared/api";
import { fetchStatus, runProbe } from "./api";
import { describeProbe, probeRequestErrorText } from "./format";

type View = { kind: "loading" } | { kind: "no_session" } | { kind: "error" } | { kind: "ok"; status: StatusResponse };

const NO_SESSION_TEXT = "화면을 열려면 열기 명령(/code-flow-viewer:open)을 실행하세요.";

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function App() {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [requesting, setRequesting] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await fetchStatus();
    setView(r.kind === "ok" ? { kind: "ok", status: r.status } : { kind: r.kind });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const serverProbing = view.kind === "ok" && view.status.probeRunning;

  // A probe started elsewhere (e.g. the command line) is followed until it ends.
  useEffect(() => {
    if (!serverProbing || requesting) return;
    const t = setInterval(() => void load(), 2000);
    return () => clearInterval(t);
  }, [serverProbing, requesting, load]);

  async function onProbe() {
    setRequesting(true);
    setProbeError(null);
    const r = await runProbe();
    setRequesting(false);
    if ("error" in r) {
      const text = probeRequestErrorText(r.error === "network" ? null : Number(r.error));
      if (text === null) setView({ kind: "no_session" });
      else setProbeError(text);
      return;
    }
    setProbe(r);
    void load();
  }

  return (
    <main className="page">
      <header>
        <h1>code-flow-viewer</h1>
        <p className="subtitle">서버 상태</p>
      </header>
      {view.kind === "loading" && <p role="status">서버 상태를 불러오는 중입니다.</p>}
      {view.kind === "no_session" && <p role="status">{NO_SESSION_TEXT}</p>}
      {view.kind === "error" && <p role="alert">서버에 연결하지 못했습니다. 열기 명령을 다시 실행하세요.</p>}
      {view.kind === "ok" && (
        <>
          <dl className="facts">
            <dt>버전</dt>
            <dd>{view.status.version}</dd>
            <dt>시작 시각</dt>
            <dd>{formatTime(view.status.startedAt)}</dd>
            <dt>데이터 폴더</dt>
            <dd className="path">{view.status.dataDir}</dd>
            <dt>저장소 마이그레이션 번호</dt>
            <dd>{view.status.schemaVersion}</dd>
            <dt>세션 시작 기록 수</dt>
            <dd>{view.status.sessionStartEvents}</dd>
          </dl>
          <section className="probe" aria-labelledby="probe-title">
            <h2 id="probe-title">분석기 점검</h2>
            <button type="button" onClick={() => void onProbe()} disabled={requesting || serverProbing}>
              분석기 점검
            </button>
            <div className="probe-result" role="status">
              {(requesting || serverProbing) && <p>분석기를 점검하는 중입니다.</p>}
              {probeError && <p className="problem">{probeError}</p>}
              {!requesting && <ProbeDetails result={probe ?? view.status.lastProbe} />}
            </div>
          </section>
        </>
      )}
    </main>
  );
}

function ProbeDetails({ result }: { result: ProbeResult | null }) {
  if (!result) return null;
  return (
    <>
      <p className={result.outcome === "ok" ? "" : "problem"}>{describeProbe(result)}</p>
      <dl className="facts">
        <dt>Claude Code 경로</dt>
        <dd className="path">{result.claudePath ?? "알 수 없음"}</dd>
        <dt>Claude Code 버전</dt>
        <dd>{result.claudeVersion ?? "알 수 없음"}</dd>
        <dt>걸린 시간</dt>
        <dd>{(result.durationMs / 1000).toFixed(1)}초</dd>
        <dt>도구 호출 수</dt>
        <dd>{result.toolCalls}</dd>
      </dl>
    </>
  );
}
