// Dev-only demo server (R171): runs the server on example repos in a temporary home, with the fake claude and a finished
// analysis, so that the flow screen can be looked at in a browser; `sessions` builds the scene of the session list instead
// (./sessions.ts). Nothing of the real home is read or written.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { runBig } from "../../test/helpers/bigFlow";
import { exampleGit } from "../../test/helpers/exampleRepos";
import { runParts } from "../../test/helpers/partsRun";
import { runSettlement } from "../../test/helpers/settlementRun";
import { blockOf, claimedNode, lineOf, runShop, type AnalysisRun, type ShopParts } from "../../test/helpers/shopRun";
import { runExplained } from "./explained";
import { sessionsReadyLines, startSessionsDemo } from "./sessions";
import { shopExplanations } from "./shopExplanations";

/** The demos that open the flow of one finished analysis. */
const FLOW_DEMOS = ["normal", "outside", "parts", "gaps", "fallback", "big", "explained"] as const;
export type DemoName = (typeof FLOW_DEMOS)[number];
/** Every demo `pnpm demo` knows: the flow demos and the scene of the session list. */
const DEMOS = [...FLOW_DEMOS, "sessions"] as const;
export const USAGE = `사용법: pnpm demo [${DEMOS.join("|")}]  (기본 normal)`;

/** Input and output values by step: the shop's flow has none. */
const VALUES: Record<string, [inputs: string[], outputs: string[]]> = {
  screen: [["orderId"], ["orderId"]],
  sendWeb: [["id"], ["id"]],
  epPay: [["params.id", "headers.authorization"], ["202 status"]],
  siteCheck: [["headers.origin"], ["403 unknown_site"]],
  requestId: [["randomUUID"], ["headers.x-request-id"]],
  requireUser: [["headers.authorization"], ["401 unauthorized"]],
  rateLimit: [["ip"], ["429 too_many_requests"]],
  requireAdmin: [["headers.x-role"], ["403 forbidden"]],
  orderPay: [["orderId"], ["orderId", "amount"]],
  sendPay: [["orderId", "amount"], ["action", "orderId", "amount"]],
  action: [["action"], ["message"]],
  handler: [["message.orderId", "message.amount"], ["payment declined"]],
  charge: [["orderId", "amount"], ["approved"]],
  parse: [["body.status"], ["approved"]],
  epSub: [["user.id"], ["202 status"]],
  subRenew: [["userId"], ["orderId", "amount"]],
  sendSub: [["orderId", "amount"], ["action", "orderId", "amount"]],
};

/** What the analyzer says in its own words (2-9). As in a real answer, not every step and link has some. */
const ROLES: Record<string, string> = {
  screen: "주문을 확인하고 결제를 시작하는 화면",
  sendWeb: "고른 주문의 결제를 서버에 맡긴다",
  epPay: "결제 요청을 접수만 하고 바로 답한다",
  siteCheck: "허락한 사이트에서 온 요청만 통과시킨다",
  requestId: "기록에서 요청을 찾을 번호를 붙인다",
  requireUser: "로그인한 사용자만 통과시킨다",
  rateLimit: "같은 IP가 너무 자주 부르는 것을 막는다",
  requireAdmin: "관리자만 통과시킨다",
  orderPay: "결제할 주문과 금액을 워커에 넘긴다",
  action: "결제 요청을 맡을 함수를 정한다",
  handler: "주문 하나의 결제를 승인받는다",
  charge: "결제 회사에 승인을 요청한다",
  parse: "결제 회사의 응답을 승인 여부로 바꾼다",
  epSub: "구독 갱신 요청을 접수만 하고 바로 답한다",
  subRenew: "구독 요금의 결제를 워커에 넘긴다",
};
const WHYS: Record<string, string> = {
  "screen>sendWeb": "버튼을 누르면 결제가 시작된다",
  "sendWeb>epPay": "결제는 서버에서만 시작할 수 있다",
  "epPay>siteCheck": "보낸 사이트 확인",
  "epPay>requestId": "요청 번호",
  "epPay>requireUser": "로그인 확인",
  "epPay>rateLimit": "요청 횟수 제한",
  "epPay>requireAdmin": "관리자 확인",
  "epPay>orderPay": "결제는 오래 걸려 워커에 맡긴다",
  "handler>charge": "실제 승인은 결제 회사가 한다",
  "charge>parse": "회사마다 다른 상태 값을 하나로 맞춘다",
  "epSub>subRenew": "구독 요금도 결제와 같은 길로 보낸다",
};
/** By step: a line of its code, found by its text, and what is said of it. */
const NOTES: Record<string, [needle: string, text: string][]> = {
  epPay: [["res.status(202)", "결제 결과가 아니라 접수했다는 답이다"]],
  handler: [["payment declined", "거절되면 오류를 던져 처리를 멈춘다"]],
  parse: [["body.status ===", "승인 여부는 상태 값으로만 정한다"]],
};

/** Times after the session's edit (00:10:01), so that the activities added here get the sequence numbers after its three. */
const at = (minute: number) => ({ timestamp: `2026-01-01T00:${minute}:00.000Z`, resultTimestamp: `2026-01-01T00:${minute}:01.000Z` });

/** Everything the screen can show of a flow that went well: values, words of the analyzer, every kind of timeline entry, an edit without a diff and a cause on another step. */
function addDetails(parts: ShopParts): void {
  const { shop, session, flow, batch } = parts;
  parts.explanations = shopExplanations(shop);
  for (const { ref, node } of flow.steps) {
    if (!node) continue;
    [node.inputs, node.outputs] = VALUES[ref]!;
    node.role = ROLES[ref];
    node.notes = NOTES[ref]?.map(([needle, text]) => ({ line: lineOf(readFileSync(join(node.repo, node.path), "utf8"), needle), text }));
  }
  for (const link of flow.links) link.why = WHYS[`${link.from}>${link.to}`];

  // No shell command here names an edited file after its edit: that would make the edit uncertain (2-2 R72).
  const auth = "src/middleware/auth.ts";
  session.toolUse("Read", { file_path: join(shop.api, auth) }, at(11)); // seq 4
  batch[4] = { kind: "read", targets: [{ repo: shop.api, path: auth }], summary: "로그인 확인 필터 읽기", mapping: [{ flow: 0, step: "requireUser" }] };

  session.toolUse("Grep", { pattern: "paymentRequested", path: shop.worker }, at(12)); // seq 5: no target file, so a guess
  batch[5] = { kind: "search", targets: [], summary: "결제 메시지를 받는 곳 검색", mapping: [{ flow: 0, step: "handler" }] };

  const gateway = "src/gateway.ts";
  session.toolUse("Bash", { command: `npx tsc --noEmit ${gateway}`, description: "type check the gateway" }, { ...at(13), result: "error" }); // seq 6
  batch[6] = { kind: "run", targets: [{ repo: shop.worker, path: gateway }], summary: "게이트웨이 타입 검사", mapping: [{ flow: 0, step: "charge" }] };

  session.toolUse("Bash", { command: "git diff --stat", description: "list the changed files" }, at(14)); // seq 7
  batch[7] = { kind: "run", targets: [], summary: "바뀐 파일 확인", mapping: [{ flow: 0, step: null }] };

  session.toolUse("Bash", { command: "git log --oneline -5", description: "look at the last commits" }, at(15)); // seq 8: of no flow
  batch[8] = { kind: "run", targets: [], summary: "최근 커밋 확인", mapping: [] };

  // As in a real session, a subagent's edit has neither the original file nor a backup (2-2 R70), so there is no diff of it.
  const fixedType = { old_string: "await res.json()", new_string: "(await res.json()) as { status: string }" };
  const gatewayFile = join(shop.worker, gateway);
  writeFileSync(gatewayFile, readFileSync(gatewayFile, "utf8").replace(fixedType.old_string, fixedType.new_string));
  session.subagent("a1", { agentType: "general-purpose", description: "fix the gateway type" }).toolUse("Edit", { file_path: gatewayFile, ...fixedType }, at(16)); // seq 9
  batch[9] = { kind: "edit", targets: [{ repo: shop.worker, path: gateway }], summary: "게이트웨이 응답 타입 맞추기", mapping: [{ flow: 0, step: "charge" }] };

  // With its two, the error step has five: more than a card has room for.
  const parser = "src/gateway-response.ts";
  const looks: [tool: string, input: Record<string, unknown>, kind: string, summary: string][] = [
    ["Read", { file_path: join(shop.worker, parser) }, "read", "고친 해석 함수 다시 읽기"],
    ["Grep", { pattern: "APPROVED", path: join(shop.worker, parser) }, "search", "남은 대문자 비교 검색"],
    ["Read", { file_path: join(shop.worker, parser), offset: 1, limit: 8 }, "read", "수정 결과 마지막 확인"],
  ];
  for (const [i, [tool, input, kind, summary]] of looks.entries()) {
    session.toolUse(tool, input, at(17 + i)); // seq 10 to 12
    batch[10 + i] = { kind, targets: [{ repo: shop.worker, path: parser }], summary, mapping: [{ flow: 0, step: "parse" }] };
  }

  const payment = "src/actions/payment.ts";
  const line = lineOf(readFileSync(join(shop.worker, payment), "utf8"), "payment declined");
  flow.debug!.causes.push({ step: "handler", line: { repo: shop.worker, path: payment, line }, name: "거절과 해석 실패를 구분하지 않음", activitySeqs: [5] });
}

/** A step that no link leads to. */
function addDetachedStep({ shop, flow }: ShopParts): void {
  const path = "src/pages/account.tsx";
  const lines = blockOf(readFileSync(join(shop.web, path), "utf8"), "export async function renewSubscription");
  flow.steps.push({ ref: "detached", node: claimedNode(shop.web, "function", `${path}#renewSubscription`, "renewSubscription", path, lines) });
}

/** Does `change` to a finished run. A failure stops the run, so nothing is left behind. */
async function after<T extends AnalysisRun>(run: T, change: (run: T) => unknown): Promise<T> {
  try {
    await change(run);
    return run;
  } catch (err) {
    await run.stop();
    throw err;
  }
}

interface StartOptions {
  /** The built screen. Without it the server has none. */
  webDir?: string;
  /** Aborting it ends a start that is under way, as a failure. */
  signal?: AbortSignal;
}

const START: Record<DemoName, (opts: StartOptions) => Promise<AnalysisRun>> = {
  normal: (opts) => runShop({ ...opts, extend: addDetails }),

  outside: runSettlement,

  parts: runParts,

  gaps: async (opts) =>
    after(await runShop({ ...opts, worktree: true, payBoundaryLine: (_send, last) => last, extend: addDetachedStep }), ({ shop }) => {
      const changed = join(shop.api, "src/orders/service.ts");
      writeFileSync(changed, readFileSync(changed, "utf8").replace("amount: 1000", "amount: 1200"));
      exampleGit(shop.api, ["commit", "-q", "-a", "-m", "raise the amount"]);
      rmSync(join(shop.api, "src/middleware/rateLimit.ts"));
      rmSync(shop.worker, { recursive: true }); // the worktree the session worked in
    }),

  fallback: async (opts) => after(await runShop({ ...opts, fix: false }), (run) => run.analyzeAgain()),

  big: (opts) => runBig({ ...opts, steps: 100 }),

  explained: runExplained,
};

/** A server with the finished analysis of the demo; `flowId` of the run is the flow to open. */
export function startDemo(name: DemoName, opts: StartOptions = {}): Promise<AnalysisRun> {
  return START[name](opts);
}

/** What `main` shows of a started demo: a line about it and the address that opens it. */
interface Shown {
  home: string;
  server: { done: Promise<void> };
  headline: string;
  /** More lines after the address. */
  notes: string[];
  /** Works once, for 10 minutes: it goes to the terminal only. */
  openUrl(): Promise<string>;
  stop(): Promise<void>;
}

async function show(name: (typeof DEMOS)[number], opts: StartOptions): Promise<Shown> {
  if (name === "sessions") {
    const scene = await startSessionsDemo(opts);
    const [headline, ...notes] = sessionsReadyLines(scene);
    return { ...scene, headline: headline!, notes };
  }
  const run = await startDemo(name, opts);
  return { home: run.home, server: run.server, headline: run.graph.flow.title, notes: [], openUrl: () => run.openUrl(run.flowId), stop: run.stop };
}

/** Stops a demo and removes its folder. A failure is told with the folder that may be left, and gives false. */
export async function stopDemo(run: Pick<AnalysisRun, "home" | "stop">): Promise<boolean> {
  try {
    await run.stop();
    return true;
  } catch (err) {
    console.error(`데모를 멈추지 못했습니다: ${(err as Error).message}`);
    console.error(`남아 있을 수 있는 임시 폴더: ${run.home}`);
    return false;
  }
}

/** Runs a demo until Ctrl+C (or SIGTERM, SIGHUP). During the start the first one waits for the start to finish, the second does not. Returns the exit code. */
export async function main(argv: string[], webDir: string): Promise<number> {
  const name = DEMOS.find((d) => d === (argv[0] ?? "normal"));
  if (name === undefined || argv.length > 1) {
    console.error(USAGE);
    return 1;
  }

  // Listened to before the first folder is made. The handlers stay: a second signal must not cut the cleanup short.
  let interrupted = false;
  const start = new AbortController();
  const signal = new Promise<void>((resolve) => {
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.on(sig, () => {
        if (interrupted) start.abort();
        interrupted = true;
        resolve();
      });
    }
  });

  let stopped = true;
  try {
    const run = await show(name, { webDir, signal: start.signal });
    try {
      if (!interrupted) {
        console.log(`데모 ${name}: ${run.headline}`);
        console.log(`화면 주소(한 번만, 10분 안에 열 수 있음): ${await run.openUrl()}`);
        for (const note of run.notes) console.log(note);
        console.log("멈추려면 Ctrl+C를 누르세요.");
        await Promise.race([signal, run.server.done]);
      }
    } finally {
      stopped = await stopDemo(run);
    }
  } catch (err) {
    // Ctrl+C also reaches git and fails the start. The handlers run only after such a synchronous call, so they get a moment.
    await setTimeout(50);
    if (!interrupted) {
      console.error(`데모를 띄우지 못했습니다: ${(err as Error).message}`);
      return 1;
    }
  }
  if (!stopped) return 1;
  console.log("데모를 멈추고 임시 폴더를 지웠습니다.");
  return 0;
}
