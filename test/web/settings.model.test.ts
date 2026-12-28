// R214-R221, R228: the settings as data and decisions, without a DOM (R232). The screen drawn: settings.test.tsx.
import { describe, it, expect } from "vitest";
import type { SettingsResponse } from "../../src/shared/api";
import type { HttpResult } from "../../src/web/api";
import { anchorsAround, fallbackOf, keptAfterBlur, type FocusNode } from "../../src/web/focusKeeper";
import { copyNameOf } from "../../src/web/sessions/model";
import {
  copiesText,
  copyChangedText,
  copyChoicesOf,
  copyErrorText,
  copyValueOf,
  pendingAfterReposRead,
  foundText,
  registeredText,
  registerErrorText,
  remoteKeyText,
  rescanAnswerOf,
  rootInputError,
  scanMemo,
  SCAN_TIMEOUT_TEXT,
  workspaceMetaOf,
} from "../../src/web/settings/model";
import {
  COUNTS_CHANGED_TEXT,
  DELETE_BLOCKED_TEXT,
  DELETE_CLOSED,
  DELETE_RUNNING_TEXT,
  deleteAnswerOf,
  deleteBodyText,
  deleteConfirmReducer,
  deleteEscape,
  deleteRequestOf,
  deleteTitleText,
  nameMatches,
  needsName,
  shownCounts,
  type DeleteState,
} from "../../src/web/settings/deleteConfirmState";
import {
  CUSTOM_MODEL,
  MODEL_CHOICES,
  MODEL_INVALID_TEXT,
  modelInputError,
  modelSavedText,
  modelSaveErrorText,
  modelLocalAfterCustom,
  modelLocalAfterRead,
  modelLocalAfterRefusal,
  modelLocalAfterSave,
  modelLocalAfterTyping,
  modelViewOf,
  presetOf,
  probeAnswerOf,
  probeViewOf,
  refusalMovesFocus,
  selectValueOf,
  serverRowsOf,
  shownProbe,
} from "../../src/web/settings/analyzer";
import { INITIAL_SETTINGS, retryPart, type Part, type Repo } from "../../src/web/settings/data";
import type { ModelSettingLocal } from "../../src/web/settings/ModelSetting";
import { registerFocusStep, SETTINGS_AROUND } from "../../src/web/settings/focus";
import { fakeTree } from "./focusTree";
import { NOTES, SHOP } from "./sessionFixtures";
import { API, DOCS, PASSED, scan, STATUS, WEB } from "./settingsFixtures";
import { FAILED_AT } from "./readFailure";

const refused = (status: number | null, body: Record<string, unknown> | null = null): HttpResult<never> => ({ ok: false, status, body });
const noDot = (texts: unknown) => expect(JSON.stringify(texts)).not.toContain("·");

describe("R214: registering a workspace", () => {
  it("R214: sending checks the path first: empty, then not absolute", () => {
    expect(rootInputError("")).toBe("경로를 적으세요.");
    expect(rootInputError("   ")).toBe("경로를 적으세요.");
    expect(rootInputError("home/dev/projects")).toBe("/로 시작하는 절대 경로를 적으세요.");
    expect(rootInputError("~/projects")).toBe("/로 시작하는 절대 경로를 적으세요.");
    expect(rootInputError(" /home/dev/projects ")).toBeNull();
  });

  it("R214: the seven answers of the server have their own words; an overlap names the workspace it overlaps", () => {
    const list = [SHOP, NOTES];
    const table: [HttpResult<never>, string][] = [
      [refused(400, { error: "invalid_path" }), "쓸 수 없는 경로입니다. /로 시작하는 절대 경로를 적으세요."],
      [refused(404, { error: "path_not_found" }), "그 경로에 폴더가 없습니다."],
      [refused(400, { error: "not_a_directory" }), "파일 경로입니다. 폴더 경로를 적으세요."],
      [refused(400, { error: "data_folder" }), "이 프로그램의 데이터 폴더(~/.code-flow-viewer)와 겹치는 폴더는 등록할 수 없습니다. 분석기가 접근 키와 저장된 세션을 읽게 되기 때문입니다. 겹치지 않는 폴더를 적으세요."],
      [refused(409, { error: "workspace_overlap", conflictId: 1 }), "이미 등록한 「shop」 작업 폴더와 겹칩니다. 겹치지 않는 폴더를 적으세요."],
      [refused(503, { error: "server_stopping" }), "서버가 멈추는 중이라 등록하지 못했습니다."],
      [refused(500, { error: "workspaces_file_write_failed" }), "작업 폴더를 등록하지 못했습니다. 잠시 뒤 다시 시도하세요."],
      [refused(null), "작업 폴더를 등록하지 못했습니다. 잠시 뒤 다시 시도하세요."],
      [refused(400, { error: "invalid_body" }), "작업 폴더를 등록하지 못했습니다. 잠시 뒤 다시 시도하세요."],
    ];
    for (const [res, text] of table) expect([res, registerErrorText(res, list)]).toEqual([res, text]);
  });

  it("R214: an overlap with a workspace the screen does not know (yet) still says what to do", () => {
    expect(registerErrorText(refused(409, { error: "workspace_overlap", conflictId: 9 }), [SHOP])).toBe("이미 등록한 작업 폴더와 겹칩니다. 겹치지 않는 폴더를 적으세요.");
  });

  it("R214: a registration says its name and how many repos its first scan found", () => {
    expect(registeredText("shop", 3)).toBe("「shop」 작업 폴더를 등록했습니다. 레포 3개를 찾았습니다.");
    expect(registeredText("notes-app", 0)).toBe("「notes-app」 작업 폴더를 등록했습니다. 레포 0개를 찾았습니다.");
  });
});

describe("R217: what a scan says", () => {
  it("R217: the repos found, then the folders left out, each by its folder name and reason, and a cut scan", () => {
    expect(foundText(2)).toBe("레포 2개를 찾았습니다.");
    expect(scanMemo(scan(), SHOP)).toEqual([]);
    expect(scanMemo(scan({ skipped: [{ path: "/home/dev/projects/shop/legacy", reason: "no_commits" }] }), SHOP)).toEqual(["레포로 넣지 않은 폴더 1개: shop/legacy(커밋이 없음)"]);
    const both = scanMemo(
      scan({
        skipped: [
          { path: "/home/dev/projects/shop/legacy", reason: "no_commits" },
          { path: "/home/dev/projects/shop/vendor/lib", reason: "not_toplevel" },
          { path: "/home/dev/projects/shop/broken", reason: "git_failed" },
        ],
        truncated: true,
      }),
      SHOP,
    );
    expect(both).toEqual([
      "레포로 넣지 않은 폴더 3개: shop/legacy(커밋이 없음), shop/vendor/lib(레포의 맨 위 폴더가 아님), shop/broken(git이 읽지 못함)",
      "폴더가 너무 많거나 오래 걸려 일부만 찾았습니다. 더 좁은 폴더를 등록하세요.",
    ]);
    noDot(both);
  });

  it("R420: folders that could not be read are told apart when their copies are in the list all the same", () => {
    const kept = [
      { path: "/home/dev/projects/shop/api", reason: "git_failed" as const },
      { path: "/home/dev/projects/shop/closed", reason: "unreadable" as const },
    ];
    const memo = "목록에 있지만 이번에 읽지 못한 폴더 2개: shop/api(git이 읽지 못함), shop/closed(폴더를 읽지 못함)";
    expect(scanMemo(scan({ kept }), SHOP)).toEqual([memo]);
    expect(scanMemo(scan({ skipped: [{ path: "/home/dev/projects/shop/legacy", reason: "no_commits" }], kept }), SHOP)).toEqual(["레포로 넣지 않은 폴더 1개: shop/legacy(커밋이 없음)", memo]);
    noDot([memo]);
  });

  it("R217, R226: a scan out of time keeps the repos and says so; other refusals say the scan did not finish", () => {
    expect(SCAN_TIMEOUT_TEXT).toBe("레포를 다 찾기 전에 시간 제한(60초)을 넘었습니다. 앞에 찾은 레포를 그대로 둡니다. 레포가 많으면 더 좁은 폴더를 따로 등록하세요.");
    expect(rescanAnswerOf(refused(503, { error: "scan_timeout" }))).toEqual({ kind: "failed", text: SCAN_TIMEOUT_TEXT, gone: false });
    expect(rescanAnswerOf(refused(503, { error: "server_stopping" }))).toEqual({ kind: "failed", text: "서버가 멈추는 중이라 레포를 다시 찾지 못했습니다.", gone: false });
    expect(rescanAnswerOf(refused(500, { error: "internal_error" }))).toEqual({ kind: "failed", text: "레포를 다시 찾지 못했습니다. 잠시 뒤 다시 시도하세요.", gone: false });
    // Deleted meanwhile: the list is read again, and the card goes.
    expect(rescanAnswerOf(refused(404, { error: "workspace_not_found" }))).toEqual({ kind: "failed", text: "레포를 다시 찾지 못했습니다. 잠시 뒤 다시 시도하세요.", gone: true });
    expect(rescanAnswerOf(refused(401))).toEqual({ kind: "no_session" });
    expect(rescanAnswerOf({ ok: true, status: 200, value: { scan: scan() } })).toEqual({ kind: "found", scan: scan() });
  });
});

describe("R215: a workspace card", () => {
  it("R215: the meta row: repos, when they were found (or not yet), analyses; no 「·」", () => {
    expect(workspaceMetaOf(SHOP, "Asia/Seoul")).toEqual(["레포 2개", "12월 18일 09:02에 찾음", "분석 3개"]);
    expect(workspaceMetaOf(NOTES, "Asia/Seoul")).toEqual(["레포 1개", "아직 찾지 않음", "분석 0개"]);
    noDot(workspaceMetaOf(SHOP));
  });

  it("R215: a repo's remote key, or none when its key is its root commit", () => {
    expect(remoteKeyText(WEB.key)).toBe("github.com/example/shop-web");
    expect(remoteKeyText(DOCS.key)).toBeNull();
  });

  it("R215: the copies, with the worktrees among them when there are any", () => {
    expect(copiesText(WEB.copies)).toBe("사본 2개(worktree 1개)");
    expect(copiesText(DOCS.copies)).toBe("사본 1개");
    expect(copiesText([...WEB.copies, { path: "/home/dev/wt/x", kind: "worktree", branch: null }])).toBe("사본 3개(worktree 2개)");
  });

  it("R215: a copy's name: by the workspace inside it, by its folder alone outside, never with the outside mark", () => {
    expect(copyNameOf("/home/dev/projects/shop/web", SHOP)).toBe("shop/web");
    expect(copyNameOf("/home/dev/projects/shop", SHOP)).toBe("shop");
    expect(copyNameOf("/home/dev/worktrees/shop-api-coupon/", SHOP)).toBe("shop-api-coupon");
  });

  it("R215: the choices: automatic (naming the copy it chose when it chose), then each copy with its branch in one pair of parentheses", () => {
    expect(copyChoicesOf(WEB, SHOP)).toEqual([
      { value: "", label: "자동으로 고름: shop/web" },
      { value: "/home/dev/projects/shop/web", label: "shop/web(main)" },
      { value: "/home/dev/projects/shop-web-fix", label: "shop-web-fix(fix/cart-total)" },
    ]);
    expect(copyChoicesOf(API, SHOP)).toEqual([
      { value: "", label: "자동으로 고름" },
      { value: "/home/dev/projects/shop/api", label: "shop/api(main)" },
      { value: "/home/dev/worktrees/shop-api-coupon", label: "shop-api-coupon(feat/coupon)" },
    ]);
    expect(copyChoicesOf(DOCS, SHOP)[1]).toEqual({ value: "/home/dev/projects/shop/docs", label: "shop/docs(브랜치 없음)" });
    noDot(copyChoicesOf(WEB, SHOP));
  });

  it("R215, R216: the chosen value is automatic or the owner's copy", () => {
    expect(copyValueOf(WEB)).toBe("");
    expect(copyValueOf(API)).toBe("/home/dev/worktrees/shop-api-coupon");
  });

  it("R216: after a change the card says which copy it is now, or that it is chosen automatically", () => {
    expect(copyChangedText(API, "/home/dev/worktrees/shop-api-coupon", SHOP)).toBe("api의 기본 사본을 바꿨습니다: shop-api-coupon");
    expect(copyChangedText(WEB, "/home/dev/projects/shop/web", SHOP)).toBe("web의 기본 사본을 바꿨습니다: shop/web");
    expect(copyChangedText(WEB, "", SHOP)).toBe("web의 기본 사본을 자동으로 고르게 했습니다.");
  });

  it("R185, R216: a saved change is shown until the repos are read again, not after a read that failed nor at a retry", () => {
    const pending = new Map([
      [WEB.key, { value: "/home/dev/projects/shop-web-fix", done: true }],
      [API.key, { value: "", done: false }],
    ]);
    const shown: Part<Repo[]> = { value: [WEB, API], failedAt: null };
    const failed: Part<Repo[]> = { value: shown.value, failedAt: FAILED_AT };
    // The retry button clears the failure at once, before its read comes.
    const retried = retryPart({ ...INITIAL_SETTINGS, repos: new Map([[3, failed]]) }, { part: "repos", id: 3 }).repos.get(3);
    expect(retried?.failedAt).toBeNull();
    expect(pendingAfterReposRead(pending, shown, failed)).toBe(pending);
    expect(pendingAfterReposRead(pending, failed, retried)).toBe(pending);
    expect(pendingAfterReposRead(pending, shown, undefined)).toBe(pending);
    const read: Part<Repo[]> = { value: [WEB, API], failedAt: null };
    expect([...pendingAfterReposRead(pending, retried, read)]).toEqual([[API.key, { value: "", done: false }]]);
    const sending = new Map([[API.key, { value: "", done: false }]]);
    expect(pendingAfterReposRead(sending, shown, read)).toBe(sending);
  });

  it("R216: a refused change says why", () => {
    expect(copyErrorText(refused(409, { error: "analysis_running" }))).toBe("이 작업 폴더의 세션을 분석하거나 코드 설명을 쓰는 중이라 바꿀 수 없습니다.");
    expect(copyErrorText(refused(409, { error: "scan_running" }))).toBe("레포를 찾는 중이라 바꾸지 못했습니다.");
    expect(copyErrorText(refused(503, { error: "server_stopping" }))).toBe("기본 사본을 바꾸지 못했습니다.");
    expect(copyErrorText(refused(null))).toBe("기본 사본을 바꾸지 못했습니다.");
  });
});

describe("R218: deleting a workspace", () => {
  const OPEN: DeleteState = deleteConfirmReducer(DELETE_CLOSED, { type: "open" });

  it("R218: the title, and a body by whether analyses go with it", () => {
    expect(deleteTitleText("notes-app")).toBe("「notes-app」 작업 폴더를 지울까요?");
    expect(deleteBodyText({ analyses: 4, flows: 9 })).toBe("이 작업 폴더의 분석 4개와 흐름 9개를 함께 지웁니다. 지운 뒤에는 되돌릴 수 없습니다. 레포와 세션 기록 파일은 그대로 남습니다.");
    expect(deleteBodyText({ analyses: 0, flows: 0 })).toBe("작업 폴더 등록만 지웁니다. 레포와 세션 기록 파일은 그대로 남고, 다시 등록할 수 있습니다.");
    expect(needsName({ analyses: 1, flows: 0 })).toBe(true);
    expect(needsName({ analyses: 0, flows: 0 })).toBe(false);
  });

  it("R218: the name typed must be the workspace's, compared as one normalized form", () => {
    expect(nameMatches("notes-app", "notes-app")).toBe(true);
    expect(nameMatches(" notes-app ", "notes-app")).toBe(true);
    expect(nameMatches("notes", "notes-app")).toBe(false);
    expect(nameMatches("Notes-app", "notes-app")).toBe(false);
    // A Korean folder name may come from the file system decomposed (NFD).
    expect(nameMatches("메모", "메모".normalize("NFD"))).toBe(true);
  });

  it("R210, R218: the request names the analysis count the confirm shows", () => {
    expect(deleteRequestOf({ analyses: 4, flows: 9 })).toEqual({ expectedAnalyses: 4 });
  });

  it("R218: every answer of the server has its meaning", () => {
    expect(deleteAnswerOf({ ok: true, status: 200, value: { deleted: { analyses: 4, flows: 9 } } })).toEqual({ kind: "deleted" });
    expect(deleteAnswerOf(refused(409, { error: "analyses_changed", analyses: 5, flows: 11 }))).toEqual({ kind: "changed", analyses: 5, flows: 11 });
    // A run in progress: the confirm keeps its own sentence (deleteConfirmReducer) and the status is read again (R218).
    expect(deleteAnswerOf(refused(409, { error: "analysis_running", activeRunId: "r" }))).toEqual({ kind: "running" });
    expect(deleteAnswerOf(refused(409, { error: "scan_running" }))).toEqual({ kind: "failed", text: "레포를 찾는 중이라 지우지 못했습니다." });
    expect(deleteAnswerOf(refused(503, { error: "server_stopping" }))).toEqual({ kind: "failed", text: "서버가 멈추는 중이라 지우지 못했습니다." });
    expect(deleteAnswerOf(refused(404, { error: "workspace_not_found" }))).toEqual({ kind: "failed", text: "작업 폴더를 지우지 못했습니다. 잠시 뒤 다시 시도하세요." });
    expect(deleteAnswerOf(refused(500, { error: "workspaces_file_write_failed" }))).toEqual({ kind: "failed", text: "작업 폴더를 지우지 못했습니다. 잠시 뒤 다시 시도하세요." });
    expect(deleteAnswerOf(refused(401))).toEqual({ kind: "no_session" });
    // A 409 without its counts cannot be drawn anew; it is a failure to press again.
    expect(deleteAnswerOf(refused(409, { error: "analyses_changed" })).kind).toBe("failed");
    expect(DELETE_BLOCKED_TEXT).toBe("이 작업 폴더의 세션을 분석하거나 코드 설명을 쓰고 있어 지금은 지울 수 없습니다.");
  });

  it("R218, R228: opening, typing, a wrong name, sending and closing; a close while sending is ignored", () => {
    expect(OPEN).toEqual({ kind: "open", typed: "", nameError: false, changed: null, failure: null });
    const typed = deleteConfirmReducer(OPEN, { type: "type", text: "notes" });
    expect(typed).toMatchObject({ typed: "notes" });
    expect(deleteConfirmReducer(typed, { type: "mismatch" })).toMatchObject({ kind: "open", nameError: true });
    const sending = deleteConfirmReducer(typed, { type: "send" });
    expect(sending).toMatchObject({ kind: "sending", typed: "notes" });
    expect(deleteConfirmReducer(sending, { type: "close" })).toBe(sending);
    expect(deleteConfirmReducer(sending, { type: "type", text: "x" })).toBe(sending);
    expect(deleteConfirmReducer(sending, { type: "send" })).toBe(sending);
    expect(deleteConfirmReducer(OPEN, { type: "close" })).toEqual({ kind: "closed", returnFocus: true });
  });

  it("R218: a changed count draws the confirm with the new counts, which stay until the list brings others", () => {
    const seen = { analyses: 4, flows: 9 };
    const sending = deleteConfirmReducer(OPEN, { type: "send" });
    const changed = deleteConfirmReducer(sending, { type: "answer", answer: { kind: "changed", analyses: 5, flows: 11 }, seen });
    expect(changed).toMatchObject({ kind: "open", changed: { analyses: 5, flows: 11, seen }, failure: null });
    expect(COUNTS_CHANGED_TEXT).toBe("그사이 분석 수가 바뀌었습니다. 개수를 확인하고 다시 누르세요.");
    // The list still has the counts the confirm had: the answer's are newer.
    expect(shownCounts(seen, changed)).toEqual({ analyses: 5, flows: 11 });
    // The list was read again since.
    expect(shownCounts({ analyses: 6, flows: 12 }, changed)).toEqual({ analyses: 6, flows: 12 });
    expect(shownCounts(seen, OPEN)).toEqual(seen);
    // 0 -> n: the name is asked for now.
    const fromNone = deleteConfirmReducer(sending, { type: "answer", answer: { kind: "changed", analyses: 1, flows: 2 }, seen: { analyses: 0, flows: 0 } });
    expect(needsName(shownCounts({ analyses: 0, flows: 0 }, fromNone))).toBe(true);
  });

  it("R218: a failure stays open with its words; a deletion is done", () => {
    const sending = deleteConfirmReducer(OPEN, { type: "send" });
    const seen = { analyses: 0, flows: 0 };
    expect(deleteConfirmReducer(sending, { type: "answer", answer: { kind: "failed", text: "x" }, seen })).toMatchObject({ kind: "open", failure: "x" });
    expect(deleteConfirmReducer(sending, { type: "answer", answer: { kind: "deleted" }, seen })).toEqual({ kind: "deleted" });
    expect(deleteConfirmReducer({ kind: "deleted" }, { type: "close" })).toEqual({ kind: "deleted" });
  });

  it("R218: a run in progress is said as a failure of this press, whatever the status read brings, until the next send", () => {
    const seen = { analyses: 4, flows: 9 };
    const failed = deleteConfirmReducer(deleteConfirmReducer(OPEN, { type: "send" }), { type: "answer", answer: { kind: "failed", text: "x" }, seen });
    // The reducer does not wait for the status: the sentence is there when the status read fails, and when it succeeds
    // with activeRun null (the run is still starting, which the server refuses already). Once the status names the run,
    // the blocked shape is drawn instead of it (settings.test.tsx).
    const running = deleteConfirmReducer(deleteConfirmReducer(failed, { type: "send" }), { type: "answer", answer: { kind: "running" }, seen });
    expect(running).toEqual({ kind: "open", typed: "", nameError: false, changed: null, failure: "이 작업 폴더의 세션을 분석하거나 코드 설명을 쓰고 있어 지우지 못했습니다." });
    expect(DELETE_RUNNING_TEXT).toBe("이 작업 폴더의 세션을 분석하거나 코드 설명을 쓰고 있어 지우지 못했습니다.");
    // It says what happened to this press: once the run ends, the body comes back without 「지금은 지울 수 없습니다」.
    expect(DELETE_RUNNING_TEXT).not.toContain("지금은");
    // The next send clears it.
    const again = deleteConfirmReducer(running, { type: "send" });
    expect(again).toEqual({ kind: "sending", typed: "", changed: null });
    expect(deleteConfirmReducer(again, { type: "answer", answer: { kind: "changed", analyses: 5, flows: 11 }, seen })).toMatchObject({ failure: null });
  });

  it("R324: a refusal goes when a run that starts or ends changes the shape of the confirm, so that it is not read again", () => {
    const refused = deleteConfirmReducer(deleteConfirmReducer(OPEN, { type: "send" }), { type: "answer", answer: { kind: "running" }, seen: { analyses: 0, flows: 0 } });
    const blocked = deleteConfirmReducer(refused, { type: "block_changed" });
    expect(blocked).toEqual({ ...refused, failure: null });
    // Drawn again on the same state it changes nothing, and it leaves the other states alone.
    expect(deleteConfirmReducer(blocked, { type: "block_changed" })).toBe(blocked);
    const sending = deleteConfirmReducer(OPEN, { type: "send" });
    for (const state of [DELETE_CLOSED, sending]) expect(deleteConfirmReducer(state, { type: "block_changed" })).toBe(state);
  });

  it("R228: Escape closes the confirm, but not a key of a composition", () => {
    expect(deleteEscape({ key: "Escape" })).toEqual({ type: "close" });
    expect(deleteEscape({ key: "Escape", isComposing: true })).toBeNull();
    expect(deleteEscape({ key: "Escape", keyCode: 229 })).toBeNull();
    expect(deleteEscape({ key: "Enter" })).toBeNull();
  });
});

describe("R219: the analysis model", () => {
  it("R219: the choices, in order", () => {
    expect(MODEL_CHOICES).toEqual([
      { value: "", label: "계정 기본 모델" },
      { value: "opus", label: "opus" },
      { value: "sonnet", label: "sonnet" },
      { value: "haiku", label: "haiku" },
      { value: "fable", label: "fable" },
      { value: CUSTOM_MODEL, label: "직접 입력" },
    ]);
  });

  it("R219: a preset or the account's default is saved as soon as it is chosen; 「직접 입력」 waits for its name", () => {
    expect(presetOf("sonnet")).toEqual({ model: "sonnet" });
    expect(presetOf("")).toEqual({ model: null });
    expect(presetOf(CUSTOM_MODEL)).toBeNull();
  });

  it("R219: a stored value that is no preset is shown in 「직접 입력」", () => {
    expect(selectValueOf(null)).toBe("");
    expect(selectValueOf("haiku")).toBe("haiku");
    expect(selectValueOf("claude-opus-4-1")).toBe(CUSTOM_MODEL);
    expect(modelViewOf("claude-opus-4-1", { draft: null, pending: null })).toEqual({ select: CUSTOM_MODEL, custom: "claude-opus-4-1" });
    expect(modelViewOf("opus", { draft: null, pending: null })).toEqual({ select: "opus", custom: null });
    expect(modelViewOf(null, { draft: null, pending: null })).toEqual({ select: "", custom: null });
  });

  it("R219: what is being typed and what is being saved come before the stored value", () => {
    expect(modelViewOf("opus", { draft: "claude-x", pending: null })).toEqual({ select: CUSTOM_MODEL, custom: "claude-x" });
    // A new stored value (another tab) leaves what the user types alone.
    expect(modelViewOf("sonnet", { draft: "", pending: null })).toEqual({ select: CUSTOM_MODEL, custom: "" });
    expect(modelViewOf("opus", { draft: null, pending: { model: "sonnet" } })).toEqual({ select: "sonnet", custom: null });
    expect(modelViewOf("opus", { draft: null, pending: { model: "claude-x" } })).toEqual({ select: CUSTOM_MODEL, custom: "claude-x" });
  });

  it("R219, R228: a preset's name typed into 「직접 입력」 keeps its input (and the focus at its button) while it is saved", () => {
    expect(modelViewOf("sonnet", { draft: "opus", pending: { model: "opus", typed: true } })).toEqual({ select: CUSTOM_MODEL, custom: "opus" });
    // Saved and read again: the stored preset is shown as itself.
    expect(modelViewOf("opus", { draft: null, pending: null })).toEqual({ select: "opus", custom: null });
    // Chosen from the select, a preset is shown at once.
    expect(modelViewOf("sonnet", { draft: null, pending: { model: "opus" } })).toEqual({ select: "opus", custom: null });
  });

  it("R185, R219: what was saved is shown until the setting is read again, not after a read that failed nor at a retry", () => {
    const saved = { draft: null, pending: { model: "opus" }, sending: false };
    const shown: Part<SettingsResponse> = { value: { model: "sonnet" }, failedAt: null };
    const failed: Part<SettingsResponse> = { value: shown.value, failedAt: FAILED_AT };
    // The retry button clears the failure at once, before its read comes.
    const retried = retryPart({ ...INITIAL_SETTINGS, model: failed }, { part: "model" }).model;
    expect(retried.failedAt).toBeNull();
    expect(modelLocalAfterRead(saved, shown, failed)).toBe(saved);
    expect(modelLocalAfterRead(saved, failed, retried)).toBe(saved);
    const read: Part<SettingsResponse> = { value: { model: "opus" }, failedAt: null };
    expect(modelLocalAfterRead(saved, retried, read)).toEqual({ draft: null, pending: null, sending: false });
    const sending = { ...saved, sending: true };
    expect(modelLocalAfterRead(sending, retried, read)).toBe(sending);
  });

  it("R393: 「직접 입력」 opens its input also while a preset is saved or waits to be read back, and what is typed there stays", () => {
    const local: ModelSettingLocal = { draft: null, pending: { model: "opus" }, sending: false, error: { at: "select", text: "e" }, saved: null };
    const view = (l: Parameters<typeof modelViewOf>[1]) => modelViewOf("sonnet", l);
    for (const sending of [true, false]) {
      const chosen = modelLocalAfterCustom({ ...local, sending }, "sonnet");
      expect(view(chosen)).toEqual({ select: CUSTOM_MODEL, custom: "" });
      expect([chosen.sending, chosen.error]).toEqual([sending, null]);
    }
    // The name that it replaces is not left there as if it were stored: the input stays open for another.
    const untouched = modelLocalAfterSave(modelLocalAfterCustom({ ...local, sending: true }, "claude-y"), "opus", false);
    expect([modelViewOf("claude-y", untouched), untouched.saved]).toEqual([{ select: CUSTOM_MODEL, custom: "" }, modelSavedText("opus")]);
    // The answer of the preset's save leaves what was typed, and says what was saved.
    const typing = { ...modelLocalAfterCustom({ ...local, sending: true }, "sonnet"), draft: "claude-x" };
    const done = modelLocalAfterSave(typing, "opus", false);
    expect(view(done)).toEqual({ select: CUSTOM_MODEL, custom: "claude-x" });
    expect([done.sending, done.saved]).toEqual([false, modelSavedText("opus")]);
    // Without one, and after the save of a typed name, what was saved is shown until it is read back.
    expect(view(modelLocalAfterSave({ ...local, sending: true }, "opus", false))).toEqual({ select: "opus", custom: null });
    expect(view(modelLocalAfterSave({ ...local, draft: "claude-x", sending: true }, "claude-x", true))).toEqual({ select: CUSTOM_MODEL, custom: "claude-x" });
    // A stored name, and one that is being saved, fill the input.
    expect(modelLocalAfterCustom({ ...local, pending: null }, "claude-y").draft).toBe("claude-y");
    // So does the name a preset is about to replace; once it is replaced, no name is stored.
    expect(modelLocalAfterCustom({ ...local, sending: true }, "claude-y").draft).toBe("claude-y");
    expect(modelLocalAfterCustom(local, "claude-y").draft).toBe("");
    const typed = { ...local, pending: { model: "claude-x", typed: true } };
    expect(modelLocalAfterCustom(typed, "sonnet")).toMatchObject({ draft: "claude-x", pending: typed.pending });
  });

  it("R393: a stored name that the user did not change follows the stored model once the save of a preset is refused; one that was changed stays", () => {
    const sending: ModelSettingLocal = { draft: null, pending: { model: "opus" }, sending: true, error: null, saved: null };
    const opened = modelLocalAfterCustom(sending, "claude-y");
    const refused = modelLocalAfterRefusal(opened, "opus", false, "t");
    // It still is the stored one, until another tab stores another.
    expect(modelViewOf("claude-y", refused)).toEqual({ select: CUSTOM_MODEL, custom: "claude-y" });
    expect(modelViewOf("sonnet", refused)).toEqual({ select: "sonnet", custom: null });
    expect(modelViewOf("claude-z", refused)).toEqual({ select: CUSTOM_MODEL, custom: "claude-z" });
    const changed = modelLocalAfterTyping(opened, "claude-y-2");
    for (const after of [modelLocalAfterRefusal(changed, "opus", false, "t"), modelLocalAfterSave(changed, "opus", false)]) expect(modelViewOf("sonnet", after)).toEqual({ select: CUSTOM_MODEL, custom: "claude-y-2" });
  });

  it("R393: a name changed after it was sent stays in its input when the save is done", () => {
    const sent: ModelSettingLocal = { draft: "claude-a-2", pending: { model: "claude-a", typed: true }, sending: true, error: null, saved: null };
    const done = modelLocalAfterSave(sent, "claude-a", true);
    expect(modelViewOf("sonnet", done)).toEqual({ select: CUSTOM_MODEL, custom: "claude-a-2" });
    expect([done.sending, done.saved]).toEqual([false, modelSavedText("claude-a")]);
    // Spaces around the name are not part of it.
    expect(modelLocalAfterSave({ ...sent, draft: " claude-a " }, "claude-a", true).draft).toBeNull();
  });

  it("R219, R393: a refusal is said where what was refused is: a preset's under the select, also with 「직접 입력」 open by now", () => {
    const sending: ModelSettingLocal = { draft: null, pending: { model: "opus" }, sending: true, error: null, saved: null };
    const refused = modelLocalAfterRefusal(modelLocalAfterCustom(sending, "sonnet"), "opus", false, "t");
    expect(refused).toEqual({ draft: "", pending: null, sending: false, error: { at: "select", text: "t" }, saved: null });
    expect(modelLocalAfterRefusal(sending, "opus", false, "t")).toMatchObject({ draft: null, error: { at: "select", text: "t" } });
    const typed: ModelSettingLocal = { ...sending, pending: { model: "claude-a", typed: true } };
    expect(modelLocalAfterRefusal(typed, "claude-a", true, "t")).toMatchObject({ draft: "claude-a", error: { at: "input", text: "t" } });
    expect(modelLocalAfterRefusal({ ...typed, draft: "claude-a-2" }, "claude-a", true, "t").draft).toBe("claude-a-2");
    // With the focus in the input already, moving it there says nothing.
    expect(modelLocalAfterRefusal(typed, "claude-a", true, "t", true).error).toEqual({ at: "input", text: "t", alert: true });
    expect(modelLocalAfterRefusal(typed, "claude-a", true, "t").error).not.toHaveProperty("alert");
    expect(modelLocalAfterRefusal(sending, "opus", false, "t", true).error).toEqual({ at: "select", text: "t" });
  });

  it("R219, R393: a refused name takes the focus to its input, but not from where the user went meanwhile", () => {
    const where = ["controls", "fell", "input", "elsewhere"] as const;
    expect(where.map((focus) => refusalMovesFocus(true, focus))).toEqual([true, true, false, false]);
    expect(where.map((focus) => refusalMovesFocus(false, focus))).toEqual([false, false, false, false]);
  });

  it("R219: what a save says, and what a typed name must be", () => {
    expect(modelSavedText("sonnet")).toBe("분석 모델을 바꿨습니다: sonnet. 다음 분석부터 씁니다.");
    expect(modelSavedText(null)).toBe("분석 모델을 계정 기본 모델로 바꿨습니다.");
    expect(MODEL_INVALID_TEXT).toBe("영문, 숫자와 . _ : / -만 쓸 수 있습니다.");
    expect(modelInputError("claude-opus-4-1")).toBeNull();
    expect(modelInputError(" opus ")).toBeNull();
    expect(modelInputError("opus[1m]")).toBe(MODEL_INVALID_TEXT);
    expect(modelInputError("")).toBe(MODEL_INVALID_TEXT);
    expect(modelSaveErrorText(refused(400, { error: "invalid_body" }))).toBe(MODEL_INVALID_TEXT);
    expect(modelSaveErrorText(refused(500))).toBe("분석 모델을 바꾸지 못했습니다. 잠시 뒤 다시 시도하세요.");
  });
});

describe("R220: the analyzer probe", () => {
  const LATER = { ...PASSED, finishedAt: "2026-12-18T00:20:00.000Z" };

  it("R220: the result shown is the later of the one received and the status's last", () => {
    expect(shownProbe(null, null)).toBeNull();
    expect(shownProbe(PASSED, null)).toBe(PASSED);
    expect(shownProbe(null, PASSED)).toBe(PASSED);
    expect(shownProbe(PASSED, LATER)).toBe(LATER);
    expect(shownProbe(LATER, PASSED)).toBe(LATER);
    // Compared as times, not as text: the same instant written with another precision.
    expect(shownProbe({ ...PASSED, finishedAt: "2026-12-18T00:20:00Z" }, LATER)).toEqual({ ...PASSED, finishedAt: "2026-12-18T00:20:00Z" });
  });

  it("R220: while it probes the button keeps its place with other words; no result is shown meanwhile", () => {
    const idle = probeViewOf({ requesting: false, running: false, received: null, last: PASSED, note: null });
    expect(idle).toEqual({ busy: false, buttonText: "분석기 점검", result: PASSED, note: null });
    expect(probeViewOf({ requesting: true, running: false, received: null, last: PASSED, note: null })).toEqual({ busy: true, buttonText: "점검하는 중입니다", result: null, note: null });
    expect(probeViewOf({ requesting: false, running: true, received: null, last: PASSED, note: null }).busy).toBe(true);
  });

  it("R220: a probe request is answered by a result, a note in the region, or the lost session (after the first two the status is read again)", () => {
    expect(probeAnswerOf({ ok: true, status: 200, value: PASSED })).toEqual({ kind: "result", result: PASSED });
    expect(probeAnswerOf(refused(409, { error: "probe_running" }))).toEqual({ kind: "note", text: "이미 점검하고 있습니다." });
    expect(probeAnswerOf(refused(500))).toEqual({ kind: "note", text: "분석기 점검을 요청하지 못했습니다. 잠시 뒤 다시 누르세요." });
    expect(probeAnswerOf(refused(null))).toEqual({ kind: "note", text: "분석기 점검을 요청하지 못했습니다. 잠시 뒤 다시 누르세요." });
    expect(probeAnswerOf(refused(401))).toEqual({ kind: "no_session" });
  });

  it("R220: 「이미 점검하고 있습니다.」 stays until a result newer than it is shown", () => {
    const note = { text: "이미 점검하고 있습니다.", after: PASSED.finishedAt };
    expect(probeViewOf({ requesting: false, running: true, received: null, last: PASSED, note }).note).toBe(note.text);
    expect(probeViewOf({ requesting: false, running: false, received: null, last: PASSED, note }).note).toBe(note.text);
    expect(probeViewOf({ requesting: false, running: false, received: null, last: LATER, note }).note).toBeNull();
    expect(probeViewOf({ requesting: false, running: false, received: null, last: null, note: { text: "x", after: null } }).note).toBe("x");
  });
});

describe("R221: the server", () => {
  it("R221: the six rows, the run in progress as a link", () => {
    const rows = serverRowsOf(STATUS, "Asia/Seoul");
    expect(rows).toEqual([
      { term: "버전", value: "0.6.0" },
      { term: "시작 시각", value: "12월 18일 08:55" },
      { term: "데이터 폴더", value: "/home/dev/.code-flow-viewer", mono: true },
      { term: "데이터 형식 버전", value: "6" },
      { term: "훅이 남긴 세션 시작 기록", value: "31개" },
      { term: "지금 분석", value: "없음" },
    ]);
    const running = serverRowsOf({ ...STATUS, activeRun: { runId: "a0a00000-0000-4000-8000-000000000007", workspaceId: 1, sessionId: "s", kind: "analysis" as const } }, "Asia/Seoul");
    expect(running[5]).toEqual({ term: "지금 분석", value: "진행 보기", href: "#/analyses/a0a00000-0000-4000-8000-000000000007" });
    // 2-14 R487
    const explaining = serverRowsOf({ ...STATUS, activeRun: { runId: "a0a00000-0000-4000-8000-000000000007", workspaceId: 1, sessionId: "s", kind: "explain" as const } }, "Asia/Seoul");
    expect(explaining[5]).toEqual({ term: "지금 분석", value: "코드 설명 쓰는 중, 진행 보기", href: "#/analyses/a0a00000-0000-4000-8000-000000000007" });
    noDot(rows);
  });
});

describe("R214: the heading of a workspace just registered takes the focus once", () => {
  it("R214: when its card is drawn; dropped when a read that started after the registration came without it; else it waits", () => {
    const pending = { id: 3, after: 5 };
    expect(registerFocusStep(pending, { drawn: true, applied: 5 })).toBe("focus");
    expect(registerFocusStep(pending, { drawn: false, applied: 5 })).toBe("wait");
    expect(registerFocusStep(pending, { drawn: false, applied: 6 })).toBe("drop");
    expect(registerFocusStep(null, { drawn: true, applied: 9 })).toBe("wait");
  });
});

describe("R228: a control the user left for a blank place does not call the focus back when it goes later", () => {
  it("R228: a blur to a blank place forgets the control; one taken away, or left for another window, is kept", () => {
    const { node } = fakeTree();
    const select = node("select", [".ws#3", ".set-sec#ws"]);
    const body = node("body", []);
    const last = { el: select, anchors: [] };
    expect(keptAfterBlur(last, select, body)).toBeNull();
    // The window lost the focus (the user went to the terminal): the control is still the page's focus.
    expect(keptAfterBlur(last, select, select)).toBe(last);
    select.connected = false;
    expect(keptAfterBlur(last, select, body)).toBe(last);
    expect(keptAfterBlur(last, node("other", []), body)).toBe(last);
    expect(keptAfterBlur(null, select, body)).toBeNull();
  });
});

describe("R228: where the focus goes when its control is taken away", () => {
  // The settings drawn as nested containers: a section, a card in it, its confirm in the card.
  const { node, page } = fakeTree();
  const section = node(".set-sec#ws", []);
  const h2 = node(".set-sec#ws h2", [".set-sec#ws"]);
  const card = node(".ws#3", [".set-sec#ws"]);
  const h3 = node(".ws#3 h3", [".ws#3", ".set-sec#ws"]);
  const confirm = node(".confirm#3", [".ws#3", ".set-sec#ws"]);
  const h4 = node(".confirm#3 h4", [".confirm#3", ".ws#3", ".set-sec#ws"]);
  const h1 = node("h1", []);
  void section;
  void card;
  void confirm;

  const controls = {
    deleteButton: node("delete", [".confirm#3", ".ws#3", ".set-sec#ws"]),
    nameInput: node("name", [".confirm#3", ".ws#3", ".set-sec#ws"]),
    copySelect: node("select", [".ws#3", ".set-sec#ws"]),
    reposRetry: node("repos-retry", [".ws#3", ".set-sec#ws"]),
    listRetry: node("list-retry", [".set-sec#ws"]),
  };

  it("R228: a control is surrounded by the headings of its confirm, its card and its section, innermost first", () => {
    expect(anchorsAround(controls.deleteButton, SETTINGS_AROUND)).toEqual([h4, h3, h2]);
    expect(anchorsAround(controls.copySelect, SETTINGS_AROUND)).toEqual([h3, h2]);
    expect(anchorsAround(controls.listRetry, SETTINGS_AROUND)).toEqual([h2]);
    expect(anchorsAround(h4, SETTINGS_AROUND)).toEqual([h4, h3, h2]);
  });

  it("R228: every way a control goes gives the focus to the nearest heading still drawn, and the h1 when none is", () => {
    const table: [string, FocusNode, (typeof h1)[], FocusNode][] = [
      // The confirm turns blocked (the name input and the delete button go), or a 409 makes the name input go.
      ["confirm changes", controls.deleteButton, [], h4],
      ["confirm changes", controls.nameInput, [], h4],
      // The confirm closes by an event (its card stays).
      ["confirm goes", controls.deleteButton, [h4], h3],
      // A select goes (one copy left) and the repos' retry button goes (read again).
      ["select goes", controls.copySelect, [], h3],
      ["repos retry goes", controls.reposRetry, [], h3],
      // The card goes: deleted here, deleted in another tab, a 404.
      ["card goes", controls.deleteButton, [h4, h3], h2],
      ["card goes", controls.copySelect, [h3], h2],
      // A section's retry button goes.
      ["list retry goes", controls.listRetry, [], h2],
      // The session is lost: every section goes.
      ["sections go", controls.copySelect, [h4, h3, h2], h1],
    ];
    for (const [what, control, gone, to] of table) {
      for (const g of [h2, h3, h4]) g.connected = !gone.includes(g);
      expect([what, fallbackOf(anchorsAround(control, SETTINGS_AROUND), h1, page)]).toEqual([what, to]);
    }
    for (const g of [h2, h3, h4]) g.connected = true;
  });
});
