// R214-R217: the workspaces of the settings as words and decisions: registering one, scanning it again, its card and the
// default copy of its repos. Pure functions outside React (R232), so that they are tested without a DOM. Each sentence
// with a value in it is made whole by one function (global constraints).
import type { ScanResult, WorkspaceListItem, WorkspaceScanResponse } from "../../shared/api";
import { SKIP_REASON_TEXT } from "../../shared/labels";
import type { HttpResult } from "../api";
import { formatDateTime } from "../format";
import { copyNameOf, copyOptionLabel, startFolderLabel } from "../sessions/model";
import type { Part } from "./data";

type Repo = ScanResult["repos"][number];
type Named = { name: string; root: string };

const errorOf = (res: HttpResult<unknown>): unknown => (res.ok ? undefined : res.body?.error);

// ---- R214: the register form ----

export const ROOT_LABEL = "새 작업 폴더 경로";
export const ROOT_HINT = "레포들이 들어 있는 폴더의 절대 경로를 적으세요.";
export const REGISTER_BUTTON = "작업 폴더 등록";
/** R214, R217: the words of a button while its scan runs. */
export const SCANNING_TEXT = "레포를 찾는 중입니다";

/** R214: checked when sent: the path is there, and absolute. Spaces around it are not part of it. */
export function rootInputError(value: string): string | null {
  const path = value.trim();
  if (path === "") return "경로를 적으세요.";
  if (!path.startsWith("/")) return "/로 시작하는 절대 경로를 적으세요.";
  return null;
}

/** R214: what a refused registration says. An overlap names the workspace it overlaps, when the screen knows it. */
export function registerErrorText(res: HttpResult<unknown>, workspaces: readonly { id: number; name: string }[]): string {
  if (!res.ok && res.status === 503) return "서버가 멈추는 중이라 등록하지 못했습니다.";
  switch (errorOf(res)) {
    case "invalid_path":
      return "쓸 수 없는 경로입니다. /로 시작하는 절대 경로를 적으세요.";
    case "path_not_found":
      return "그 경로에 폴더가 없습니다.";
    case "not_a_directory":
      return "파일 경로입니다. 폴더 경로를 적으세요.";
    case "data_folder":
      return "이 프로그램의 데이터 폴더(~/.code-flow-viewer)와 겹치는 폴더는 등록할 수 없습니다. 분석기가 접근 키와 저장된 세션을 읽게 되기 때문입니다. 겹치지 않는 폴더를 적으세요.";
    case "workspace_overlap": {
      const id = res.ok ? undefined : res.body?.conflictId;
      const other = workspaces.find((w) => w.id === id);
      // Not in the list the screen has (registered meanwhile in another tab): the sentence without the name.
      return other ? `이미 등록한 「${other.name}」 작업 폴더와 겹칩니다. 겹치지 않는 폴더를 적으세요.` : "이미 등록한 작업 폴더와 겹칩니다. 겹치지 않는 폴더를 적으세요.";
    }
    default:
      return "작업 폴더를 등록하지 못했습니다. 잠시 뒤 다시 시도하세요.";
  }
}

/** R214: a registration done, and its first scan. */
export const registeredText = (name: string, repos: number): string => `「${name}」 작업 폴더를 등록했습니다. 레포 ${repos}개를 찾았습니다.`;

// ---- R217: a scan ----

export const foundText = (repos: number): string => `레포 ${repos}개를 찾았습니다.`;

export const SCAN_TIMEOUT_TEXT = "레포를 다 찾기 전에 시간 제한(60초)을 넘었습니다. 앞에 찾은 레포를 그대로 둡니다. 레포가 많으면 더 좁은 폴더를 따로 등록하세요.";

/** R217, R420: the notes of a scan: the folders it left out, those of the list it could not read (named as R190 names a folder), and a scan cut short. */
export function scanMemo(scan: ScanResult, workspace: Named): string[] {
  const notes: string[] = [];
  const told = (what: string, folders: ScanResult["skipped"]): void => {
    if (folders.length > 0) notes.push(`${what} ${folders.length}개: ${folders.map((f) => `${startFolderLabel(f.path, workspace)}(${SKIP_REASON_TEXT[f.reason]})`).join(", ")}`);
  };
  told("레포로 넣지 않은 폴더", scan.skipped);
  told("목록에 있지만 이번에 읽지 못한 폴더", scan.kept ?? []);
  if (scan.truncated) notes.push("폴더가 너무 많거나 오래 걸려 일부만 찾았습니다. 더 좁은 폴더를 등록하세요.");
  return notes;
}

export type RescanAnswer =
  | { kind: "found"; scan: ScanResult }
  /** `gone`: the workspace was deleted meanwhile (404); the list is read again and the card goes. */
  | { kind: "failed"; text: string; gone: boolean }
  | { kind: "no_session" };

/** R217, R226: the answer of POST /api/workspaces/:id/scan. */
export function rescanAnswerOf(res: HttpResult<WorkspaceScanResponse>): RescanAnswer {
  if (res.ok) return { kind: "found", scan: res.value.scan };
  if (res.status === 401) return { kind: "no_session" };
  const error = errorOf(res);
  if (error === "scan_timeout") return { kind: "failed", text: SCAN_TIMEOUT_TEXT, gone: false };
  if (error === "server_stopping") return { kind: "failed", text: "서버가 멈추는 중이라 레포를 다시 찾지 못했습니다.", gone: false };
  return { kind: "failed", text: "레포를 다시 찾지 못했습니다. 잠시 뒤 다시 시도하세요.", gone: res.status === 404 };
}

// ---- R215: the card ----

export const RESCAN_BUTTON = "레포 다시 찾기";
export const DELETE_TRIGGER = "작업 폴더 지우기";

/** R215: the meta row under the name and the path (R190's way: no glyph between the items). */
export function workspaceMetaOf(ws: WorkspaceListItem, timeZone?: string): string[] {
  return [`레포 ${ws.repoCount}개`, ws.scannedAt !== null ? `${formatDateTime(ws.scannedAt, timeZone)}에 찾음` : "아직 찾지 않음", `분석 ${ws.analysisCount}개`];
}

export const reposCaptionText = (name: string): string => `${name}의 레포`;
export const REPOS_LOADING_TEXT = "레포를 불러오는 중입니다.";
export const REPOS_EMPTY_TEXT = "이 작업 폴더에서 찾은 레포가 없습니다.";
export const reposFailedText = (name: string): string => `${name}의 레포를 불러오지 못했습니다.`;
export const reposRetryText = (name: string): string => `${name} 레포 다시 읽기`;

/** R215: the remote key of a repo; null when it has none (2-2 R51: its key is its root commit, `root:<sha>`). */
export const remoteKeyText = (key: string): string | null => (key.startsWith("root:") ? null : key);
export const NO_REMOTE_TEXT = "원격 없음";

/** R215: 「사본 {n}개(worktree {m}개)」, the worktrees left out when there are none (as the approved design draws it). */
export function copiesText(copies: Repo["copies"]): string {
  const worktrees = copies.filter((c) => c.kind === "worktree").length;
  return worktrees > 0 ? `사본 ${copies.length}개(worktree ${worktrees}개)` : `사본 ${copies.length}개`;
}

/** R212, R215: the value of 「자동으로 고름」 among the copies' paths (absolute, so never empty). */
export const AUTO_COPY = "";

/** R215: the choices of the default copy: automatic first (naming the copy it chose, when it chose), then each copy. */
export function copyChoicesOf(repo: Repo, workspace: Named): { value: string; label: string }[] {
  const auto = repo.defaultCopyBy === "auto" ? `자동으로 고름: ${copyNameOf(repo.defaultCopyPath, workspace)}` : "자동으로 고름";
  return [{ value: AUTO_COPY, label: auto }, ...repo.copies.map((c) => ({ value: c.path, label: copyOptionLabel(c, workspace) }))];
}

/** R215: the chosen value: automatic, or the copy the owner chose. */
export const copyValueOf = (repo: Repo): string => (repo.defaultCopyBy === "auto" ? AUTO_COPY : repo.defaultCopyPath);

/**
 * R185, R216: after a workspace's repos part changed: the saved changes are what was read to show. Only a read that came
 * brings a new value (data.ts: a read that failed and a retry pressed keep it), so neither ends a change shown; one still
 * on its way stays.
 */
export function pendingAfterReposRead<P extends { done: boolean }>(pending: ReadonlyMap<string, P>, before: Part<unknown> | undefined, after: Part<unknown> | undefined): ReadonlyMap<string, P> {
  if (after === undefined || after.value === before?.value || ![...pending.values()].some((p) => p.done)) return pending;
  return new Map([...pending].filter(([, p]) => !p.done));
}

/** R216: the card's status after a change. */
export function copyChangedText(repo: Repo, value: string, workspace: Named): string {
  return value === AUTO_COPY ? `${repo.displayName}의 기본 사본을 자동으로 고르게 했습니다.` : `${repo.displayName}의 기본 사본을 바꿨습니다: ${copyNameOf(value, workspace)}`;
}

/** R216: a refused change, said under the choice. */
export function copyErrorText(res: HttpResult<unknown>): string {
  const error = errorOf(res);
  if (error === "analysis_running") return "이 작업 폴더의 세션을 분석하거나 코드 설명을 쓰는 중이라 바꿀 수 없습니다.";
  if (error === "scan_running") return "레포를 찾는 중이라 바꾸지 못했습니다.";
  return "기본 사본을 바꾸지 못했습니다.";
}

// ---- frontend-components §4: the workspace section ----

export const WORKSPACES_LOADING_TEXT = "작업 폴더를 불러오는 중입니다.";
export const WORKSPACES_EMPTY_TEXT = "아직 등록한 작업 폴더가 없습니다. 레포들이 들어 있는 폴더를 위에 적어 등록하세요.";
export const WORKSPACES_FAILED_TEXT = "작업 폴더를 불러오지 못했습니다.";
export const WORKSPACES_RETRY_TEXT = "작업 폴더 다시 읽기";
