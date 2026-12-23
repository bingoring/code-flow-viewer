// R218, R228: the delete confirm of a workspace card. Its machine and words are in deleteConfirmState.ts and its request
// is the card's; this draws it. One section whose h4 is there in every state, so the focus always has a place.
import type { KeyboardEvent, Ref } from "react";
import type { WorkspaceListItem } from "../../shared/api";
import { Icon } from "../flow/icons";
import {
  COUNTS_CHANGED_TEXT,
  DELETE_BLOCKED_TEXT,
  deleteBodyText,
  deleteButtonText,
  deleteEscape,
  deleteTitleText,
  isSendKey,
  NAME_MISMATCH_TEXT,
  NAME_PROMPT,
  needsName,
  type Counts,
  type DeleteAction,
  type DeleteState,
} from "./deleteConfirmState";

export interface DeleteConfirmViewProps {
  workspace: Pick<WorkspaceListItem, "id" | "name">;
  /** The counts shown (shownCounts). */
  counts: Counts;
  state: DeleteState;
  /** R218: the run in progress of this workspace; the confirm cannot delete while it runs. */
  blockedRunId: string | null;
  titleRef?: Ref<HTMLHeadingElement>;
  nameRef?: Ref<HTMLInputElement>;
  onAction(action: DeleteAction): void;
  onSend(): void;
}

export const deleteTitleId = (id: number): string => `del-${id}`;

export function DeleteConfirmView({ workspace, counts, state, blockedRunId, titleRef, nameRef, onAction, onSend }: DeleteConfirmViewProps) {
  if (state.kind !== "open" && state.kind !== "sending") return null;
  const titleId = deleteTitleId(workspace.id);
  const nameId = `del-name-${workspace.id}`;
  const errorId = `${nameId}-err`;
  const sending = state.kind === "sending";
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const action = deleteEscape({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode });
    if (action) onAction(action);
  };
  const nameError = state.kind === "open" && state.nameError;
  return (
    <section className="confirm confirm-danger" aria-labelledby={titleId} onKeyDown={onKeyDown}>
      <h4 id={titleId} tabIndex={-1} ref={titleRef}>
        {deleteTitleText(workspace.name)}
      </h4>
      {blockedRunId !== null && !sending ? (
        <>
          {/* R324: refused while the run was known already: what happened to the press is said here, once. */}
          {state.kind === "open" && state.failure !== null ? <p role="alert">{state.failure}</p> : <p>{DELETE_BLOCKED_TEXT}</p>}
          <div className="actions">
            <a className="button secondary" href={`#/analyses/${blockedRunId}`}>
              진행 보기
            </a>
            <button className="secondary" type="button" onClick={() => onAction({ type: "close" })}>
              닫기
            </button>
          </div>
        </>
      ) : (
        <>
          <p>{deleteBodyText(counts)}</p>
          {state.changed !== null && <p role="alert">{COUNTS_CHANGED_TEXT}</p>}
          {needsName(counts) && (
            <div className="field">
              <label htmlFor={nameId}>
                {NAME_PROMPT}
                <span className="keep">{workspace.name}</span>
              </label>
              <input
                id={nameId}
                ref={nameRef}
                type="text"
                value={state.typed}
                readOnly={sending}
                aria-invalid={nameError ? "true" : undefined}
                aria-describedby={nameError ? errorId : undefined}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => onAction({ type: "type", text: e.target.value })}
                onKeyDown={(e) => {
                  if (!isSendKey({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode })) return;
                  e.preventDefault();
                  onSend();
                }}
              />
              {nameError && (
                <p className="field-error" id={errorId}>
                  <Icon name="error" />
                  {NAME_MISMATCH_TEXT}
                </p>
              )}
            </div>
          )}
          {state.kind === "open" && state.failure !== null && <p role="alert">{state.failure}</p>}
          <div className="actions">
            {/* R228: while it sends both keep their place and the focus; a press does nothing. */}
            {/* R229: its words carry the workspace name, so they wrap. */}
            <button className="danger long-label" type="button" aria-disabled={sending ? "true" : undefined} onClick={onSend}>
              {deleteButtonText(workspace.name)}
            </button>
            <button className="secondary" type="button" aria-disabled={sending ? "true" : undefined} onClick={() => onAction({ type: "close" })}>
              취소
            </button>
          </div>
        </>
      )}
    </section>
  );
}
