// The `sessions` demo (2-6, R171): two workspaces with sessions of several days and an analysis run in every state, so that
// the session list, the progress screen and the settings can be looked at in a browser. The repos, the sessions and the
// code are invented; everything lives in a temporary home and the analyzer is the fake claude. Nothing of the real home is
// read or written.
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataDirPaths } from "../../src/server/dataDir";
import type { RunningServer } from "../../src/server/serve";
import { openDatabase } from "../../src/server/store/db";
import type { AnalysisRunDetail, RegisterWorkspaceResponse } from "../../src/shared/api";
import { exampleGit, makeGitRepo } from "../../test/helpers/exampleRepos";
import { installFakeClaude, readFakeAnalyzerCalls, setFakeScenario, type FakeScenario } from "../../test/helpers/fakeClaude";
import { SessionBuilder } from "../../test/helpers/sessionBuilder";
import {
  blockOf,
  claimedLink,
  claimedNode,
  lineOf,
  serveSignedIn,
  shopParts,
  startRun,
  waitForRun,
  type AnalyzerFlow,
  type BatchActivities,
  type SignedInServer,
} from "../../test/helpers/shopRun";
import { makeTestHome, type TestHome } from "../../test/helpers/testHome";
import { waitFor } from "../../test/helpers/wait";

/** The state each session of the scene shows on the list (R192, R191). */
export type SceneState = "flows" | "running" | "failed" | "stopped" | "cancelled" | "noFlows" | "unverified" | "notAnalyzed" | "readProblem";

export interface SessionsDemoOptions {
  /** The built screen. Without it the server has none. */
  webDir?: string;
  /** Aborting it ends a start that is under way, as a failure. */
  signal?: AbortSignal;
  /** How long the running analysis waits in its batch call. Under 2-3's batch timeout of 5 minutes, so that it completes. */
  runningMs?: number;
}

export interface SessionsDemo {
  home: string;
  server: RunningServer;
  /** The session of each state. */
  sessions: Record<SceneState, string>;
  workspaceCount: number;
  /** Sessions on the list; one more session file cannot be read. */
  sessionCount: number;
  runningMs: number;
  /** GET of an API path with the web session; throws unless the answer is 200. */
  get<T>(path: string): Promise<T>;
  /** A new address that signs a browser in and leads to the session list. It holds an open token: it works once, for 10 minutes. */
  openUrl(): Promise<string>;
  /** Stops the server, and the running analysis with it, and removes the home. */
  stop(): Promise<void>;
}

const RUNNING_MS = 240_000;
/** A batch call of an analysis started later from the screen waits this long, so that its progress can be watched. */
const LATER_BATCH_MS = 15_000;
/** The analyzer version before verification (2-3), as the runs it made still carry. */
const UNVERIFIED_ANALYZER = "2.3.0-v1";

// ---- notes-app: a small invented app of two repos, the second workspace ----

const HEAD = "// Example only: read, never run.";
const file = (lines: string[]): string => [HEAD, ...lines, ""].join("\n");

const PAGE = "src/pages/notes.tsx";
const ROUTE = "src/routes/notes.ts";
const SAVE = "src/notes/save.ts";
const BROKEN = "  if (!input.title) throw new Error('title is missing');";
const FIXED = "  input.title = input.title.trim() || 'Untitled';";

const saveCode = (check: string): string =>
  file([
    "",
    "export async function saveNote(input: NoteInput): Promise<void> {",
    "  await checkTitle(input);",
    "  await db.notes.insert(input);",
    "}",
    "",
    "export async function checkTitle(input: NoteInput): Promise<void> {",
    check,
    "}",
  ]);

const NOTES = {
  web: {
    [PAGE]: file([
      "async function sendNote(title: string, body: string): Promise<void> {",
      "  await fetch('/notes', { method: 'POST', body: JSON.stringify({ title, body }) });",
      "}",
      "",
      "export default function NotesPage() {",
      "  return (",
      "    <main>",
      "      <button onClick={() => sendNote('', 'draft')}>Save</button>",
      "    </main>",
      "  );",
      "}",
    ]),
    "src/pages/search.tsx": file(["export default function SearchPage({ query }: { query: string }) {", "  return <main>{query}</main>;", "}"]),
  },
  api: {
    [ROUTE]: file(["import { saveNote } from '../notes/save';", "", "router.post('/notes', async (req, res) => {", "  await saveNote(req.body);", "  res.status(201).end();", "});"]),
    [SAVE]: saveCode(BROKEN),
    "src/auth/session.ts": file(["export const SESSION_MINUTES = 10;"]),
    "src/export/csv.ts": file(["export function toCsvRow(note: Note): string {", "  return [note.title, note.body].join(',');", "}"]),
    "src/uploads/limits.ts": file(["export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;"]),
  },
};

interface NotesRepos {
  web: string;
  api: string;
}

/** The analyzer's flow of the running session: saving a note, from the page to the title check that the session fixed. */
function notesFlow({ web, api }: NotesRepos): AnalyzerFlow {
  const page = NOTES.web[PAGE];
  const route = NOTES.api[ROUTE];
  const save = saveCode(FIXED);
  const address = "POST /notes";
  return {
    title: "메모 저장 요청 흐름",
    sessionTaskIndex: 1,
    steps: [
      { ref: "screen", node: claimedNode(web, "screen", "screen:/notes", "Notes page", PAGE, blockOf(page, "export default function NotesPage")) },
      { ref: "request", node: claimedNode(web, "send", `send:http:${address}@${PAGE}#sendNote`, address, PAGE, blockOf(page, "async function sendNote(")) },
      { ref: "endpoint", node: claimedNode(api, "endpoint", address, address, ROUTE, blockOf(route, "router.post(", "});")) },
      { ref: "save", node: claimedNode(api, "function", `${SAVE}#saveNote`, "saveNote", SAVE, blockOf(save, "export async function saveNote(")) },
      { ref: "check", node: claimedNode(api, "function", `${SAVE}#checkTitle`, "checkTitle", SAVE, blockOf(save, "export async function checkTitle(")), isError: true },
    ],
    links: [
      claimedLink("screen", "request", "call", [{ repo: web, path: PAGE, line: lineOf(page, "=> sendNote(") }]),
      claimedLink("request", "endpoint", "boundary", [{ repo: web, path: PAGE, line: lineOf(page, "fetch('/notes'") }], { type: "http", value: address }),
      claimedLink("endpoint", "save", "call", [{ repo: api, path: ROUTE, line: lineOf(route, "await saveNote(") }]),
      claimedLink("save", "check", "call", [{ repo: api, path: SAVE, line: lineOf(save, "await checkTitle(") }]),
    ],
    entries: [{ step: "screen", basis: "error_request" }],
    debug: {
      symptom: { source: "session", errorType: "Error", message: "title is missing", requestPath: "/notes" },
      errorStep: "check",
      causes: [{ step: "check", line: { repo: api, path: SAVE, beforeLine: lineOf(NOTES.api[SAVE], BROKEN) }, name: "빈 제목을 오류로 처리함", activitySeqs: [3] }],
    },
  };
}

// ---- the coupon worktree of the shop's api: the flow of the analysis that stopped at the usage limit (2-10) ----

const ORDERS = "src/routes/orders.ts";
const ORDER_SERVICE = "src/orders/service.ts";

function cancelFlow(coupon: string): AnalyzerFlow {
  const read = (path: string): string => readFileSync(join(coupon, path), "utf8");
  const [orders, service] = [read(ORDERS), read(ORDER_SERVICE)];
  const address = "DELETE /orders/:id";
  return {
    title: "주문 취소 요청 흐름",
    sessionTaskIndex: 1,
    steps: [
      { ref: "endpoint", node: claimedNode(coupon, "endpoint", address, address, ORDERS, blockOf(orders, "router.delete(", "});")) },
      { ref: "cancel", node: claimedNode(coupon, "function", `${ORDER_SERVICE}#OrderService.cancel`, "OrderService.cancel", ORDER_SERVICE, blockOf(service, "async cancel(")) },
    ],
    links: [claimedLink("endpoint", "cancel", "call", [{ repo: coupon, path: ORDERS, line: lineOf(orders, "orderService.cancel(") }])],
    entries: [{ step: "endpoint", basis: "session_activity" }],
  };
}

// ---- the sessions ----

/** A session of the scene: a title, its first prompt, and where and when it started. */
function session(t: TestHome, opts: { cwd: string; start: string; title: string; prompt: string; branch?: string; version?: string }): SessionBuilder {
  const s = new SessionBuilder({ home: t.home, cwd: opts.cwd, branch: opts.branch ?? "main", version: opts.version, start: opts.start });
  s.user(opts.prompt);
  s.customTitle(opts.title);
  return s;
}

const reads = (s: SessionBuilder, files: string[]): void => {
  for (const f of files) s.toolUse("Read", { file_path: f });
};

/** The analyzer's answers for one run (FakeScenario "analyzer"). */
const answers = (a: Omit<FakeScenario, "name"> = {}): FakeScenario => ({ name: "analyzer", ...a });

/** Waits until the run ends and throws unless it ended in `want`: a scene without one of its states must not start. */
async function endsAs(api: SignedInServer, runId: string, want: AnalysisRunDetail["status"], what: string, signal?: AbortSignal): Promise<AnalysisRunDetail> {
  const run = await waitForRun(api, runId, { signal });
  if (run.status !== want) throw new Error(`the ${what} run ended as ${run.status} (${run.failureCode}): ${run.failureDetail}`);
  return run;
}

/**
 * What the terminal says of a ready scene: what it holds, and (R99: one run at a time) that a start from the screen
 * waits for the running analysis.
 */
export function sessionsReadyLines(scene: Pick<SessionsDemo, "workspaceCount" | "sessionCount" | "runningMs">): string[] {
  const minutes = Math.round(scene.runningMs / 60_000);
  return [
    `작업 폴더 ${scene.workspaceCount}개, 세션 ${scene.sessionCount}개와 읽지 못하는 세션 파일 1개. 진행 중인 분석은 약 ${minutes}분 뒤에 끝납니다.`,
    "분석은 한 번에 하나만 합니다. 시작 확인을 보려면 먼저 진행 중인 분석을 진행 화면에서 취소하세요.",
  ];
}

/** Builds the scene in a new temporary home and starts its server. A failure, or an abort, leaves nothing behind. */
export async function startSessionsDemo(opts: SessionsDemoOptions = {}): Promise<SessionsDemo> {
  const { signal } = opts;
  const runningMs = opts.runningMs ?? RUNNING_MS;
  const t = makeTestHome();
  let api: SignedInServer | null = null;
  const stop = async (): Promise<void> => {
    try {
      await api?.server.stop("demo");
    } finally {
      t.cleanup();
    }
  };
  try {
    // shop: the example repos, and a worktree of its api outside the workspace (2-2 R53).
    const shopRoot = join(t.home, "shop");
    mkdirSync(shopRoot);
    const pay = shopParts(t, shopRoot, { start: "2026-12-17T07:05:00.000Z" });
    const { shop } = pay;
    const coupon = join(t.home, "shop-api-coupon");
    exampleGit(shop.api, ["worktree", "add", "-q", "-b", "feat/coupon", coupon], t.env);

    // notes-app: two invented repos. The running session's fix stays uncommitted.
    const notesRoot = join(t.home, "notes-app");
    const notes: NotesRepos = { web: join(notesRoot, "web"), api: join(notesRoot, "api") };
    makeGitRepo(notes.web, NOTES.web, { env: t.env });
    makeGitRepo(notes.api, NOTES.api, { env: t.env });
    writeFileSync(join(notes.api, SAVE), saveCode(FIXED));
    signal?.throwIfAborted();

    pay.session.customTitle("결제 실패 원인 찾기");
    const sessions: Record<SceneState, string> = {
      flows: pay.session.write().sessionId,

      running: (() => {
        const s = session(t, { cwd: notes.api, start: "2026-12-18T00:40:00.000Z", title: "빈 제목 메모 저장 오류 고치기", prompt: "제목 없이 메모를 저장하면 오류가 나요. 제목이 비었으면 Untitled로 저장해 주세요" });
        reads(s, [join(notes.web, PAGE), join(notes.api, SAVE)]);
        s.toolUse("Edit", { file_path: join(notes.api, SAVE), old_string: BROKEN, new_string: FIXED }, { toolUseResult: { originalFile: NOTES.api[SAVE] } });
        s.assistant("checkTitle threw on an empty title; it now saves the note as Untitled.");
        return s.write().sessionId;
      })(),

      failed: (() => {
        const s = session(t, { cwd: notesRoot, start: "2026-12-17T02:20:00.000Z", title: "로그인 유지 시간이 짧아지는 문제 확인", prompt: "로그인하고 10분쯤 지나면 다시 로그인하라고 나와요" });
        reads(s, [join(notes.api, "src/auth/session.ts")]);
        s.toolUse("Grep", { pattern: "SESSION_MINUTES", path: notes.api });
        s.user("세션 시간을 바꾸지 말고 원인만 알려 줘");
        s.assistant("SESSION_MINUTES is 10; the session ends after ten minutes by design.");
        return s.write().sessionId;
      })(),

      // 2-10: three batches; the third stops at the usage limit, so that the row and the progress screen offer to go on.
      stopped: (() => {
        const s = session(t, { cwd: coupon, branch: "feat/coupon", start: "2026-12-16T05:20:00.000Z", title: "주문 취소 때 쿠폰 돌려주기", prompt: "주문을 취소하면 쓴 쿠폰을 다시 쓸 수 있게 해 주세요" });
        for (let i = 0; i < 115; i++) {
          s.toolUse("Read", { file_path: join(coupon, i % 2 === 0 ? ORDERS : ORDER_SERVICE) });
          s.toolUse("Grep", { pattern: `cancel${i}`, path: coupon });
        }
        s.assistant("OrderService.cancel now gives the coupon back.");
        return s.write().sessionId;
      })(),

      cancelled: (() => {
        const s = session(t, { cwd: shopRoot, start: "2026-12-16T01:03:00.000Z", title: "README 오타 수정", prompt: "README의 설치 명령 오타를 고쳐 줘" });
        reads(s, [join(shop.web, "README.md")]);
        s.assistant("The install command had a typo; fixed.");
        return s.write().sessionId;
      })(),

      noFlows: (() => {
        const s = session(t, { cwd: shop.api, start: "2026-12-15T06:30:00.000Z", title: "결제 웹훅 재시도 로직 정리", prompt: "결제 웹훅 재시도 코드를 한 함수로 모아 주세요" });
        s.toolUse("Grep", { pattern: "retry", path: shop.api });
        reads(s, [join(shop.api, "src/queue/client.ts"), join(shop.api, "src/orders/service.ts")]);
        s.user("고치지는 말고 어디에 있는지만 정리해 줘");
        s.user("좋아, 그대로 둬");
        s.assistant("There is no retry code to merge yet.");
        return s.write().sessionId;
      })(),

      unverified: (() => {
        const s = session(t, { cwd: notes.api, start: "2026-12-12T00:15:00.000Z", title: "메모 내보내기 CSV 형식 수정", prompt: "CSV로 내보내면 줄바꿈이 있는 메모가 깨져요" });
        reads(s, [join(notes.api, "src/export/csv.ts")]);
        s.toolUse("Grep", { pattern: "toCsvRow", path: notes.api });
        s.assistant("toCsvRow does not quote fields with line breaks.");
        // R186, R190: taken up again days later, so the list has it under that day and not under the one it started on.
        s.record({ type: "user", timestamp: "2026-12-17T03:10:00.000Z", message: { role: "user", content: "큰따옴표가 든 메모도 깨지는지 봐 줘" } });
        s.record({ type: "assistant", timestamp: "2026-12-17T03:11:00.000Z", message: { role: "assistant", content: [{ type: "text", text: "Quotes break the row too." }] } });
        return s.write().sessionId;
      })(),

      // R197: more batch calls than the confirm threshold (6 calls), in the worktree outside the workspace.
      notAnalyzed: (() => {
        const s = session(t, { cwd: coupon, branch: "feat/coupon", start: "2026-12-16T09:42:00.000Z", title: "주문 API에 쿠폰 할인 추가", prompt: "주문 API에 쿠폰 코드를 받아서 할인하는 기능을 넣어 주세요" });
        const files = ["src/routes/orders.ts", "src/orders/service.ts", "src/app.ts", "src/db.ts"].map((f) => join(coupon, f));
        for (let i = 0; i < 520; i++) {
          if (i % 2 === 0) s.toolUse("Read", { file_path: files[(i / 2) % files.length]! });
          else s.toolUse("Grep", { pattern: `coupon${i}`, path: coupon });
        }
        s.user("할인 금액은 주문 금액을 넘지 않게 해 줘");
        s.assistant("Coupons are applied in OrderService.pay and capped at the order amount.");
        return s.write().sessionId;
      })(),

      // R191: records of a kind this reader does not know, and a line that is not JSON.
      readProblem: (() => {
        const s = session(t, {
          cwd: notes.api,
          branch: "feature/image-upload-size-limit-and-resize",
          version: "2.4.0",
          start: "2026-12-11T05:48:00.000Z",
          title: "이미지 업로드 크기 제한",
          prompt: "업로드하는 이미지를 5MB로 제한해 주세요",
        });
        reads(s, [join(notes.api, "src/uploads/limits.ts")]);
        s.record({ type: "image-preview", preview: { width: 640, height: 480 } });
        s.record({ type: "image-preview", preview: { width: 320, height: 240 } });
        s.rawLine('{"type":"assistant","message":');
        s.assistant("MAX_IMAGE_BYTES is now 5 MB.");
        return s.write().sessionId;
      })(),
    };

    // R188: a session file of notes-app that cannot be read; the list leaves it out and counts it.
    const unreadable = session(t, { cwd: notesRoot, start: "2026-12-14T03:00:00.000Z", title: "메모 공유 링크 만들기", prompt: "메모마다 공유 링크를 만들어 주세요" });
    unreadable.assistant("Share links are made per note.");
    chmodSync(unreadable.write().file, 0o000);

    installFakeClaude(t, answers());
    api = await serveSignedIn(t, { webDir: opts.webDir });
    const { workspace: shopWs } = await api.answer<RegisterWorkspaceResponse>("POST", "/api/workspaces", 201, { path: shopRoot });
    const { workspace: notesWs } = await api.answer<RegisterWorkspaceResponse>("POST", "/api/workspaces", 201, { path: notesRoot });

    const analyze = async (workspaceId: number, sessionId: string, scenario: FakeScenario, want: AnalysisRunDetail["status"], what: string) => {
      setFakeScenario(t, scenario);
      return endsAs(api!, await startRun(api!, workspaceId, sessionId), want, what, signal);
    };

    // Failed: the analyzer's first answer is a 401. `steps` counts attempts in the whole home, so this run has to come first.
    const failed = await analyze(notesWs.id, sessions.failed, answers({ steps: { flow: ["auth"] } }), "failed", "failed");
    if (failed.failureCode !== "auth_failed") throw new Error(`the failed run failed with ${failed.failureCode}`);

    // Flows, twice: the flow of the first run is superseded by the second's (2-4 R123).
    const shopAnswers = answers({ flows: [pay.flow], batchActivities: pay.batch });
    await analyze(shopWs.id, sessions.flows, shopAnswers, "completed", "first flows");
    await analyze(shopWs.id, sessions.flows, shopAnswers, "completed", "second flows");

    // Stopped at the usage limit with the flow and two of three batches done, and a file of the flow changed since.
    const stopped = await analyze(shopWs.id, sessions.stopped, answers({ flows: [cancelFlow(coupon)], steps: { "batch-2": ["usage"] } }), "failed", "stopped");
    if (stopped.resume === null || stopped.resume.remainingCalls !== 1) throw new Error(`the stopped run left ${JSON.stringify(stopped.resume)} (${stopped.failureDetail})`);
    appendFileSync(join(coupon, ORDER_SERVICE), "// The coupon comes back once.\n");

    await analyze(shopWs.id, sessions.noFlows, answers({ flows: [] }), "completed", "no flows");

    // Not yet verified: a run as 2-3 stored it, before 2-4 verified runs. The runner no longer makes one.
    const old = await analyze(notesWs.id, sessions.unverified, answers({ flows: [] }), "completed", "unverified");
    const db = openDatabase(dataDirPaths(t.home).db);
    try {
      db.prepare("UPDATE analysis_runs SET verified = 0, analyzer_version = ? WHERE id = ?").run(UNVERIFIED_ANALYZER, old.id);
    } finally {
      db.close();
    }

    // Cancelled in its flow call, which gives no answer: the run keeps nothing to go on from, however late the cancel comes.
    setFakeScenario(t, { name: "hang" });
    const cancelId = await startRun(api, shopWs.id, sessions.cancelled);
    await waitForRun(api, cancelId, { until: (a) => a.status === "analyzing", signal });
    const cancel = await api.call("POST", `/api/analyses/${cancelId}/cancel`);
    if (cancel.status !== 200) throw new Error(`the cancel answered ${cancel.status}`);
    await endsAs(api, cancelId, "cancelled", "cancelled", signal);

    // Running: the second analysis of a session whose first one found a flow, so the row also offers the flows before (R192).
    const notesBatch: BatchActivities = {
      1: { kind: "read", targets: [{ repo: notes.web, path: PAGE }], summary: "메모 화면 읽기", mapping: [{ flow: 0, step: "screen" }] },
      2: { kind: "read", targets: [{ repo: notes.api, path: SAVE }], summary: "메모 저장 함수 읽기", mapping: [{ flow: 0, step: "save" }] },
      3: { kind: "edit", targets: [{ repo: notes.api, path: SAVE }], summary: "빈 제목을 Untitled로 저장", mapping: [{ flow: 0, step: "check" }] },
    };
    const notesAnswers = answers({ flows: [notesFlow(notes)], batchActivities: notesBatch });
    await analyze(notesWs.id, sessions.running, notesAnswers, "completed", "running session's first");

    const batchStarts = (): number => readFakeAnalyzerCalls(t).filter((c) => c.key.startsWith("batch-") && c.event === "start").length;
    const started = batchStarts();
    setFakeScenario(t, { ...notesAnswers, batchDelayMs: runningMs });
    const runningId = await startRun(api, notesWs.id, sessions.running);
    const inBatch = async (): Promise<boolean> => {
      signal?.throwIfAborted();
      return batchStarts() > started;
    };
    if (!(await waitFor(inBatch, 30_000, 50))) throw new Error("the running run did not reach its batch call");
    const running = await waitForRun(api, runningId, { until: (a) => a.status === "analyzing" && a.completedCalls === 1, signal });
    if (running.totalCalls !== 2) throw new Error(`the running run makes ${running.totalCalls} calls, not 2`);
    // The batch call has read its answers; analyses started from the screen find no flow and take a while.
    setFakeScenario(t, answers({ flows: [], batchDelayMs: LATER_BATCH_MS }));

    const ready = api;
    return {
      home: t.home,
      server: ready.server,
      sessions,
      workspaceCount: 2,
      sessionCount: Object.keys(sessions).length,
      runningMs,
      get: ready.get,
      // /open always leads to "/", and the browser carries the hash over.
      openUrl: async () => `${await ready.signInUrl()}#/`,
      stop,
    };
  } catch (err) {
    await stop();
    throw err;
  }
}
