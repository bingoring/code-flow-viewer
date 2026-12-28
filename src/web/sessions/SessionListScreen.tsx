// R186-R198: the session list, the first screen (#/). The sessions of every registered workspace by day, the analysis of
// each, and the start confirm. The list's reads go through one ReloadQueue (R185); the status is read on its own (its
// events reload nothing of the list, reloadPlanOf), and each open flow list reads its own flows. The drawing is
// SessionListView.
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type FocusEvent, type Ref } from "react";
import type { StatusResponse } from "../../shared/api";
import { getJson } from "../api";
import { Icon } from "../flow/icons";
import { FocusKeeper, useFocusKeeper } from "../focusKeeper";
import { ELAPSED_TICK_MS, NO_SESSION_TEXT } from "../format";
import { isRunningStatus } from "../progress/model";
import { ReadFailed } from "../ReadFailed";
import { mergeSessionListScopes, ReloadQueue, reloadPlanOf, serverEventOf, type SessionListScope } from "../reload";
import { useReread, useServerEvent } from "../serverEvents";
import { applyScope, readActiveRun, readScope, type ListLoad } from "./data";
import {
  afterStatusRead,
  blockerOf,
  countText,
  dayGroupsOf,
  filterSessions,
  lastActivityOf,
  latestVerifiedFlows,
  mergeSessions,
  moreText,
  noMatchText,
  noSessionsTitle,
  PAGE_SIZE,
  rowKeyOf,
  rowStateOf,
  runningRun,
  SESSION_AROUND,
  workspaceFailedText,
  workspaceRetryText,
  type HeldRow,
  type SessionItem,
  type StatusKnowledge,
} from "./model";
import { RunningBand } from "./RunningBand";
import { SessionDay } from "./SessionDay";
import { SessionFilters, type SessionFilter } from "./SessionFilters";
import { sessionHeadingId, SessionRow } from "./SessionRow";
import { StartOfScreen, useStartOfScreen } from "./StartConfirm";
import { confirmKeyOf, confirmSlotReducer, NO_CONFIRM, openConfirmOf, pagesAfterFilter } from "./startConfirmState";
import { listMemory, useListPlace } from "./useListPlace";

export type { SessionFilter } from "./SessionFilters";

const ALL: SessionListScope = { all: true };

const sessionsOf = (load: ListLoad, held: HeldRow | null) =>
  mergeSessions((load.kind === "ok" ? load.parts : []).flatMap((p) => (p.data ? [{ workspace: p.workspace, ...p.data }] : [])), held);

export function SessionListScreen() {
  const [load, setLoad] = useState<ListLoad>({ kind: "loading" });
  // R196: the active run, and a count that grows after every status read so that an open confirm judges its block again.
  const [status, setStatus] = useState<StatusKnowledge>({ activeRun: null, judgeKey: 0 });
  const [filter, setFilter] = useState(() => listMemory.filter);
  const [pages, setPages] = useState(() => listMemory.pages);
  const [confirm, dispatchConfirm] = useReducer(confirmSlotReducer, NO_CONFIRM);
  const start = useStartOfScreen();
  const [openFlows, setOpenFlows] = useState(() => listMemory.openFlows);
  const [now, setNow] = useState(() => Date.now());
  const [focusRow, setFocusRow] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const query = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  const statusSeq = useRef(0);
  const keeper = useFocusKeeper(heading, SESSION_AROUND);
  const goBack = useListPlace({ filter, pages, openFlows });

  // R185: one read at a time; what comes while it reads is merged and read once after it.
  const queue = useMemo(() => {
    const q: ReloadQueue<SessionListScope> = new ReloadQueue<SessionListScope>(async (scope) => {
      const read = await readScope(getJson, scope);
      if (!alive.current) return;
      // A scoped read that failed would leave a stale run (say, 「분석 중」 after it ended): everything is read again.
      if (read.kind === "reread_all") q.request(ALL);
      setLoad((before) => applyScope(before, read));
      setNow(Date.now());
    }, mergeSessionListScopes);
    return q;
  }, []);

  // R196: the status's active run. Reads may overlap, so only the answer of the latest one counts; a failed read changes
  // nothing (an open confirm is not judged again on stale knowledge).
  const readStatus = useCallback(() => {
    const seq = ++statusSeq.current;
    void readActiveRun(getJson).then((run) => {
      if (alive.current && seq === statusSeq.current) setStatus((known) => afterStatusRead(known, run));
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

  // R173, R239, R240: once the first read is done the list goes back to where it was left, before it is seen elsewhere, and
  // the focus to what was pressed there. On a first visit, at the top and after a read that failed the h1 takes the focus.
  const first = load.kind;
  const arrived = useRef(false);
  useLayoutEffect(() => {
    if (first === "loading" || arrived.current) return;
    arrived.current = true;
    const target = first === "ok" ? goBack() : null;
    if (target) target.focus({ preventScroll: true });
    else heading.current?.focus();
  }, [first, goBack]);

  // R192: the time gone by of a running run, computed again every 30 s (outside any live region, R230).
  const anyRunning = load.kind === "ok" && load.parts.some((p) => p.data?.analyses.some((r) => isRunningStatus(r.status)));
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS);
    return () => clearInterval(timer);
  }, [anyRunning]);

  // R228, WCAG 2.4.3: a control of the screen that went (a reread that succeeded, a band or a 「진행 보기」 whose run
  // ended, an 「분석」 whose run started elsewhere, a confirm that closed under a row that runs now) gives the focus to the
  // nearest heading still drawn: the confirm's h4, the row's h3, the day's h2, else the h1 (SESSION_AROUND).
  useLayoutEffect(() => keeper.check());

  const pagesOf = (f: SessionFilter) => pagesAfterFilter(confirm, filterSessions(sessionsOf(load, confirm.held).items, f));
  const on: SessionListViewProps["on"] = {
    filter: (f) => {
      setFilter(f);
      setPages(pagesOf(f));
      // R187, R195: a confirm that does not send closes, so its row cannot come back later with it open.
      dispatchConfirm({ type: "filter" });
    },
    more: (first) => {
      setPages((n) => n + 1);
      if (first) setFocusRow(sessionHeadingId(first));
    },
    reload: readAll,
    clearQuery: () => {
      setFilter((f) => ({ ...f, query: "" }));
      setPages(pagesOf({ ...filter, query: "" }));
      dispatchConfirm({ type: "filter" });
      query.current?.focus();
    },
    toggleConfirm: (key, open, held) => dispatchConfirm({ type: "toggle", key, open, held }),
    confirmOpened: (key) => dispatchConfirm({ type: "opened", key }),
    confirmBusy: (key, busy, unseen) => dispatchConfirm({ type: "busy", key, busy, unseen }),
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
    <FocusKeeper keeper={keeper}>
      <FocusAfterMore id={focusRow} setId={setFocusRow} />
      <StartOfScreen value={start}>
        <SessionListView
          load={load}
          activeRun={status.activeRun}
          judgeKey={status.judgeKey}
          filter={filter}
          pages={pages}
          openConfirm={confirm.key}
          confirmTakesFocus={confirm.takeFocus}
          confirmSending={confirm.sending}
          heldRow={confirm.held}
          openFlows={openFlows}
          now={now}
          on={on}
          headingRef={heading}
          queryRef={query}
          onFocus={keeper.onFocus}
          onBlur={keeper.onBlur}
        />
      </StartOfScreen>
    </FocusKeeper>
  );
}

/**
 * R188: after 「세션 더 보기」, the title of the first session it added takes the focus. Drawn before the list, so that
 * this runs before every keeper check of the list (a child's layout effects run before its parent's, an earlier sibling's
 * before a later one's, so an open flow list checks before the screen does): the button that goes with the last page
 * then does not send the focus to the h1 first.
 */
function FocusAfterMore({ id, setId }: { id: string | null; setId: (id: null) => void }) {
  useLayoutEffect(() => {
    if (id === null) return;
    document.getElementById(id)?.focus();
    setId(null);
  }, [id, setId]);
  return null;
}

export interface SessionListViewProps {
  load: ListLoad;
  activeRun: StatusResponse["activeRun"];
  judgeKey: number;
  filter: SessionFilter;
  /** How many pages of PAGE_SIZE are shown (R188). */
  pages: number;
  /** The key of the open confirm (confirmKeyOf a row): one at a time (R195, R318). */
  openConfirm: string | null;
  /** The open confirm is still to take the focus (it was opened by its button and has not mounted yet). */
  confirmTakesFocus?: boolean;
  /** The open confirm is sending (R198): no row's button can open or close one meanwhile. */
  confirmSending?: boolean;
  /** The row of the open confirm, held where it was when that opened (mergeSessions). */
  heldRow: HeldRow | null;
  openFlows: ReadonlySet<string>;
  now: number;
  /** The browser's own when absent; tests give one. */
  timeZone?: string;
  headingRef?: Ref<HTMLHeadingElement>;
  queryRef?: Ref<HTMLInputElement>;
  /** R228: the screen's focus keeper records where the focus is (useFocusKeeper). */
  onFocus?(e: FocusEvent<HTMLElement>): void;
  onBlur?(e: FocusEvent<HTMLElement>): void;
  on: {
    filter(f: SessionFilter): void;
    /** `first`: the first session the next page adds. */
    more(first: SessionItem | undefined): void;
    reload(): void;
    clearQuery(): void;
    /** `held`: where the row stands now. */
    toggleConfirm(key: string, open: boolean, held: HeldRow): void;
    confirmOpened(key: string): void;
    confirmBusy(key: string, busy: boolean, unseen: boolean): void;
    toggleFlows(key: string): void;
    running(): void;
  };
}

export function SessionListView(props: SessionListViewProps) {
  const { load, activeRun, judgeKey, filter, pages, openConfirm, confirmTakesFocus = false, confirmSending = false, heldRow, openFlows, now, timeZone, headingRef, queryRef, onFocus, onBlur, on } = props;
  const parts = load.kind === "ok" ? load.parts : [];
  const workspaces = parts.map((p) => p.workspace);
  const { items, skippedFiles } = sessionsOf(load, heldRow);
  const failedParts = parts.filter((p) => p.data === null);

  // A chosen workspace that is gone counts as none.
  const chosen = workspaces.find((w) => w.id === filter.workspaceId) ?? null;
  const shownFilter = { workspaceId: chosen?.id ?? null, query: filter.query };
  const filtered = filterSessions(items, shownFilter);
  const visible = filtered.slice(0, PAGE_SIZE * pages);
  const groups = dayGroupsOf(visible, filtered, { now: new Date(now), timeZone });
  const blocker = blockerOf(items, activeRun);
  const words = filter.query.normalize("NFC").trim();
  // R186, R189: a workspace in the filter's scope that could not be read may have sessions; it is named above instead.
  const unreadInScope = failedParts.some((p) => chosen === null || p.workspace.id === chosen.id);

  const status =
    load.kind === "loading"
      ? "세션을 불러오는 중입니다."
      : load.kind === "no_session"
        ? NO_SESSION_TEXT
        : load.kind === "ok" && workspaces.length > 0
          ? countText(filtered.length, visible.length, skippedFiles)
          : "";

  return (
    <main className="screen" onFocus={onFocus} onBlur={onBlur}>
      <div className="page-head">
        <div>
          <h1 tabIndex={-1} ref={headingRef}>
            세션
          </h1>
          <p className="lead">작업 폴더에서 시작한 Claude Code 세션입니다. 최근에 활동한 세션이 위에 있고, 날짜와 시각은 마지막 활동을 기준으로 합니다.</p>
        </div>
        {workspaces.length > 0 && <SessionFilters workspaces={workspaces} filter={shownFilter} onFilter={on.filter} queryRef={queryRef} />}
      </div>

      <RunningBand running={runningRun(items)} />

      {failedParts.map(({ workspace: w, failedAt }) => (
        <div className="warn-band" key={w.id}>
          <Icon name="warning" />
          <p role="alert">
            <ReadFailed text={workspaceFailedText(w.name)} at={failedAt} timeZone={timeZone} />
          </p>
          <button className="secondary small long-label" type="button" onClick={on.reload}>
            {workspaceRetryText(w.name)}
          </button>
        </div>
      ))}

      <p className="count" role="status">
        {status}
      </p>

      {load.kind === "failed" && (
        <div className="run-problem">
          <p role="alert" className="problem">
            <ReadFailed text="세션을 불러오지 못했습니다." at={load.at} timeZone={timeZone} />
          </p>
          <button type="button" onClick={on.reload}>
            세션 다시 읽기
          </button>
        </div>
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
          {groups.map((g) => (
            <SessionDay key={g.key} group={g} headingId={`session-day-${g.key}`}>
              {g.items.map((item) => {
                const key = rowKeyOf(item);
                const confirm = openConfirmOf(openConfirm, key);
                return (
                  <SessionRow
                    key={key}
                    item={item}
                    state={rowStateOf(item)}
                    previousFlows={latestVerifiedFlows(item)}
                    blockedBy={blocker}
                    judgeKey={judgeKey}
                    confirm={confirm}
                    confirmTakesFocus={confirm !== null && confirmTakesFocus}
                    confirmSending={confirmSending}
                    flowsOpen={openFlows.has(key)}
                    now={now}
                    timeZone={timeZone}
                    onToggleConfirm={(resume, open) => on.toggleConfirm(confirmKeyOf(key, resume), open, { row: key, at: lastActivityOf(item) })}
                    onConfirmOpened={() => confirm && on.confirmOpened(confirm.key)}
                    onConfirmBusy={(busy, unseen) => confirm && on.confirmBusy(confirm.key, busy, unseen)}
                    onToggleFlows={() => on.toggleFlows(key)}
                    onReloadList={on.reload}
                    onRunning={on.running}
                  />
                );
              })}
            </SessionDay>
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
