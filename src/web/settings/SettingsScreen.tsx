// R214-R221: the settings (#/settings): the workspaces (register, their repos and default copies, scan again, delete),
// the analyzer (model, probe) and the server. Every read goes through one ReloadQueue (R185): an open of the stream
// reads everything, an event what it changes (reloadPlanOf), a write what it changed. The drawing is SettingsView.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type Ref } from "react";
import { getJson } from "../api";
import { FocusKeeper, useFocusKeeper } from "../focusKeeper";
import { focusFell } from "../focusLoss";
import { NO_SESSION_TEXT } from "../format";
import { mergeSettingsScopes, ReloadQueue, reloadPlanOf, serverEventOf, type SettingsScope } from "../reload";
import { useReread, useServerEvent } from "../serverEvents";
import { anyGone, applySettingsRead, fullScope, INITIAL_SETTINGS, readSettings, retryPart, retryScope, scopeOf, type RetryOf, type SettingsState } from "./data";
import { deletedText } from "./deleteConfirmState";
import { registerFocusStep, SETTINGS_AROUND } from "./focus";
import { WORKSPACES_EMPTY_TEXT, WORKSPACES_FAILED_TEXT, WORKSPACES_LOADING_TEXT, WORKSPACES_RETRY_TEXT } from "./model";
import { ModelSetting } from "./ModelSetting";
import { ProbeSection } from "./ProbeSection";
import { RegisterForm, type Registered } from "./RegisterForm";
import { ServerSection } from "./ServerSection";
import { WarnBand } from "./WarnBand";
import { WorkspaceCard, workspaceHeadingId } from "./WorkspaceCard";

/** What the workspace section says after the form: a registration (with its scan's notes) or a deletion done. */
export interface SectionNote {
  text: string;
  memo: string[];
}

/** The focus is inside the element, or fell out of everything (its control went). */
const focusInsideOrFell = (el: Element | null | undefined): boolean => focusFell() || (el?.contains(document.activeElement) ?? false);

export function SettingsScreen() {
  const [state, setState] = useState<SettingsState>(INITIAL_SETTINGS);
  const [note, setNote] = useState<SectionNote | null>(null);
  const [loaded, setLoaded] = useState(false);
  // R214: the workspace just registered, whose heading takes the focus once its card is drawn; `after`: the reads started
  // before it (registerFocusStep). `applied`: the last read drawn, counted from 1 as they start.
  const [focusWorkspace, setFocusWorkspace] = useState<{ id: number; after: number } | null>(null);
  const [applied, setApplied] = useState(0);
  const started = useRef(0);
  const h1 = useRef<HTMLHeadingElement>(null);
  const main = useRef<HTMLElement>(null);
  const wsHeading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const alive = useRef(true);
  const latest = useRef(state);
  latest.current = state;
  const keeper = useFocusKeeper(h1, SETTINGS_AROUND);

  // R185: one read at a time; what comes while it reads is merged and read once after it.
  const queue = useMemo(() => {
    const q: ReloadQueue<SettingsScope> = new ReloadQueue<SettingsScope>(async (scope) => {
      const seq = ++started.current;
      const read = await readSettings(getJson, scope, new Set(latest.current.repos.keys()));
      if (!alive.current) return;
      setState((before) => applySettingsRead(before, read));
      setApplied(seq);
      setLoaded(true);
      // A workspace whose repos are gone (404) was deleted meanwhile: the list without it.
      if (anyGone(read)) q.request(scopeOf({ workspaces: true }));
    }, mergeSettingsScopes);
    return q;
  }, []);

  const readAll = useCallback(() => queue.request(fullScope(latest.current)), [queue]);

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
  const onEvent = (kind: "workspace" | "status" | "settings") => (data: unknown) => {
    const e = serverEventOf(kind, data);
    const plan = e && reloadPlanOf("settings", e);
    if (plan) queue.request(plan);
  };
  useServerEvent("workspace", onEvent("workspace"));
  useServerEvent("status", onEvent("status"));
  useServerEvent("settings", onEvent("settings"));

  // R173: the h1 takes the focus once the first read is done, unless the user is in the screen already.
  useEffect(() => {
    if (loaded && !main.current?.contains(document.activeElement)) h1.current?.focus();
  }, [loaded]);

  // R214: the new workspace's heading takes the focus when its card is drawn, if the focus is still at the form; a read
  // started after the registration that came without the card drops the wish.
  useLayoutEffect(() => {
    if (focusWorkspace === null) return;
    const heading = document.getElementById(workspaceHeadingId(focusWorkspace.id));
    const step = registerFocusStep(focusWorkspace, { drawn: heading !== null, applied });
    if (step === "wait") return;
    setFocusWorkspace(null);
    if (step === "focus" && focusInsideOrFell(form.current)) heading?.focus();
  }, [focusWorkspace, applied, state]);

  // R228: a control of the screen that went (a retry, a card, a section) gives the focus to the nearest heading.
  useLayoutEffect(() => keeper.check());

  const on: SettingsViewProps["on"] = {
    request: (scope) => {
      if (alive.current) queue.request(scope);
    },
    retry: (of) => {
      setState((s) => retryPart(s, of));
      queue.request(retryScope(of));
    },
    cleared: () => setNote(null),
    registered: (r) => {
      if (!alive.current) return;
      setNote({ text: r.text, memo: r.memo });
      setFocusWorkspace({ id: r.id, after: started.current });
      queue.request(scopeOf({ workspaces: true, reposOf: new Set([r.id]) }));
    },
    deleted: (ws) => {
      if (!alive.current) return;
      setNote({ text: deletedText(ws.name), memo: [] });
      // R218: from the card that goes to the section's heading (not when the user went elsewhere meanwhile).
      if (focusInsideOrFell(document.getElementById(workspaceHeadingId(ws.id))?.closest(".ws"))) wsHeading.current?.focus();
      queue.request(scopeOf({ workspaces: true }));
    },
    noSession: () => {
      if (alive.current) setState((s) => ({ ...s, noSession: true }));
    },
  };

  return (
    <FocusKeeper keeper={keeper}>
      <SettingsView state={state} note={note} refs={{ main, h1, workspaces: wsHeading, form }} onFocus={keeper.onFocus} onBlur={keeper.onBlur} on={on} />
    </FocusKeeper>
  );
}

export interface SettingsViewProps {
  state: SettingsState;
  note: SectionNote | null;
  /** The browser's own when absent; tests give one. */
  timeZone?: string;
  refs?: { main?: Ref<HTMLElement>; h1?: Ref<HTMLHeadingElement>; workspaces?: Ref<HTMLHeadingElement>; form?: Ref<HTMLFormElement> };
  onFocus?(e: FocusEvent<HTMLElement>): void;
  onBlur?(e: FocusEvent<HTMLElement>): void;
  on: {
    request(scope: SettingsScope): void;
    retry(of: RetryOf): void;
    /** A registration was sent for: the section's last note is over. */
    cleared(): void;
    registered(r: Registered): void;
    deleted(ws: { id: number; name: string }): void;
    noSession(): void;
  };
}

export function SettingsView({ state, note, timeZone, refs, onFocus, onBlur, on }: SettingsViewProps) {
  const workspaces = state.workspaces.value;
  const activeRun = state.status.value?.activeRun ?? null;
  return (
    <main className="screen screen-mid" ref={refs?.main} onFocus={onFocus} onBlur={onBlur}>
      <h1 tabIndex={-1} ref={refs?.h1}>
        설정
      </h1>
      {state.noSession ? (
        <p role="alert" className="problem">
          {NO_SESSION_TEXT}
        </p>
      ) : (
        <>
          <section className="set-sec" aria-labelledby="set-ws">
            <div className="set-aside">
              <h2 id="set-ws" tabIndex={-1} ref={refs?.workspaces}>
                작업 폴더
              </h2>
              <p>작업 폴더 안의 git 레포를 찾아 세션과 묶습니다. 레포와 세션 기록 파일은 바꾸지 않습니다.</p>
            </div>
            <div className="set-body">
              <RegisterForm workspaces={workspaces ?? []} formRef={refs?.form} on={{ started: on.cleared, registered: on.registered, noSession: on.noSession }} />
              <div role="status">
                {note !== null && (
                  <>
                    <p className="ws-note is-done">{note.text}</p>
                    {note.memo.map((m, i) => (
                      <p className="ws-note" key={i}>
                        {m}
                      </p>
                    ))}
                  </>
                )}
              </div>
              {state.workspaces.failedAt !== null && <WarnBand text={WORKSPACES_FAILED_TEXT} at={state.workspaces.failedAt} timeZone={timeZone} retryText={WORKSPACES_RETRY_TEXT} onRetry={() => on.retry({ part: "workspaces" })} />}
              {workspaces === null && state.workspaces.failedAt === null && <p className="ws-note">{WORKSPACES_LOADING_TEXT}</p>}
              {workspaces?.length === 0 && <p className="ws-note">{WORKSPACES_EMPTY_TEXT}</p>}
              {workspaces?.map((w) => (
                <WorkspaceCard
                  key={w.id}
                  workspace={w}
                  repos={state.repos.get(w.id)}
                  activeRun={activeRun}
                  timeZone={timeZone}
                  on={{ request: on.request, retryRepos: (id) => on.retry({ part: "repos", id }), deleted: on.deleted, noSession: on.noSession }}
                />
              ))}
            </div>
          </section>

          <section className="set-sec" aria-labelledby="set-analyzer">
            <div className="set-aside">
              <h2 id="set-analyzer" tabIndex={-1}>
                분석기
              </h2>
              <p>세션 분석은 이 컴퓨터의 Claude Code(claude)를 지금 로그인한 계정으로 실행합니다.</p>
            </div>
            <div className="set-body">
              <ModelSetting model={state.model} on={{ request: on.request, retry: () => on.retry({ part: "model" }), noSession: on.noSession }} />
              <ProbeSection status={state.status} timeZone={timeZone} on={{ request: on.request, noSession: on.noSession }} />
            </div>
          </section>

          <section className="set-sec" aria-labelledby="set-server">
            <div className="set-aside">
              <h2 id="set-server" tabIndex={-1}>
                서버
              </h2>
            </div>
            <div className="set-body">
              <ServerSection status={state.status} timeZone={timeZone} onRetry={() => on.retry({ part: "status" })} />
            </div>
          </section>
        </>
      )}
    </main>
  );
}
