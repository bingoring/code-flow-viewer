// R186-R198: the session list, the first screen (#/). The sessions of every registered workspace by day, the analysis of
// each, and the start confirm. Every read goes through one ReloadQueue (R185); the drawing is SessionListView.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type Ref } from "react";
import type { StatusResponse } from "../../shared/api";
import { getJson } from "../api";
import { Icon } from "../flow/icons";
import { ELAPSED_TICK_MS, NO_SESSION_TEXT } from "../format";
import { Mark } from "../Mark";
import { MetaRow } from "../MetaRow";
import { PHASE_SHORT, isRunningStatus } from "../progress/model";
import { mergeSessionListScopes, ReloadQueue, reloadPlanOf, serverEventOf, type SessionListScope } from "../reload";
import { useReread, useServerEvent } from "../serverEvents";
import { readActiveRun, readAnalysesOf, readSessionList, withAnalyses, type ListLoad } from "./data";
import {
  bandTitleText,
  blockerOf,
  callsText,
  countText,
  dayCountText,
  dayGroupsOf,
  filterSessions,
  latestVerifiedFlows,
  mergeSessions,
  moreText,
  noMatchText,
  noSessionsTitle,
  PAGE_SIZE,
  rowKeyOf,
  rowStateOf,
  runningRun,
  workspaceFailedText,
  workspaceOptionsOf,
  workspaceRetryText,
  type SessionItem,
} from "./model";
import { sessionHeadingId, SessionRow } from "./SessionRow";

export interface SessionFilter {
  workspaceId: number | null;
  query: string;
}

const ALL: SessionListScope = { all: true };

export function SessionListScreen() {
  const [load, setLoad] = useState<ListLoad>({ kind: "loading" });
  const [activeRun, setActiveRun] = useState<StatusResponse["activeRun"]>(null);
  // R196: grows after every read of the status, so that an open confirm judges its block again.
  const [judgeKey, setJudgeKey] = useState(0);
  const [filter, setFilter] = useState<SessionFilter>({ workspaceId: null, query: "" });
  const [pages, setPages] = useState(1);
  const [openConfirm, setOpenConfirm] = useState<string | null>(null);
  const [openFlows, setOpenFlows] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const [focusRow, setFocusRow] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const query = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const statusSeq = useRef(0);

  // R185: one read at a time; what comes while it reads is merged and read once after it.
  const queue = useMemo(
    () =>
      new ReloadQueue<SessionListScope>(async (scope) => {
        if (scope.all) {
          const next = await readSessionList(getJson);
          // A list already shown stays when a later read fails as a whole (the header says when the server is gone).
          if (alive.current) setLoad((before) => (next.kind === "failed" && before.kind === "ok" ? before : next));
        } else {
          const fresh = await readAnalysesOf(getJson, scope.analysesOf);
          if (alive.current) setLoad((before) => withAnalyses(before, fresh));
        }
        if (alive.current) setNow(Date.now());
      }, mergeSessionListScopes),
    [],
  );

  // R196: the status's active run. Reads may overlap, so only the answer of the latest one counts.
  const readStatus = useCallback(() => {
    const seq = ++statusSeq.current;
    void readActiveRun(getJson).then((run) => {
      if (!alive.current || seq !== statusSeq.current) return;
      if (run !== undefined) setActiveRun(run);
      setJudgeKey((n) => n + 1);
    });
  }, []);

  const readAll = useCallback(() => {
    queue.request(ALL);
    readStatus();
  }, [queue, readStatus]);

  // Arriving from another screen brings no open of the stream, so the screen reads on its own first.
  useEffect(() => {
    alive.current = true;
    readAll();
    return () => {
      alive.current = false;
    };
  }, [readAll]);

  // R185: every open of the stream reads everything again; events read what they change.
  useReread(readAll);
  const onListEvent = (kind: "analysis" | "workspace") => (data: unknown) => {
    const e = serverEventOf(kind, data);
    const plan = e && reloadPlanOf("sessions", e);
    if (plan) queue.request(plan);
  };
  useServerEvent("analysis", onListEvent("analysis"));
  useServerEvent("workspace", onListEvent("workspace"));
  useServerEvent("status", readStatus);

  // R173: the h1 takes the focus once the first read is done.
  const loaded = load.kind !== "loading";
  const focused = useRef(false);
  useEffect(() => {
    if (!loaded || focused.current) return;
    focused.current = true;
    heading.current?.focus();
  }, [loaded]);

  // R192: the time gone by of a running run, computed again every 30 s (outside any live region, R230).
  const anyRunning = load.kind === "ok" && load.parts.some((p) => p.data?.analyses.some((r) => isRunningStatus(r.status)));
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS);
    return () => clearInterval(timer);
  }, [anyRunning]);

  // R188: after 「세션 더 보기」, the title of the first session it added takes the focus.
  useEffect(() => {
    if (focusRow === null) return;
    document.getElementById(focusRow)?.focus();
    setFocusRow(null);
  }, [focusRow]);

  const on: SessionListViewProps["on"] = {
    filter: (f) => {
      setFilter(f);
      setPages(1);
    },
    more: (first) => {
      setPages((n) => n + 1);
      if (first) setFocusRow(sessionHeadingId(first));
    },
    reload: readAll,
    clearQuery: () => {
      setFilter((f) => ({ ...f, query: "" }));
      setPages(1);
      query.current?.focus();
    },
    toggleConfirm: (key, open) => setOpenConfirm(open ? key : (current) => (current === key ? null : current)),
    toggleFlows: (key) =>
      setOpenFlows((before) => {
        const next = new Set(before);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    running: () => {
      // R198: 409 analysis_running: the status names the run and its workspace; everything is read again.
      readAll();
    },
  };

  return (
    <SessionListView
      load={load}
      activeRun={activeRun}
      judgeKey={judgeKey}
      filter={filter}
      pages={pages}
      openConfirm={openConfirm}
      openFlows={openFlows}
      now={now}
      on={on}
      headingRef={heading}
      queryRef={query}
    />
  );
}

export interface SessionListViewProps {
  load: ListLoad;
  activeRun: StatusResponse["activeRun"];
  judgeKey: number;
  filter: SessionFilter;
  /** How many pages of PAGE_SIZE are shown (R188). */
  pages: number;
  /** The row whose start confirm is open: one at a time (R195). */
  openConfirm: string | null;
  openFlows: ReadonlySet<string>;
  now: number;
  /** The browser's own when absent; tests give one. */
  timeZone?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  queryRef?: Ref<HTMLInputElement>;
  on: {
    filter(f: SessionFilter): void;
    /** `first`: the first session the next page adds. */
    more(first: SessionItem | undefined): void;
    reload(): void;
    clearQuery(): void;
    toggleConfirm(key: string, open: boolean): void;
    toggleFlows(key: string): void;
    running(): void;
  };
}

export function SessionListView(props: SessionListViewProps) {
  const { load, activeRun, judgeKey, filter, pages, openConfirm, openFlows, now, timeZone, headingRef, queryRef, on } = props;
  const ids = useId();
  const parts = load.kind === "ok" ? load.parts : [];
  const workspaces = parts.map((p) => p.workspace);
  const { items, skippedFiles } = mergeSessions(parts.flatMap((p) => (p.data ? [{ workspace: p.workspace, ...p.data }] : [])));
  const failedWorkspaces = parts.filter((p) => p.data === null).map((p) => p.workspace);

  // A chosen workspace that is gone counts as none.
  const chosen = workspaces.find((w) => w.id === filter.workspaceId) ?? null;
  const filtered = filterSessions(items, { workspaceId: chosen?.id ?? null, query: filter.query });
  const visible = filtered.slice(0, PAGE_SIZE * pages);
  const groups = dayGroupsOf(visible, filtered, { now: new Date(now), timeZone });
  const running = runningRun(items);
  const blocker = blockerOf(items, activeRun);
  const words = filter.query.normalize("NFC").trim();
  // R186, R189: a workspace in the filter's scope that could not be read may have sessions; it is named above instead.
  const unreadInScope = failedWorkspaces.some((w) => chosen === null || w.id === chosen.id);

  const status =
    load.kind === "loading"
      ? "세션을 불러오는 중입니다."
      : load.kind === "no_session"
        ? NO_SESSION_TEXT
        : load.kind === "ok" && workspaces.length > 0
          ? countText(filtered.length, visible.length, skippedFiles)
          : "";

  return (
    <main className="screen">
      <div className="page-head">
        <div>
          <h1 tabIndex={-1} ref={headingRef}>
            세션
          </h1>
          <p className="lead">작업 폴더에서 시작한 Claude Code 세션입니다. 최근에 시작한 세션이 위에 있습니다.</p>
        </div>
        {workspaces.length > 0 && (
          <form className="filters" role="search" onSubmit={(e) => e.preventDefault()}>
            <div className="field">
              <label htmlFor={`${ids}-ws`}>작업 폴더</label>
              <select id={`${ids}-ws`} value={chosen === null ? "" : String(chosen.id)} onChange={(e) => on.filter({ ...filter, workspaceId: e.target.value === "" ? null : Number(e.target.value) })}>
                {workspaceOptionsOf(workspaces).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${ids}-find`}>세션 찾기</label>
              <input id={`${ids}-find`} type="search" placeholder="예: 장바구니" value={filter.query} ref={queryRef} onChange={(e) => on.filter({ ...filter, query: e.target.value })} />
            </div>
          </form>
        )}
      </div>

      {/* R194: the live region is always there (empty with no run), so a change of step is read; the band shows only around a run. */}
      <div className={running ? "run-band" : undefined}>
        {running && <Mark kind="run" />}
        <MetaRow
          role="status"
          className="band-status"
          items={running && isRunningStatus(running.run.status) ? [<span className="band-title">{bandTitleText(running.title)}</span>, PHASE_SHORT[running.run.status]] : []}
        />
        {running && running.run.totalCalls > 0 && <span className="calls">{callsText(running.run)}</span>}
        {running && <a href={`#/analyses/${running.run.id}`}>진행 보기</a>}
      </div>

      {failedWorkspaces.map((w) => (
        <div className="warn-band" key={w.id}>
          <Icon name="warning" />
          <p>{workspaceFailedText(w.name)}</p>
          <button className="secondary small" type="button" onClick={on.reload}>
            {workspaceRetryText(w.name)}
          </button>
        </div>
      ))}

      <p className="count" role="status">
        {status}
      </p>

      {load.kind === "failed" && (
        <>
          <p role="alert" className="problem">
            세션을 불러오지 못했습니다.
          </p>
          <button type="button" onClick={on.reload}>
            세션 다시 읽기
          </button>
        </>
      )}

      {load.kind === "ok" && workspaces.length === 0 && (
        <div className="empty">
          <p className="empty-title">아직 등록한 작업 폴더가 없습니다</p>
          <p>레포들이 들어 있는 폴더를 등록하면 그 안에서 시작한 세션이 여기에 나옵니다.</p>
          <a className="button" href="#/settings">
            설정에서 작업 폴더 등록
          </a>
        </div>
      )}
      {load.kind === "ok" && workspaces.length > 0 && filtered.length === 0 && words !== "" && (
        <div className="empty">
          <p className="empty-title">{noMatchText(words)}</p>
          <button className="button secondary" type="button" onClick={on.clearQuery}>
            찾는 말 지우기
          </button>
        </div>
      )}
      {load.kind === "ok" && workspaces.length > 0 && filtered.length === 0 && words === "" && !unreadInScope && (
        <div className="empty">
          <p className="empty-title">{noSessionsTitle(chosen?.name ?? null)}</p>
          <p>Claude Code를 작업 폴더 안에서 시작하면 여기에 나옵니다.</p>
        </div>
      )}

      {groups.length > 0 && (
        <div className="session-list">
          {groups.map((g, i) => (
            <section className="day" key={g.key} aria-labelledby={`${ids}-day-${i}`}>
              <h2 className="day-head" id={`${ids}-day-${i}`}>
                {g.label} <span className="day-count">{dayCountText(g.total)}</span>
              </h2>
              <ol className="sessions">
                {g.items.map((item) => {
                  const key = rowKeyOf(item);
                  return (
                    <SessionRow
                      key={key}
                      item={item}
                      state={rowStateOf(item)}
                      previousFlows={latestVerifiedFlows(item)}
                      blockedBy={blocker}
                      judgeKey={judgeKey}
                      confirmOpen={openConfirm === key}
                      flowsOpen={openFlows.has(key)}
                      now={now}
                      timeZone={timeZone}
                      onToggleConfirm={(open) => on.toggleConfirm(key, open)}
                      onToggleFlows={() => on.toggleFlows(key)}
                      onReloadList={on.reload}
                      onRunning={on.running}
                    />
                  );
                })}
              </ol>
            </section>
          ))}
          {filtered.length > visible.length && (
            <div className="more">
              <button className="secondary" type="button" onClick={() => on.more(filtered[visible.length])}>
                {moreText(filtered.length - visible.length)}
              </button>
            </div>
          )}
        </div>
      )}
    </main>
  );
}
