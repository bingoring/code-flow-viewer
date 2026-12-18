// R215-R218: a registered workspace in the settings: its name, path and meta, its repos with their default copy, scanning
// it again and deleting it. A write never changes what the card shows by itself: it asks the screen to read again
// (R185), and shows what it sent until that read comes.
import { useEffect, useLayoutEffect, useReducer, useRef, useState, type Ref } from "react";
import type { DeleteWorkspaceResponse, SetDefaultCopyRequest, StatusResponse, WorkspaceListItem, WorkspaceReposResponse, WorkspaceScanResponse } from "../../shared/api";
import { requestJson } from "../api";
import { Icon } from "../flow/icons";
import { MetaRow } from "../MetaRow";
import type { SettingsScope } from "../reload";
import type { Part, Repo } from "./data";
import { DeleteConfirmView } from "./DeleteConfirm";
import { DELETE_CLOSED, deleteAnswerOf, deleteConfirmReducer, deleteRequestOf, nameMatches, needsName, shownCounts, type DeleteAction, type DeleteState } from "./deleteConfirmState";
import { useKeepFocus } from "./focus";
import {
  AUTO_COPY,
  copyChangedText,
  copyErrorText,
  copyValueOf,
  DELETE_TRIGGER,
  foundText,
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

const scopeOf = (over: Partial<SettingsScope>): SettingsScope => ({ workspaces: false, reposOf: new Set(), server: false, model: false, ...over });

export const workspaceHeadingId = (id: number): string => `ws-${id}`;

/** What the card says in its status: a scan or a change done (with the scan's notes), or a scan that failed. */
export type CardNote = { kind: "done"; text: string; memo: string[] } | { kind: "failed"; text: string };

/** What the card holds of its own, beside what the screen read. */
export interface CardLocal {
  scanning: boolean;
  note: CardNote | null;
  copyPending: ReadonlyMap<string, string>;
  copyError: { repoKey: string; text: string } | null;
  confirm: DeleteState;
}

export const CARD_IDLE: CardLocal = { scanning: false, note: null, copyPending: new Map(), copyError: null, confirm: DELETE_CLOSED };

export interface WorkspaceCardProps {
  workspace: WorkspaceListItem;
  repos: Part<Repo[]> | undefined;
  activeRun: StatusResponse["activeRun"];
  timeZone?: string;
  on: {
    /** R185: read again what a write changed. */
    request(scope: SettingsScope): void;
    retryRepos(id: number): void;
    /** R218: deleted; the screen says so and gives the focus to the section's heading. */
    deleted(ws: { id: number; name: string }): void;
    noSession(): void;
  };
}

/** A change of the default copy being saved: `seq` tells a later change of the same repo from it; `done` once saved. */
type Pending = { value: string; seq: number; done: boolean };

export function WorkspaceCard({ workspace, repos, activeRun, timeZone, on }: WorkspaceCardProps) {
  const [scanning, setScanning] = useState(false);
  const [note, setNote] = useState<CardNote | null>(null);
  const [pending, setPending] = useState<ReadonlyMap<string, Pending>>(() => new Map());
  const [copyError, setCopyError] = useState<CardLocal["copyError"]>(null);
  const [confirm, dispatch] = useReducer(deleteConfirmReducer, DELETE_CLOSED);
  const mounted = useRef(false);
  // A second press before the screen draws again sends nothing (R228).
  const busy = useRef({ scan: false, delete: false });
  const seq = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const focusTitle = useRef(false);
  const shownConfirm = useRef(confirm);
  const listCounts = { analyses: workspace.analysisCount, flows: workspace.flowCount };
  const counts = useRef(listCounts);
  counts.current = listCounts;
  const id = workspace.id;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // R216: once the repos are read again, the saved changes are theirs to show.
  useEffect(() => setPending((p) => ([...p.values()].some((x) => x.done) ? new Map([...p].filter(([, x]) => !x.done)) : p)), [repos]);

  // R218, R228: opened by its button, the confirm's title takes the focus; closed by the user, the button takes it back.
  useLayoutEffect(() => {
    const before = shownConfirm.current;
    shownConfirm.current = confirm;
    if (confirm.kind === "open" && focusTitle.current) {
      focusTitle.current = false;
      title.current?.focus();
    } else if (confirm.kind === "closed" && confirm.returnFocus && before.kind !== "closed") trigger.current?.focus();
  }, [confirm]);
  // Every other way a control of the card goes (a select, a retry, the confirm's inputs) gives the focus to a heading.
  useKeepFocus();

  const deleted = confirm.kind === "deleted";

  const rescan = () => {
    if (busy.current.scan || deleted) return;
    busy.current.scan = true;
    setScanning(true);
    setNote(null);
    void requestJson<WorkspaceScanResponse>(`/api/workspaces/${id}/scan`, { method: "POST" }).then((res) => {
      busy.current.scan = false;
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
    setCopyError(null);
    setNote(null);
    setPending((p) => new Map(p).set(repo.key, { value, seq: mine, done: false }));
    const body: SetDefaultCopyRequest = { repoKey: repo.key, path: value === AUTO_COPY ? null : value };
    void requestJson<WorkspaceReposResponse>(`/api/workspaces/${id}/default-copy`, { method: "POST", body }).then((res) => {
      if (!res.ok && res.status === 401) return on.noSession();
      on.request(scopeOf({ reposOf: new Set([id]) }));
      if (!mounted.current) return;
      // A later change of the same repo answers for itself.
      const latest = (p: ReadonlyMap<string, Pending>) => p.get(repo.key)?.seq === mine;
      if (res.ok) {
        setPending((p) => (latest(p) ? new Map(p).set(repo.key, { value, seq: mine, done: true }) : p));
        setNote({ kind: "done", text: copyChangedText(repo, value, workspace), memo: [] });
      } else {
        // R216: the choice goes back to what the server has, and says why under it.
        setPending((p) => {
          if (!latest(p)) return p;
          const next = new Map(p);
          next.delete(repo.key);
          return next;
        });
        setCopyError({ repoKey: repo.key, text: copyErrorText(res) });
      }
    });
  };

  const toggleDelete = () => {
    if (deleted) return;
    if (confirm.kind === "closed") {
      focusTitle.current = true;
      dispatch({ type: "open" });
      // R218: the counts and the run in progress as they are now.
      on.request(scopeOf({ workspaces: true, server: true }));
    } else dispatch({ type: "close" });
  };

  const sendDelete = () => {
    if (busy.current.delete || confirm.kind !== "open" || activeRun?.workspaceId === id) return;
    const shown = shownCounts(listCounts, confirm);
    if (needsName(shown) && !nameMatches(confirm.typed, workspace.name)) {
      dispatch({ type: "mismatch" });
      nameInput.current?.focus();
      return;
    }
    busy.current.delete = true;
    dispatch({ type: "send" });
    void requestJson<DeleteWorkspaceResponse>(`/api/workspaces/${id}`, { method: "DELETE", body: deleteRequestOf(shown) }).then((res) => {
      busy.current.delete = false;
      const answer = deleteAnswerOf(res);
      if (mounted.current) dispatch({ type: "answer", answer, seen: counts.current });
      // The screen acts even when this card is gone already (the list read without it came first).
      if (answer.kind === "deleted") on.deleted({ id, name: workspace.name });
      else if (answer.kind === "no_session") on.noSession();
      else if (answer.kind === "changed") on.request(scopeOf({ workspaces: true }));
      else on.request(scopeOf({ workspaces: true, server: answer.running }));
    });
  };

  const local: CardLocal = { scanning, note, copyPending: new Map([...pending].map(([k, p]) => [k, p.value])), copyError, confirm };
  return (
    <WorkspaceCardView
      workspace={workspace}
      repos={repos}
      activeRun={activeRun}
      local={local}
      timeZone={timeZone}
      refs={{ trigger, title, nameInput }}
      on={{ rescan, toggleDelete, retryRepos: () => on.retryRepos(id), changeCopy, deleteAction: (a: DeleteAction) => dispatch(a), sendDelete }}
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
  const { scanning, note, copyPending, copyError, confirm } = local;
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
          {/* R217, R228: while it scans, the button keeps its place and the focus; a press does nothing. */}
          <button className="secondary small" type="button" aria-disabled={scanning || inert ? "true" : undefined} onClick={on.rescan}>
            {scanning ? SCANNING_TEXT : RESCAN_BUTTON}
          </button>
          <button ref={refs?.trigger} className="secondary small danger-trigger" type="button" aria-expanded={open} aria-disabled={inert ? "true" : undefined} onClick={on.toggleDelete}>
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
      {repos?.failed === true && (
        <div className="warn-band">
          <Icon name="warning" />
          <p role="alert">{reposFailedText(workspace.name)}</p>
          <button className="secondary small" type="button" onClick={on.retryRepos}>
            {reposRetryText(workspace.name)}
          </button>
        </div>
      )}
      {(repos === undefined || (repos.value === null && !repos.failed)) && <p className="ws-note">{REPOS_LOADING_TEXT}</p>}
      {repos?.value?.length === 0 && <p className="ws-note">{REPOS_EMPTY_TEXT}</p>}
      {repos?.value != null && repos.value.length > 0 && <RepoTable workspace={workspace} repos={repos.value} pending={copyPending} error={copyError} onChange={on.changeCopy} />}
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
