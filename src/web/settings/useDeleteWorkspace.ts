// R210, R218, R228: deleting a workspace from its card: the confirm's machine (deleteConfirmState.ts), where the focus
// goes when it opens and closes, and its request. The card draws it (DeleteConfirm.tsx).
import { useLayoutEffect, useReducer, useRef } from "react";
import type { DeleteWorkspaceResponse, StatusResponse, WorkspaceListItem } from "../../shared/api";
import { requestJson } from "../api";
import type { SettingsScope } from "../reload";
import { scopeOf } from "./data";
import { DELETE_CLOSED, deleteAnswerOf, deleteConfirmReducer, deleteRequestOf, nameMatches, needsName, shownCounts, type DeleteAction, type DeleteState } from "./deleteConfirmState";
import { useMounted } from "./useMounted";

export interface DeleteWorkspaceOn {
  request(scope: SettingsScope): void;
  /** Deleted; the screen says so and gives the focus to the section's heading. */
  deleted(ws: { id: number; name: string }): void;
  noSession(): void;
}

export function useDeleteWorkspace(workspace: WorkspaceListItem, activeRun: StatusResponse["activeRun"], on: DeleteWorkspaceOn) {
  const [confirm, dispatch] = useReducer(deleteConfirmReducer, DELETE_CLOSED);
  const mounted = useMounted();
  // A second press before the card draws again sends nothing (R228).
  const sending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const focusTitle = useRef(false);
  const shown = useRef<DeleteState>(confirm);
  const listCounts = { analyses: workspace.analysisCount, flows: workspace.flowCount };
  const counts = useRef(listCounts);
  counts.current = listCounts;
  const id = workspace.id;

  // R218, R228: opened by its button, the confirm's title takes the focus; closed by the user, the button takes it back.
  useLayoutEffect(() => {
    const before = shown.current;
    shown.current = confirm;
    if (confirm.kind === "open" && focusTitle.current) {
      focusTitle.current = false;
      title.current?.focus();
    } else if (confirm.kind === "closed" && confirm.returnFocus && before.kind !== "closed") trigger.current?.focus();
  }, [confirm]);

  // R324: a refusal is read when it comes, and not again when a run that starts or ends draws the confirm in its other shape.
  const blocked = activeRun?.workspaceId === id;
  useLayoutEffect(() => dispatch({ type: "block_changed" }), [blocked]);

  const toggle = () => {
    if (confirm.kind === "deleted") return;
    if (confirm.kind === "closed") {
      focusTitle.current = true;
      dispatch({ type: "open" });
      // R218: the counts and the run in progress as they are now.
      on.request(scopeOf({ workspaces: true, server: true }));
    } else dispatch({ type: "close" });
  };

  const send = () => {
    if (sending.current || confirm.kind !== "open" || blocked) return;
    const counted = shownCounts(listCounts, confirm);
    if (needsName(counted) && !nameMatches(confirm.typed, workspace.name)) {
      dispatch({ type: "mismatch" });
      nameInput.current?.focus();
      return;
    }
    sending.current = true;
    dispatch({ type: "send" });
    void requestJson<DeleteWorkspaceResponse>(`/api/workspaces/${id}`, { method: "DELETE", body: deleteRequestOf(counted) }).then((res) => {
      sending.current = false;
      const answer = deleteAnswerOf(res);
      if (mounted.current) dispatch({ type: "answer", answer, seen: counts.current });
      // The screen acts even when this card is gone already (the list read without it came first).
      if (answer.kind === "deleted") on.deleted({ id, name: workspace.name });
      else if (answer.kind === "no_session") on.noSession();
      // R218: a run in progress: the confirm says it could not delete, and the status read again names the run, so that
      // the confirm is drawn blocked by it.
      else on.request(scopeOf({ workspaces: true, server: answer.kind === "running" }));
    });
  };

  return { confirm, dispatch: (a: DeleteAction) => dispatch(a), toggle, send, refs: { trigger, title, nameInput } };
}
