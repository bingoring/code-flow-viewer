// R190-R193, R195: one session of the list: the clock of its last activity, its mark, what it was, the state of its
// analysis and its buttons.
// What it opens (the flows, the start confirm) comes last in the row, so the reading order is the order of the DOM.
import { useCallback, useRef, type ReactNode } from "react";
import type { AnalysisRunSummary } from "../../shared/api";
import { Icon } from "../flow/icons";
import { formatClock } from "../format";
import { Mark } from "../Mark";
import { MetaRow } from "../MetaRow";
import {
  instructionCountText,
  lastActivityOf,
  markKindOf,
  readProblemText,
  resumableOf,
  startFolderLabel,
  statusLinesOf,
  type Blocker,
  type RowState,
  type SessionItem,
} from "./model";
import { SessionFlows } from "./SessionFlows";
import { StartConfirm } from "./StartConfirm";
import { RESUME_BUTTON } from "./startConfirmState";

/** The id of a session's title (R188: 「세션 더 보기」 moves the focus to it). */
export const sessionHeadingId = (item: SessionItem): string => `session-${item.workspace.id}-${item.id}`;
/** The id of a session's open flow list (R193: aria-controls of its button). */
export const sessionFlowsId = (item: SessionItem): string => `flows-${item.workspace.id}-${item.id}`;

export interface SessionRowProps {
  item: SessionItem;
  state: RowState;
  /** latestVerifiedFlows (R192). */
  previousFlows: { run: AnalysisRunSummary; count: number } | null;
  /** R196: what blocks a start now. */
  blockedBy: Blocker | null;
  judgeKey: number;
  /** The confirm open in this row (openConfirmOf): of a new analysis (`resume` null) or of the resume of a run. */
  confirm: { resume: string | null } | null;
  /** The confirm was opened by its button and is still to take the focus (R195). */
  confirmTakesFocus: boolean;
  /**
   * A confirm of the list is sending (R198), this row's or another's: 「분석」, 「다시 분석」 and 「이어서 분석」 can neither
   * open nor close one meanwhile, so they say they cannot be pressed (R228).
   */
  confirmSending: boolean;
  flowsOpen: boolean;
  now: number;
  timeZone?: string;
  /**
   * The row's 「분석」, 「다시 분석」 or 「이어서 분석」 (`resume`: its run), or the confirm closing; the list ignores it while
   * the confirm sends (R198).
   */
  onToggleConfirm(resume: string | null, open: boolean): void;
  onConfirmOpened(): void;
  onConfirmBusy(busy: boolean, unseen: boolean): void;
  onToggleFlows(): void;
  /** R197: the confirm asked for the list to be read again. */
  onReloadList(): void;
  /** R198: a start was refused because another run is in progress. */
  onRunning(): void;
}

const TONE = { quiet: "st-head is-quiet", run: "st-head is-run", problem: "st-head is-problem" } as const;

export function SessionRow(props: SessionRowProps) {
  const { item, state, previousFlows, blockedBy, judgeKey, confirm, confirmTakesFocus, confirmSending, flowsOpen, now, timeZone } = props;
  const { onToggleConfirm, onConfirmOpened, onConfirmBusy, onToggleFlows, onReloadList, onRunning } = props;
  // R195, R228: the button that opened the confirm takes the focus back when it closes. A row that runs now has none (its
  // 「진행 보기」 took its place): the screen's keeper gives the focus to the row's title once the confirm goes.
  const trigger = useRef<HTMLButtonElement>(null);
  const resumeTrigger = useRef<HTMLButtonElement>(null);
  const resuming = confirm?.resume ?? null;
  const onClose = useCallback(
    ({ returnFocus, reloadList }: { returnFocus: boolean; reloadList: boolean }) => {
      if (returnFocus) (resuming === null ? trigger : resumeTrigger).current?.focus();
      onToggleConfirm(resuming, false);
      if (reloadList) onReloadList();
    },
    [resuming, onToggleConfirm, onReloadList],
  );

  const lines = statusLinesOf(state, previousFlows, { now, timeZone });
  const lastActivity = lastActivityOf(item);
  const folder = item.cwds[0];
  const branch = item.branches[0];
  const problem = readProblemText(item);
  const flowsId = sessionFlowsId(item);
  // Every row has the same buttons and links: each is described by its session's title, so that a list of controls or a
  // pass with Tab tells whose 「다시 분석」 it is (the visible words stay).
  const describedBy = sessionHeadingId(item);

  // R198, R228: while a confirm sends, a press does nothing (the list ignores it); the words stay, so the button looks
  // unavailable (aria-disabled without data-busy) and keeps the focus.
  const opens = (label: string, resume: string | null): ReactNode => {
    const expanded = confirm !== null && confirm.resume === resume;
    return (
      <button
        className="secondary small"
        type="button"
        aria-expanded={expanded}
        aria-describedby={describedBy}
        aria-disabled={confirmSending ? "true" : undefined}
        ref={resume === null ? trigger : resumeTrigger}
        onClick={() => onToggleConfirm(resume, !expanded)}
      >
        {label}
      </button>
    );
  };
  const analyze = (label: string): ReactNode => opens(label, null);
  // R317: a stopped analysis that kept results: 「이어서 분석」 comes before 「다시 분석」.
  const resumable = resumableOf(item.runs);
  const again = (
    <>
      {resumable !== null && opens(RESUME_BUTTON, resumable.id)}
      {analyze("다시 분석")}
    </>
  );
  // R192, R193: 「흐름 보기」 for the flows that are the latest: the newest run's own, or an earlier analysis's.
  const flowsButton = previousFlows && (
    <button className="secondary small" type="button" aria-expanded={flowsOpen} aria-controls={flowsId} aria-describedby={describedBy} onClick={onToggleFlows}>
      {flowsOpen ? "흐름 접기" : "흐름 보기"}
    </button>
  );
  const progress = (run: AnalysisRunSummary, label: string) => (
    <a className="text-link" href={`#/analyses/${run.id}`} aria-describedby={describedBy}>
      {label}
    </a>
  );
  const actions = ((): ReactNode => {
    switch (state.kind) {
      case "none":
        return analyze("분석");
      case "running":
        return (
          <>
            {flowsButton}
            <a className="button secondary small" href={`#/analyses/${state.run.id}`} aria-describedby={describedBy}>
              진행 보기
            </a>
          </>
        );
      case "no_flows":
        return (
          <>
            {progress(state.run, "분석 결과 보기")}
            {analyze("다시 분석")}
          </>
        );
      case "failed":
        return (
          <>
            {flowsButton}
            {progress(state.run, "실패 이유 보기")}
            {again}
          </>
        );
      case "flows":
      case "unverified":
      case "cancelled":
        return (
          <>
            {flowsButton}
            {again}
          </>
        );
    }
  })();

  return (
    <li className="session">
      <time className="s-time" dateTime={lastActivity ?? undefined}>
        {lastActivity === null ? "" : formatClock(lastActivity, timeZone)}
      </time>
      <Mark kind={markKindOf(state)} className="s-mark" />
      <div className="s-main">
        <h3 id={describedBy} tabIndex={-1}>
          {item.title}
        </h3>
        <MetaRow
          className="s-meta"
          items={[
            folder !== undefined && startFolderLabel(folder, item.workspace),
            branch !== undefined && (
              <>
                <Icon name="branch" strokeWidth={1.5} />
                <span className="visually-hidden">브랜치 </span>
                <span className="mono">{branch}</span>
              </>
            ),
            instructionCountText(item.instructionCount),
          ]}
        />
        {item.firstPrompt !== "" && (
          <p className="s-prompt">
            <span className="prompt-sign" aria-hidden="true">
              &gt;
            </span>
            <span className="visually-hidden">첫 지시: </span>
            <q>{item.firstPrompt}</q>
          </p>
        )}
        {problem !== null && (
          <p className="s-warn">
            <Icon name="warning" />
            {problem}
          </p>
        )}
      </div>
      <div className="s-state">
        <p className={lines.tone === null ? "st-head" : TONE[lines.tone]}>{lines.head}</p>
        {lines.subs.map((sub) => (
          <p className="st-sub" key={sub}>
            {sub}
          </p>
        ))}
      </div>
      <div className="s-actions actions">{actions}</div>
      {flowsOpen && previousFlows && (
        <div className="s-extra" id={flowsId}>
          <SessionFlows workspaceId={item.workspace.id} sessionId={item.id} version={previousFlows.run.id} />
        </div>
      )}
      {confirm !== null && (
        <div className="s-extra is-confirm">
          <StartConfirm
            workspaceId={item.workspace.id}
            session={{ id: item.id, title: item.title }}
            resume={resuming}
            previousFlows={previousFlows?.count ?? null}
            blockedBy={blockedBy}
            judgeKey={judgeKey}
            takeFocus={confirmTakesFocus}
            onOpened={onConfirmOpened}
            onBusy={onConfirmBusy}
            onClose={onClose}
            onRestart={() => onToggleConfirm(null, true)}
            onRunning={onRunning}
          />
        </div>
      )}
    </li>
  );
}
