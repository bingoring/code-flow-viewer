// R214-R221, R176: the settings drawn without a DOM (renderToStaticMarkup). The words and decisions: settings.model.test.ts;
// what they read: settingsData.test.ts.
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FailureCodeSchema } from "../../src/shared/api";
import { FAILURE_TEXT, PROBE_NEXT_TEXT } from "../../src/shared/labels";
import { NO_SESSION_TEXT } from "../../src/web/format";
import { DeleteConfirmView } from "../../src/web/settings/DeleteConfirm";
import { DELETE_CLOSED, DELETE_RUNNING_TEXT, deleteConfirmReducer, type DeleteState } from "../../src/web/settings/deleteConfirmState";
import { INITIAL_SETTINGS, type SettingsState } from "../../src/web/settings/data";
import { ModelSettingView, NO_MODEL_LOCAL, type ModelSettingLocal } from "../../src/web/settings/ModelSetting";
import { probeViewOf } from "../../src/web/settings/analyzer";
import { ProbeSectionView } from "../../src/web/settings/ProbeSection";
import { RegisterFormView } from "../../src/web/settings/RegisterForm";
import { ServerSection } from "../../src/web/settings/ServerSection";
import { SettingsView, type SettingsViewProps } from "../../src/web/settings/SettingsScreen";
import { CARD_IDLE, WorkspaceCardView, type CardLocal, type WorkspaceCardViewProps } from "../../src/web/settings/WorkspaceCard";
import { textOf } from "../helpers/html";
import { NOTES, SHOP } from "./sessionFixtures";
import { API, DOCS, PASSED, STATUS, WEB } from "./settingsFixtures";
import { FAILED_AT } from "./readFailure";

const TZ = "Asia/Seoul";
const noop = () => {};
const noDot = (html: string) => expect(textOf(html)).not.toContain("·");

// ---- R214: the register form ----

const form = (over: Partial<Parameters<typeof RegisterFormView>[0]> = {}) =>
  renderToStaticMarkup(<RegisterFormView value="" sending={false} error={null} onChange={noop} onSubmit={noop} {...over} />);

describe("R214: the register form", () => {
  it("R214: a label, a hint the input names, and the button to register", () => {
    const html = form();
    expect(html).toContain('<label for="ws-root">새 작업 폴더 경로</label>');
    expect(html).toContain('<p class="hint" id="ws-root-hint">레포들이 들어 있는 폴더의 절대 경로를 적으세요.</p>');
    expect(html).toMatch(/<input id="ws-root"[^>]*aria-describedby="ws-root-hint"/);
    expect(html).toMatch(/<input id="ws-root"[^>]*name="root"/);
    expect(html).not.toContain("aria-invalid");
    expect(html).toMatch(/autoComplete="off"|autocomplete="off"/);
    expect(html).toMatch(/<button type="submit">작업 폴더 등록<\/button>/);
  });

  it("R214: an error marks the input invalid, names itself to it, and is drawn under it with its icon", () => {
    const html = form({ value: "projects", error: "/로 시작하는 절대 경로를 적으세요." });
    expect(html).toMatch(/<input id="ws-root"[^>]*aria-invalid="true"[^>]*aria-describedby="ws-root-hint ws-root-err"/);
    expect(html).toMatch(/<p class="field-error" id="ws-root-err"><svg[^]*<\/svg>\/로 시작하는 절대 경로를 적으세요\.<\/p>/);
  });

  it("R214, R228: while its scan runs the button keeps its place with other words, marked busy (not dimmed); a press does nothing", () => {
    const html = form({ value: "/home/dev/projects/shop", sending: true });
    expect(html).toContain('<button type="submit" aria-disabled="true" data-busy="true">레포를 찾는 중입니다</button>');
    expect(html).not.toMatch(/<button[^>]* disabled/);
  });
});

// ---- R215-R218: a workspace card ----

const card = (over: Partial<WorkspaceCardViewProps> = {}, local: Partial<CardLocal> = {}) =>
  renderToStaticMarkup(
    <WorkspaceCardView
      workspace={SHOP}
      repos={{ value: [WEB, API, DOCS], failedAt: null }}
      activeRun={null}
      local={{ ...CARD_IDLE, ...local }}
      timeZone={TZ}
      on={{ rescan: noop, toggleDelete: noop, retryRepos: noop, changeCopy: noop, deleteAction: noop, sendDelete: noop }}
      {...over}
    />,
  );

describe("R215: a workspace card", () => {
  it("R215: its name as a heading, its path in mono, the meta row without 「·」, its two actions", () => {
    const html = card();
    expect(html).toMatch(/<section class="ws" aria-labelledby="ws-1">/);
    expect(html).toContain('<h3 id="ws-1" tabindex="-1">shop</h3>');
    expect(html).toContain('<p class="path mono">/home/dev/projects/shop</p>');
    expect(textOf(html)).toContain("레포 2개 , 12월 18일 09:02에 찾음 , 분석 3개");
    noDot(html);
    // R215: each card's two buttons are described by its name, so that the same two of every card tell their workspace.
    expect(html).toContain('<button class="secondary small" type="button" aria-describedby="ws-1">레포 다시 찾기</button>');
    expect(html).toContain('<button class="secondary small danger-trigger" type="button" aria-expanded="false" aria-describedby="ws-1">작업 폴더 지우기</button>');
  });

  it("R215: a workspace never scanned says so in its meta", () => {
    expect(textOf(card({ workspace: NOTES, repos: { value: [], failedAt: null } }))).toContain("레포 1개 , 아직 찾지 않음 , 분석 0개");
  });

  it("R215: the repos as a table with a caption off the screen and three column heads", () => {
    const html = card();
    expect(html).toContain('<caption class="visually-hidden">shop의 레포</caption>');
    expect(html).toContain('<th scope="col">레포</th><th scope="col">기본 사본</th><th scope="col">사본</th>');
    expect(html).toContain('<span class="repo-name">web</span><span class="repo-key mono">github.com/example/shop-web</span>');
    expect(html).toContain('<span class="repo-name">docs</span><span class="repo-key">원격 없음</span>');
    expect(html).toContain('<td class="copies">사본 2개(worktree 1개)</td>');
    expect(html).toContain('<td class="copies">사본 1개</td>');
  });

  it("R215: each choice is labelled 「{레포 이름}의 기본 사본」, with its choices; a repo with one copy has no choice", () => {
    const html = card();
    expect(html).toContain('<label class="cell-label" for="dc-1-0"><span class="visually-hidden">web의 </span><span class="narrow-label">기본 사본</span></label>');
    expect(html).toMatch(/<select id="dc-1-0">(<option[^>]*>[^<]*<\/option>){3}<\/select>/);
    expect(html).toContain('<option value="" selected="">자동으로 고름: shop/web</option>');
    expect(html).toContain('<option value="/home/dev/projects/shop-web-fix">shop-web-fix(fix/cart-total)</option>');
    expect(html).toContain('<option value="/home/dev/worktrees/shop-api-coupon" selected="">shop-api-coupon(feat/coupon)</option>');
    expect(html).not.toContain('id="dc-1-2"');
    expect(html).toContain('<span class="narrow-only">기본 사본</span><span>shop/docs</span>');
    noDot(html);
  });

  it("R216: a change being saved shows its copy; once saved the card says so in its status", () => {
    const html = card({}, { copyPending: new Map([[WEB.key, "/home/dev/projects/shop-web-fix"]]), note: { kind: "done", text: "web의 기본 사본을 바꿨습니다: shop-web-fix", memo: [] } });
    expect(html).toContain('<option value="/home/dev/projects/shop-web-fix" selected="">');
    expect(html).toContain('<div role="status"><p class="ws-note is-done">web의 기본 사본을 바꿨습니다: shop-web-fix</p></div>');
  });

  it("R216: a refused change is said under its choice, which names it", () => {
    const html = card({}, { copyErrors: new Map([[API.key, "레포를 찾는 중이라 바꾸지 못했습니다."]]) });
    expect(html).toMatch(/<select id="dc-1-1" aria-invalid="true" aria-describedby="dc-1-1-err">/);
    expect(html).toMatch(/<p class="field-error" id="dc-1-1-err" role="alert"><svg[^]*<\/svg>레포를 찾는 중이라 바꾸지 못했습니다\.<\/p>/);
    expect(html.match(/role="alert"/g)).toHaveLength(1);
  });

  it("R216: changes of two repos that are both refused are said under each", () => {
    const html = card({}, { copyErrors: new Map([[WEB.key, "기본 사본을 바꾸지 못했습니다."], [API.key, "레포를 찾는 중이라 바꾸지 못했습니다."]]) });
    expect(html).toMatch(/<p class="field-error" id="dc-1-0-err" role="alert"><svg[^]*<\/svg>기본 사본을 바꾸지 못했습니다\.<\/p>/);
    expect(html).toMatch(/<p class="field-error" id="dc-1-1-err" role="alert"><svg[^]*<\/svg>레포를 찾는 중이라 바꾸지 못했습니다\.<\/p>/);
  });

  it("R215: the repos while they load, when there are none, and when they could not be read", () => {
    expect(textOf(card({ repos: undefined }))).toContain("레포를 불러오는 중입니다.");
    expect(textOf(card({ repos: { value: [], failedAt: null } }))).toContain("이 작업 폴더에서 찾은 레포가 없습니다.");
    const failed = card({ repos: { value: null, failedAt: FAILED_AT } });
    expect(failed).not.toContain("<table");
    expect(failed).toMatch(/<div class="warn-band"><svg[^]*<\/svg><p role="alert">shop의 레포를 불러오지 못했습니다\. <span class="tried">마지막 시도 16:05:12<\/span><\/p><button class="secondary small long-label" type="button">shop 레포 다시 읽기<\/button><\/div>/);
    // What was read stays drawn under the band.
    const kept = card({ repos: { value: [WEB], failedAt: FAILED_AT } });
    expect(kept).toContain("shop의 레포를 불러오지 못했습니다.");
    expect(kept).toContain("<table");
  });
});

describe("R217: scanning a workspace again", () => {
  it("R217, R228: while it scans the button keeps its place with other words, marked busy (not dimmed)", () => {
    expect(card({}, { scanning: true })).toContain('<button class="secondary small" type="button" aria-disabled="true" data-busy="true" aria-describedby="ws-1">레포를 찾는 중입니다</button>');
  });

  it("R218, R228: once deleted, both buttons of the card cannot be pressed and keep their words: inactive, not busy", () => {
    const html = card({}, { confirm: { kind: "deleted" } });
    expect(html).toContain('<button class="secondary small" type="button" aria-disabled="true" aria-describedby="ws-1">레포 다시 찾기</button>');
    expect(html).toMatch(/<button class="secondary small danger-trigger" type="button" aria-expanded="false" aria-disabled="true" aria-describedby="ws-1">/);
    expect(html).not.toContain("data-busy");
  });

  it("R217: what it found, the folders it left out and a cut scan, in the card's status", () => {
    const html = card({}, { note: { kind: "done", text: "레포 3개를 찾았습니다.", memo: ["레포로 넣지 않은 폴더 1개: shop/legacy(커밋이 없음)", "폴더가 너무 많거나 오래 걸려 일부만 찾았습니다. 더 좁은 폴더를 등록하세요."] } });
    expect(html).toContain(
      '<div role="status"><p class="ws-note is-done">레포 3개를 찾았습니다.</p><p class="ws-note">레포로 넣지 않은 폴더 1개: shop/legacy(커밋이 없음)</p><p class="ws-note">폴더가 너무 많거나 오래 걸려 일부만 찾았습니다. 더 좁은 폴더를 등록하세요.</p></div>',
    );
  });

  it("R217, R226: a scan out of time says so in the card's status", () => {
    const text = "레포를 다 찾기 전에 시간 제한(60초)을 넘었습니다. 앞에 찾은 레포를 그대로 둡니다. 레포가 많으면 더 좁은 폴더를 따로 등록하세요.";
    expect(card({}, { note: { kind: "failed", text } })).toMatch(new RegExp(`<div role="status"><p class="field-error"><svg[^]*</svg>${text.replace(/[()]/g, "\\$&")}</p></div>`));
  });

  it("R217: the status region is there before anything is said in it", () => {
    expect(card()).toContain('<div role="status"></div>');
  });
});

describe("R218: deleting a workspace", () => {
  const OPEN: DeleteState = deleteConfirmReducer(DELETE_CLOSED, { type: "open" });
  const confirm = (over: Partial<Parameters<typeof DeleteConfirmView>[0]> = {}) =>
    renderToStaticMarkup(<DeleteConfirmView workspace={NOTES} counts={{ analyses: 4, flows: 9 }} state={OPEN} blockedRunId={null} onAction={noop} onSend={noop} {...over} />);

  it("R218: the trigger says the confirm is open, and the confirm is drawn in the card", () => {
    const html = card({}, { confirm: OPEN });
    expect(html).toContain('aria-expanded="true" aria-describedby="ws-1">작업 폴더 지우기</button>');
    expect(html).toContain('<section class="confirm confirm-danger" aria-labelledby="del-1">');
  });

  it("R218: with analyses, the counts that go and the name to type", () => {
    const html = confirm();
    expect(html).toContain('<h4 id="del-2" tabindex="-1">「notes-app」 작업 폴더를 지울까요?</h4>');
    expect(html).toContain("<p>이 작업 폴더의 분석 4개와 흐름 9개를 함께 지웁니다. 지운 뒤에는 되돌릴 수 없습니다. 레포와 세션 기록 파일은 그대로 남습니다.</p>");
    expect(html).toContain('<label for="del-name-2">지우려면 작업 폴더 이름을 그대로 적으세요: <span class="keep">notes-app</span></label>');
    expect(html).toMatch(/<input id="del-name-2"[^>]*autoComplete="off"|<input id="del-name-2"[^>]*autocomplete="off"/);
    expect(html).toContain('<div class="actions"><button class="danger long-label" type="button">notes-app 지우기</button><button class="secondary" type="button">취소</button></div>');
  });

  it("R218: a name that is not the workspace's is said under the input, which names it", () => {
    const html = confirm({ state: { ...OPEN, typed: "notes", nameError: true } as DeleteState });
    expect(html).toMatch(/<input id="del-name-2"[^>]*aria-invalid="true"[^>]*aria-describedby="del-name-2-err"/);
    expect(html).toMatch(/<p class="field-error" id="del-name-2-err"><svg[^]*<\/svg>이름이 다릅니다\. 위의 이름을 그대로 적으세요\.<\/p>/);
  });

  it("R218: without analyses, only the registration goes and no name is asked", () => {
    const html = confirm({ counts: { analyses: 0, flows: 0 } });
    expect(textOf(html)).toContain("작업 폴더 등록만 지웁니다. 레포와 세션 기록 파일은 그대로 남고, 다시 등록할 수 있습니다.");
    expect(html).not.toContain("<input");
  });

  it("R218: while a run of the workspace is in progress it cannot be deleted; the way to its progress instead", () => {
    const html = confirm({ blockedRunId: "a0a00000-0000-4000-8000-000000000007" });
    expect(textOf(html)).toContain("이 작업 폴더의 세션을 분석하거나 코드 설명을 쓰고 있어 지금은 지울 수 없습니다.");
    expect(html).toContain('<a class="button secondary" href="#/analyses/a0a00000-0000-4000-8000-000000000007">진행 보기</a>');
    expect(html).not.toContain("<input");
    expect(html).not.toContain("notes-app 지우기");
  });

  it("R218: a card blocks its confirm when the status's run is of its workspace, and only then", () => {
    const run = { runId: "a0a00000-0000-4000-8000-000000000007", workspaceId: 1, sessionId: "s", kind: "analysis" as const };
    expect(card({ activeRun: run }, { confirm: OPEN })).toContain("진행 보기");
    expect(card({ activeRun: { ...run, workspaceId: 2 } }, { confirm: OPEN })).not.toContain("진행 보기");
  });

  it("R218, R228: while it sends, both buttons keep their place and do nothing", () => {
    const html = confirm({ state: deleteConfirmReducer(OPEN, { type: "send" }) });
    expect(html).toContain('<button class="danger long-label" type="button" aria-disabled="true">notes-app 지우기</button><button class="secondary" type="button" aria-disabled="true">취소</button>');
  });

  it("R218: a changed count is drawn with the new counts and says to look again", () => {
    const changed = deleteConfirmReducer(deleteConfirmReducer(OPEN, { type: "send" }), { type: "answer", answer: { kind: "changed", analyses: 5, flows: 11 }, seen: { analyses: 4, flows: 9 } });
    const html = confirm({ state: changed, counts: { analyses: 5, flows: 11 } });
    expect(textOf(html)).toContain("이 작업 폴더의 분석 5개와 흐름 11개를 함께 지웁니다.");
    expect(html).toContain('<p role="alert">그사이 분석 수가 바뀌었습니다. 개수를 확인하고 다시 누르세요.</p>');
  });

  it("R218: a refused deletion says why in the confirm", () => {
    const html = confirm({ state: { ...OPEN, failure: "레포를 찾는 중이라 지우지 못했습니다." } as DeleteState });
    expect(html).toContain('<p role="alert">레포를 찾는 중이라 지우지 못했습니다.</p>');
  });

  it("R218, R324: a deletion refused by a run in progress says so once, in the shape it is drawn in; the next change of shape takes it away", () => {
    const sending = deleteConfirmReducer(OPEN, { type: "send" });
    const running = deleteConfirmReducer(sending, { type: "answer", answer: { kind: "running" }, seen: { analyses: 4, flows: 9 } });
    const alert = `<p role="alert">${DELETE_RUNNING_TEXT}</p>`;
    // The status read failed, or it names no run yet (the run is starting): no blocked shape, the sentence says it.
    const unknown = confirm({ state: running, blockedRunId: null });
    expect(unknown).toContain(alert);
    expect(unknown).toContain("notes-app 지우기</button>");
    // The status named the run before the answer came: the blocked shape says what happened to the press.
    const known = confirm({ state: running, blockedRunId: "a0a00000-0000-4000-8000-000000000007" });
    expect(known).toContain(alert);
    expect(known).not.toContain("지금은 지울 수 없습니다.");
    expect(known).toContain("진행 보기");
    // The status names it after: the shape changes, and says why it cannot delete now.
    const read = deleteConfirmReducer(running, { type: "block_changed" });
    const blocked = confirm({ state: read, blockedRunId: "a0a00000-0000-4000-8000-000000000007" });
    expect(blocked).not.toContain(DELETE_RUNNING_TEXT);
    expect(textOf(blocked)).toContain("이 작업 폴더의 세션을 분석하거나 코드 설명을 쓰고 있어 지금은 지울 수 없습니다.");
    // The next send clears it.
    expect(confirm({ state: deleteConfirmReducer(running, { type: "send" }) })).not.toContain(DELETE_RUNNING_TEXT);
    // Through the card: the status's activeRun is null (the run is starting) or not of this workspace, then names it.
    expect(card({ activeRun: null }, { confirm: running })).toContain(alert);
    expect(card({ activeRun: { runId: "a0a00000-0000-4000-8000-000000000007", workspaceId: 2, sessionId: "s", kind: "analysis" as const } }, { confirm: running })).toContain(alert);
    const named = card({ activeRun: { runId: "a0a00000-0000-4000-8000-000000000007", workspaceId: 1, sessionId: "s", kind: "analysis" as const } }, { confirm: read });
    expect(named).not.toContain(DELETE_RUNNING_TEXT);
    expect(textOf(named)).toContain("이 작업 폴더의 세션을 분석하거나 코드 설명을 쓰고 있어 지금은 지울 수 없습니다.");
  });
});

describe("R228: the button of the confirm that is open", () => {
  it("R228: while the workspace is being deleted, 「작업 폴더 지우기」 of its card says that it cannot be pressed", () => {
    const trigger = (confirm: CardLocal["confirm"]) => /<button class="secondary small danger-trigger"[^>]*>/.exec(card({}, { confirm }))![0];
    expect(trigger({ kind: "open", typed: "", nameError: false, changed: null, failure: null })).not.toContain("aria-disabled");
    expect(trigger({ kind: "sending", typed: "", changed: null })).toContain('aria-expanded="true" aria-disabled="true"');
  });
});

// ---- R219: the analysis model ----

const model = (saved: string | null | undefined, local: Partial<ModelSettingLocal> = {}) =>
  renderToStaticMarkup(
    <ModelSettingView
      model={saved === undefined ? { value: null, failedAt: null } : { value: { model: saved }, failedAt: null }}
      local={{ ...NO_MODEL_LOCAL, ...local }}
      onSelect={noop}
      onDraft={noop}
      onSave={noop}
      onRetry={noop}
    />,
  );

describe("R219: the analysis model", () => {
  it("R219: a select of the account's default, the presets and 「직접 입력」, described by its hint", () => {
    const html = model("opus");
    expect(html).toContain('<label for="model">분석에 쓸 모델</label>');
    expect(html).toContain(
      '<select id="model" aria-describedby="model-hint"><option value="">계정 기본 모델</option><option value="opus" selected="">opus</option><option value="sonnet">sonnet</option><option value="haiku">haiku</option><option value="fable">fable</option><option value="custom">직접 입력</option></select>',
    );
    expect(html).toContain('<p class="hint" id="model-hint">claude --model에 넘기는 값입니다. 다음 분석부터 씁니다.</p>');
    expect(html).not.toContain('id="model-custom"');
    expect(html).not.toContain("style=");
  });

  it("R219: a stored value that is no preset fills 「직접 입력」 and its input", () => {
    const html = model("claude-opus-4-1");
    expect(html).toContain('<option value="custom" selected="">직접 입력</option>');
    expect(html).toContain('<label for="model-custom">모델 이름</label>');
    expect(html).toMatch(/<input id="model-custom"[^>]*value="claude-opus-4-1"/);
    expect(html).toContain('<button class="secondary" type="button">모델 저장</button>');
    // R228: while it is saved a press does nothing.
    expect(model("claude-opus-4-1", { sending: true })).toContain('<button class="secondary" type="button" aria-disabled="true">모델 저장</button>');
  });

  it("R219: a name that is not one is said under its input, which names it", () => {
    const html = model("opus", { draft: "opus[1m]", error: { at: "input", text: "영문, 숫자와 . _ : / -만 쓸 수 있습니다." } });
    expect(html).toMatch(/<input id="model-custom"[^>]*aria-invalid="true"[^>]*aria-describedby="model-custom-err"/);
    expect(html).toMatch(/<p class="field-error" id="model-custom-err"><svg[^]*<\/svg>영문, 숫자와 \. _ : \/ -만 쓸 수 있습니다\.<\/p>/);
    expect(model("opus", { draft: "claude-a", error: { at: "input", text: "t", alert: true } })).toMatch(/<p class="field-error" id="model-custom-err" role="alert">/);
  });

  it("R219: a refused save of a preset is said under the select", () => {
    const error = { at: "select", text: "분석 모델을 바꾸지 못했습니다. 잠시 뒤 다시 시도하세요." } as const;
    for (const draft of [null, ""]) {
      const html = model("opus", { draft, error });
      expect(html).toContain('<select id="model" aria-describedby="model-hint model-err" aria-invalid="true">');
      expect(html).toMatch(/<p class="field-error" id="model-err" role="alert"><svg[^]*?<\/svg>분석 모델을 바꾸지 못했습니다\. 잠시 뒤 다시 시도하세요\.<\/p>/);
      expect(html).not.toMatch(/<input[^>]*aria-invalid/);
    }
  });

  it("R219: a save done says so; the status region is there before", () => {
    expect(model("opus")).toContain('<div role="status"></div>');
    expect(model("sonnet", { saved: "분석 모델을 바꿨습니다: sonnet. 다음 분석부터 씁니다." })).toContain(
      '<div role="status"><p class="ws-note is-done">분석 모델을 바꿨습니다: sonnet. 다음 분석부터 씁니다.</p></div>',
    );
  });

  it("R219: while it loads, and when it could not be read", () => {
    expect(model(undefined)).toContain('<select id="model" aria-describedby="model-hint" aria-busy="true"><option value="" selected="">불러오는 중</option></select>');
    const failed = renderToStaticMarkup(<ModelSettingView model={{ value: null, failedAt: FAILED_AT }} local={NO_MODEL_LOCAL} onSelect={noop} onDraft={noop} onSave={noop} onRetry={noop} />);
    expect(failed).toMatch(/<div class="warn-band"><svg[^]*<\/svg><p role="alert">분석 모델 설정을 불러오지 못했습니다\. <span class="tried">마지막 시도 [\d:]{8}<\/span><\/p><button class="secondary small" type="button">분석 모델 다시 읽기<\/button><\/div>/);
    expect(failed).not.toContain("<select");
  });
});

// ---- R220: the analyzer probe ----

const probe = (p: Partial<Parameters<typeof probeViewOf>[0]>) =>
  renderToStaticMarkup(<ProbeSectionView view={probeViewOf({ requesting: false, running: false, received: null, last: null, note: null, ...p })} timeZone={TZ} onProbe={noop} />);

describe("R220: the analyzer probe", () => {
  it("R220: its heading, its hint, its button, and a result region there from the start", () => {
    const html = probe({});
    expect(html).toContain('<div class="probe"><h3>분석기 점검</h3>');
    expect(html).toContain('<p class="hint">모델을 한 번 불러 claude가 실행되고 로그인되어 있는지 확인합니다.</p>');
    expect(html).toContain('<div class="actions"><button class="secondary" type="button">분석기 점검</button></div>');
    expect(html).toContain('<div role="status" class="probe-result"></div>');
  });

  it("R220, R228: while it probes the button keeps its place with aria-disabled, not disabled; the region stays", () => {
    const html = probe({ requesting: true, last: PASSED });
    expect(html).toContain('<button class="secondary" type="button" aria-disabled="true" data-busy="true">점검하는 중입니다</button>');
    expect(html).not.toMatch(/<button[^>]* disabled/);
    expect(html).toContain('<div role="status" class="probe-result"></div>');
    expect(probe({ running: true })).toContain('aria-disabled="true" data-busy="true">점검하는 중입니다</button>');
  });

  it("R220: a probe that passed: its sentence and three meta items without 「·」", () => {
    const html = probe({ last: PASSED });
    expect(html).toMatch(/<div role="status" class="probe-result"><svg[^]*<\/svg><div><p>점검을 통과했습니다\.<\/p><p class="probe-meta">/);
    expect(textOf(html)).toContain("점검을 통과했습니다. Claude Code 2.4.1 , 12월 18일 09:12에 점검 , 4.2초 걸림");
    // 2-10 R316: with how the analyzer is signed in, once a probe has read it.
    expect(html).not.toContain("분석기 로그인:");
    expect(probe({ last: { ...PASSED, login: { state: "signed_in", subscription: true, plan: "pro" } } })).toContain('<p class="hint">분석기 로그인: Claude 구독(Pro)</p>');
    noDot(html);
  });

  it("R316: a probe that failed says how the analyzer is signed in too, but not beside a sign-in that failed", () => {
    const login = { state: "signed_in", subscription: true, plan: "pro" } as const;
    const LOGIN = '<p class="hint">분석기 로그인: Claude 구독(Pro)</p>';
    expect(probe({ received: { ...PASSED, outcome: "usage_limit", detail: null, login } })).toContain(`</div>${LOGIN}`);
    expect(probe({ received: { ...PASSED, outcome: "usage_limit", detail: null, login: null } })).not.toContain("분석기 로그인");
    expect(probe({ received: { ...PASSED, outcome: "auth_failed", detail: null, login } })).not.toContain("분석기 로그인:");
  });

  it("R220, R204: a probe that failed: the short sentence and what to do, then what the analyzer left", () => {
    const failed = { ...PASSED, outcome: "auth_failed" as const, detail: "Invalid API key" };
    const html = probe({ received: failed });
    expect(html).toContain(`<div class="reason"><strong>${FAILURE_TEXT.auth_failed.short}</strong>터미널에서 claude를 실행해 로그인한 뒤 다시 점검하세요.</div>`);
    expect(html).toContain("<summary>분석기가 남긴 내용");
    expect(html).toContain("<pre>Invalid API key</pre>");
    // The way to the probe is this very section.
    expect(html).not.toContain("설정에서 분석기 점검");
    expect(html).not.toContain("점검을 통과했습니다.");
  });

  it("R220: every failure says the probe's next step, never the way to the probe or to an analysis", () => {
    for (const code of FailureCodeSchema.options) {
      const html = probe({ received: { ...PASSED, outcome: code, detail: null } });
      const next = PROBE_NEXT_TEXT[code];
      expect([code, html]).toEqual([code, expect.stringContaining(`<div class="reason"><strong>${FAILURE_TEXT[code].short}</strong>${next ?? ""}</div>`)]);
      // The result region is the last part of the section.
      const region = textOf(html.slice(html.indexOf('class="probe-result">')));
      expect([code, /분석기 점검|다시 분석/.test(region)]).toEqual([code, false]);
    }
  });

  it("R220: 「이미 점검하고 있습니다.」 in the region", () => {
    expect(probe({ running: true, note: { text: "이미 점검하고 있습니다.", after: null } })).toContain('<div role="status" class="probe-result"><p>이미 점검하고 있습니다.</p></div>');
  });
});

// ---- R221: the server ----

describe("R221: the server", () => {
  it("R221: its facts as a list of terms; the run in progress as a link", () => {
    const html = renderToStaticMarkup(<ServerSection status={{ value: STATUS, failedAt: null }} timeZone={TZ} onRetry={noop} />);
    expect(html).toContain(
      '<dl class="server"><dt>버전</dt><dd>0.6.0</dd><dt>시작 시각</dt><dd>12월 18일 08:55</dd><dt>데이터 폴더</dt><dd class="mono">/home/dev/.code-flow-viewer</dd><dt>데이터 형식 버전</dt><dd>6</dd><dt>훅이 남긴 세션 시작 기록</dt><dd>31개</dd><dt>지금 분석</dt><dd>없음</dd></dl>',
    );
    const running = renderToStaticMarkup(<ServerSection status={{ value: { ...STATUS, activeRun: { runId: "a0a00000-0000-4000-8000-000000000007", workspaceId: 1, sessionId: "s", kind: "analysis" as const } }, failedAt: null }} timeZone={TZ} onRetry={noop} />);
    expect(running).toContain('<dt>지금 분석</dt><dd><a href="#/analyses/a0a00000-0000-4000-8000-000000000007">진행 보기</a></dd>');
  });

  it("R221: while it loads, when it could not be read, and what was read kept under a failure", () => {
    expect(textOf(renderToStaticMarkup(<ServerSection status={{ value: null, failedAt: null }} onRetry={noop} />))).toBe("서버 상태를 불러오는 중입니다.");
    const failed = renderToStaticMarkup(<ServerSection status={{ value: null, failedAt: FAILED_AT }} onRetry={noop} />);
    expect(failed).toMatch(/<p role="alert">서버 상태를 불러오지 못했습니다\. <span class="tried">마지막 시도 [\d:]{8}<\/span><\/p><button class="secondary small" type="button">서버 상태 다시 읽기<\/button>/);
    const kept = renderToStaticMarkup(<ServerSection status={{ value: STATUS, failedAt: FAILED_AT }} timeZone={TZ} onRetry={noop} />);
    expect(kept).toContain("서버 상태를 불러오지 못했습니다.");
    expect(kept).toContain('<dl class="server">');
  });
});

// ---- the whole screen ----

const LOADED: SettingsState = {
  noSession: false,
  workspaces: { value: [SHOP, NOTES], failedAt: null },
  repos: new Map([
    [1, { value: [WEB, API, DOCS], failedAt: null }],
    [2, { value: [], failedAt: null }],
  ]),
  status: { value: STATUS, failedAt: null },
  model: { value: { model: null }, failedAt: null },
};
const screen = (over: Partial<SettingsViewProps> = {}) =>
  renderToStaticMarkup(
    <SettingsView
      state={LOADED}
      note={null}
      timeZone={TZ}
      on={{ request: noop, retry: noop, cleared: noop, registered: noop, deleted: noop, noSession: noop }}
      {...over}
    />,
  );

describe("R214-R221: the settings screen", () => {
  it("R173: a heading that takes the focus, then the three sections, each named by its heading", () => {
    const html = screen();
    expect(html).toMatch(/^<main class="screen screen-mid"><h1 tabindex="-1">설정<\/h1><section class="set-sec" aria-labelledby="set-ws">/);
    expect(html).toContain('<div class="set-aside"><h2 id="set-ws" tabindex="-1">작업 폴더</h2><p>작업 폴더 안의 git 레포를 찾아 세션과 묶습니다. 레포와 세션 기록 파일은 바꾸지 않습니다.</p></div>');
    expect(html).toContain('<div class="set-aside"><h2 id="set-analyzer" tabindex="-1">분석기</h2><p>세션 분석은 이 컴퓨터의 Claude Code(claude)를 지금 로그인한 계정으로 실행합니다.</p></div>');
    expect(html).toContain('<div class="set-aside"><h2 id="set-server" tabindex="-1">서버</h2></div>');
    expect(html.match(/<section class="ws"/g)).toHaveLength(2);
    noDot(html);
  });

  it("R214: a registration done is said after the form with what its scan left out; the region is there before", () => {
    expect(screen()).toMatch(/<\/form><div role="status"><\/div>/);
    const html = screen({ note: { text: "「shop」 작업 폴더를 등록했습니다. 레포 3개를 찾았습니다.", memo: ["레포로 넣지 않은 폴더 1개: shop/legacy(커밋이 없음)"] } });
    expect(html).toContain('</form><div role="status"><p class="ws-note is-done">「shop」 작업 폴더를 등록했습니다. 레포 3개를 찾았습니다.</p><p class="ws-note">레포로 넣지 않은 폴더 1개: shop/legacy(커밋이 없음)</p></div>');
  });

  it("R218: a deletion done is said in the same place", () => {
    expect(screen({ note: { text: "「notes-app」 작업 폴더를 지웠습니다.", memo: [] } })).toContain('<div role="status"><p class="ws-note is-done">「notes-app」 작업 폴더를 지웠습니다.</p></div>');
  });

  it("R185, R214: the workspaces while they load, when there are none, and when they could not be read (frontend-components §4)", () => {
    expect(textOf(screen({ state: INITIAL_SETTINGS }))).toContain("작업 폴더를 불러오는 중입니다.");
    expect(textOf(screen({ state: INITIAL_SETTINGS }))).toContain("서버 상태를 불러오는 중입니다.");
    expect(textOf(screen({ state: { ...LOADED, workspaces: { value: [], failedAt: null } } }))).toContain("아직 등록한 작업 폴더가 없습니다. 레포들이 들어 있는 폴더를 위에 적어 등록하세요.");
    const failed = screen({ state: { ...LOADED, workspaces: { value: null, failedAt: FAILED_AT } } });
    expect(failed).toMatch(/<p role="alert">작업 폴더를 불러오지 못했습니다\. <span class="tried">마지막 시도 16:05:12<\/span><\/p><button class="secondary small" type="button">작업 폴더 다시 읽기<\/button>/);
    // The form stays: a workspace can be registered while the list cannot be read.
    expect(failed).toContain('<input id="ws-root"');
    const kept = screen({ state: { ...LOADED, workspaces: { value: [SHOP], failedAt: FAILED_AT } } });
    expect(kept).toContain("작업 폴더를 불러오지 못했습니다.");
    expect(kept.match(/<section class="ws"/g)).toHaveLength(1);
  });

  it("R176: a lost session says how to open the screen again, in place of the sections", () => {
    const html = screen({ state: { ...LOADED, noSession: true } });
    expect(html).toContain(`<p role="alert" class="problem">${NO_SESSION_TEXT}</p>`);
    expect(html).not.toContain("set-sec");
  });
});
