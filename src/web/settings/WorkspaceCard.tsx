// R215-R218: a registered workspace in the settings: its name, path and meta, its repos with their default copy, scanning
// it again and deleting it. A write never changes what the card shows by itself: it asks the screen to read again
// (R185), and shows what it sent until that read comes.
import { useEffect, useRef, useState, type Ref } from "react";
import type { SetDefaultCopyRequest, StatusResponse, WorkspaceListItem, WorkspaceReposResponse, WorkspaceScanResponse } from "../../shared/api";
import { requestJson } from "../api";
import { Icon } from "../flow/icons";
import { useKeepFocus } from "../focusKeeper";
import { MetaRow } from "../MetaRow";
import { scopeOf, type Part, type Repo } from "./data";
import { DeleteConfirmView } from "./DeleteConfirm";
import { DELETE_CLOSED, shownCounts, type DeleteAction, type DeleteState } from "./deleteConfirmState";
import {
  AUTO_COPY,
  copyChangedText,
  copyErrorText,
  copyValueOf,
  DELETE_TRIGGER,
  foundText,
  pendingAfterReposRead,
  REPOS_EMPTY_TEXT,
  REPOS_LOADING_TEXT,
  reposFailedText,
  reposRetryText,
  RESCAN_BUTTON,
  rescanAnswerOf,
  SCANNING_TEXT,
  scanMemo,
  workspaceMetaOf,
} from "./model";
import { RepoTable } from "./RepoTable";
import { useDeleteWorkspace, type DeleteWorkspaceOn } from "./useDeleteWorkspace";
import { useMounted } from "./useMounted";
import { WarnBand } from "./WarnBand";

export const workspaceHeadingId = (id: number): string => `ws-${id}`;

/** What the card says in its status: a scan or a change done (with the scan's notes), or a scan that failed. */
export type CardNote = { kind: "done"; text: string; memo: string[] } | { kind: "failed"; text: string };

/** What the card holds of its own, beside what the screen read. */
export interface CardLocal {
  scanning: boolean;
  note: CardNote | null;
  copyPending: ReadonlyMap<string, string>;
  /** Why the last change of a repo was refused, by its key, until that repo is changed again. */
  copyErrors: ReadonlyMap<string, string>;
  confirm: DeleteState;
}

export const CARD_IDLE: CardLocal = { scanning: false, note: null, copyPending: new Map(), copyErrors: new Map(), confirm: DELETE_CLOSED };

export interface WorkspaceCardProps {
  workspace: WorkspaceListItem;
  repos: Part<Repo[]> | undefined;
  activeRun: StatusResponse["activeRun"];
  timeZone?: string;
  /** `request`: read again what a write changed (R185). */
  on: DeleteWorkspaceOn & { retryRepos(id: number): void };
}

const withoutKey = <V,>(map: ReadonlyMap<string, V>, key: string): ReadonlyMap<string, V> => new Map([...map].filter(([k]) => k !== key));

/** A change of the default copy being saved; `done` once saved. */
type Pending = { value: string; done: boolean };

export function WorkspaceCard({ workspace, repos, activeRun, timeZone, on }: WorkspaceCardProps) {
  const [scanning, setScanning] = useState(false);
  const [note, setNote] = useState<CardNote | null>(null);
  const [pending, setPending] = useState<ReadonlyMap<string, Pending>>(() => new Map());
  const [copyErrors, setCopyErrors] = useState<CardLocal["copyErrors"]>(() => new Map());
  const del = useDeleteWorkspace(workspace, activeRun, on);
  const mounted = useMounted();
  // A second press before the card draws again sends nothing (R228).
  const scanBusy = useRef(false);
  const seq = useRef(0);
  /** The last change of each repo, by its number: only its answer counts. */
  const latestChange = useRef(new Map<string, number>());
  const id = workspace.id;

  // R185, R216: once the repos are read again, the saved changes are theirs to show (not after a read that failed, nor
  // at a retry).
  const seen = useRef(repos);
  useEffect(() => {
    const before = seen.current;
    seen.current = repos;
    setPending((p) => pendingAfterReposRead(p, before, repos));
  }, [repos]);
  // Every other way a control of the card goes (a select, a retry, the confirm's inputs) gives the focus to a heading.
  useKeepFocus();

  const deleted = del.confirm.kind === "deleted";

  const rescan = () => {
    if (scanBusy.current || deleted) return;
    scanBusy.current = true;
    setScanning(true);
    setNote(null);
    void requestJson<WorkspaceScanResponse>(`/api/workspaces/${id}/scan`, { method: "POST" }).then((res) => {
      scanBusy.current = false;
      const answer = rescanAnswerOf(res);
      if (answer.kind === "no_session") return on.noSession();
      on.request(answer.kind === "failed" && answer.gone ? scopeOf({ workspaces: true }) : scopeOf({ workspaces: true, reposOf: new Set([id]) }));
      if (!mounted.current) return;
      setScanning(false);
      setNote(answer.kind === "found" ? { kind: "done", text: foundText(answer.scan.repos.length), memo: scanMemo(answer.scan, workspace) } : { kind: "failed", text: answer.text });
    });
  };

  const changeCopy = (repo: Repo, value: string) => {
    if (deleted || value === (pending.get(repo.key)?.value ?? copyValueOf(repo))) return;
    const mine = ++seq.current;
    latestChange.current.set(repo.key, mine);
    setCopyErrors((e) => withoutKey(e, repo.key));
    setNote(null);
    setPending((p) => new Map(p).set(repo.key, { value, done: false }));
    const body: SetDefaultCopyRequest = { repoKey: repo.key, path: value === AUTO_COPY ? null : value };
    void requestJson<WorkspaceReposResponse>(`/api/workspaces/${id}/default-copy`, { method: "POST", body }).then((res) => {
      if (!res.ok && res.status === 401) return on.noSession();
      on.request(scopeOf({ reposOf: new Set([id]) }));
      if (!mounted.current) return;
      // A later change of the same repo answers for itself, in what it says too.
      if (latestChange.current.get(repo.key) !== mine) return;
      if (res.ok) {
        setPending((p) => (p.has(repo.key) ? new Map(p).set(repo.key, { value, done: true }) : p));
        setNote({ kind: "done", text: copyChangedText(repo, value, workspace), memo: [] });
      } else {
        // R216: the choice goes back to what the server has, and says why under it.
        setPending((p) => withoutKey(p, repo.key));
        setCopyErrors((e) => new Map(e).set(repo.key, copyErrorText(res)));
      }
    });
  };

  const local: CardLocal = { scanning, note, copyPending: new Map([...pending].map(([k, p]) => [k, p.value])), copyErrors, confirm: del.confirm };
  return (
    <WorkspaceCardView
      workspace={workspace}
      repos={repos}
      activeRun={activeRun}
      local={local}
      timeZone={timeZone}
      refs={del.refs}
      on={{ rescan, toggleDelete: del.toggle, retryRepos: () => on.retryRepos(id), changeCopy, deleteAction: del.dispatch, sendDelete: del.send }}
    />
  );
}

export interface WorkspaceCardViewProps {
  workspace: WorkspaceListItem;
  repos: Part<Repo[]> | undefined;
  activeRun: StatusResponse["activeRun"];
  local: CardLocal;
  timeZone?: string;
  refs?: { trigger?: Ref<HTMLButtonElement>; title?: Ref<HTMLHeadingElement>; nameInput?: Ref<HTMLInputElement> };
  on: {
    rescan(): void;
    toggleDelete(): void;
    retryRepos(): void;
    changeCopy(repo: Repo, value: string): void;
    deleteAction(action: DeleteAction): void;
    sendDelete(): void;
  };
}

export function WorkspaceCardView({ workspace, repos, activeRun, local, timeZone, refs, on }: WorkspaceCardViewProps) {
  const { scanning, note, copyPending, copyErrors, confirm } = local;
  const headingId = workspaceHeadingId(workspace.id);
  // R218: deleted, the card waits for the list read without it; its buttons do nothing meanwhile.
  const inert = confirm.kind === "deleted";
  const open = confirm.kind === "open" || confirm.kind === "sending";
  const counts = shownCounts({ analyses: workspace.analysisCount, flows: workspace.flowCount }, confirm);
  return (
    <section className="ws" aria-labelledby={headingId}>
      <div className="ws-head">
        <div>
          <h3 id={headingId} tabIndex={-1}>
            {workspace.name}
          </h3>
          <p className="path mono">{workspace.root}</p>
          <MetaRow className="ws-meta" items={workspaceMetaOf(workspace, timeZone)} />
        </div>
        <div className="actions">
          {/* R217, R228: while it scans, the button keeps its place and the focus; a press does nothing. Scanning, its
              words say so and it keeps its colors (data-busy); once the workspace is deleted it is drawn faded. */}
          {/* Every card has these two: each is described by the workspace's name, which tells whose they are. */}
          <button
            className="secondary small"
            type="button"
            aria-disabled={scanning || inert ? "true" : undefined}
            data-busy={scanning ? "true" : undefined}
            aria-describedby={headingId}
            onClick={on.rescan}
          >
            {scanning ? SCANNING_TEXT : RESCAN_BUTTON}
          </button>
          <button ref={refs?.trigger} className="secondary small danger-trigger" type="button" aria-expanded={open} aria-disabled={inert || confirm.kind === "sending" ? "true" : undefined} aria-describedby={headingId} onClick={on.toggleDelete}>
            {DELETE_TRIGGER}
          </button>
        </div>
      </div>
      <DeleteConfirmView
        workspace={workspace}
        counts={counts}
        state={confirm}
        blockedRunId={activeRun !== null && activeRun.workspaceId === workspace.id ? activeRun.runId : null}
        titleRef={refs?.title}
        nameRef={refs?.nameInput}
        onAction={on.deleteAction}
        onSend={on.sendDelete}
      />
      {repos !== undefined && repos.failedAt !== null && <WarnBand text={reposFailedText(workspace.name)} at={repos.failedAt} timeZone={timeZone} retryText={reposRetryText(workspace.name)} longLabel onRetry={on.retryRepos} />}
      {(repos === undefined || (repos.value === null && repos.failedAt === null)) && <p className="ws-note">{REPOS_LOADING_TEXT}</p>}
      {repos?.value?.length === 0 && <p className="ws-note">{REPOS_EMPTY_TEXT}</p>}
      {repos?.value != null && repos.value.length > 0 && <RepoTable workspace={workspace} repos={repos.value} pending={copyPending} errors={copyErrors} onChange={on.changeCopy} />}
      <div role="status">
        {note?.kind === "done" && (
          <>
            <p className="ws-note is-done">{note.text}</p>
            {note.memo.map((m, i) => (
              <p className="ws-note" key={i}>
                {m}
              </p>
            ))}
          </>
        )}
        {note?.kind === "failed" && (
          <p className="field-error">
            <Icon name="error" />
            {note.text}
          </p>
        )}
      </div>
    </section>
  );
}
