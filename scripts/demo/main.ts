// Dev-only demo server (R171): runs the server on example repos in a temporary home, with the fake claude and a finished
// analysis, so that the flow screen can be looked at in a browser. Nothing of the real home is read or written.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { runBig } from "../../test/helpers/bigFlow";
import { exampleGit } from "../../test/helpers/exampleRepos";
import { blockOf, claimedNode, lineOf, runShop, type AnalysisRun, type ShopParts } from "../../test/helpers/shopRun";

const DEMOS = ["normal", "gaps", "fallback", "big"] as const;
export type DemoName = (typeof DEMOS)[number];
export const USAGE = `사용법: pnpm demo [${DEMOS.join("|")}]  (기본 normal)`;

/** Input and output values by step: the shop's flow has none. */
const VALUES: Record<string, [inputs: string[], outputs: string[]]> = {
  screen: [["orderId"], ["orderId"]],
  sendWeb: [["id"], ["id"]],
  epPay: [["params.id", "headers.authorization"], ["202 status"]],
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

/** Times after the session's edit (00:10:01), so that the activities added here get the sequence numbers after its three. */
const at = (minute: number) => ({ timestamp: `2026-01-01T00:${minute}:00.000Z`, resultTimestamp: `2026-01-01T00:${minute}:01.000Z` });

/** Everything the screen can show of a flow that went well: values, every kind of timeline entry and a cause on another step. */
function addDetails({ shop, session, flow, batch }: ShopParts): void {
  for (const step of flow.steps) {
    if (step.node) [step.node.inputs, step.node.outputs] = VALUES[step.ref]!;
  }

  // None of these names gateway-response.ts: a shell command that does would make the edit before it uncertain (2-2 R72).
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

const START: Record<DemoName, (webDir?: string) => Promise<AnalysisRun>> = {
  normal: (webDir) => runShop({ webDir, extend: addDetails }),

  gaps: async (webDir) =>
    after(await runShop({ webDir, worktree: true, payBoundaryLine: (_send, last) => last, extend: addDetachedStep }), ({ shop }) => {
      const changed = join(shop.api, "src/orders/service.ts");
      writeFileSync(changed, readFileSync(changed, "utf8").replace("amount: 1000", "amount: 1200"));
      exampleGit(shop.api, ["commit", "-q", "-a", "-m", "raise the amount"]);
      rmSync(join(shop.api, "src/middleware/rateLimit.ts"));
      rmSync(shop.worker, { recursive: true }); // the worktree the session worked in
    }),

  fallback: async (webDir) => after(await runShop({ webDir, fix: false }), (run) => run.analyzeAgain()),

  big: (webDir) => runBig({ steps: 100, webDir }),
};

/** A server with the finished analysis of the demo; `flowId` of the run is the flow to open. Without webDir it has no screen. */
export function startDemo(name: DemoName, webDir?: string): Promise<AnalysisRun> {
  return START[name](webDir);
}

/** Runs a demo until Ctrl+C (or SIGTERM, SIGHUP). Returns the exit code. */
export async function main(argv: string[], webDir: string): Promise<number> {
  const name = DEMOS.find((d) => d === (argv[0] ?? "normal"));
  if (name === undefined || argv.length > 1) {
    console.error(USAGE);
    return 1;
  }

  // Listened to before the first folder is made. The handlers stay: a second signal must not cut the cleanup short.
  let interrupted = false;
  const signal = new Promise<void>((resolve) => {
    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
      process.on(sig, () => {
        interrupted = true;
        resolve();
      });
    }
  });

  try {
    const run = await startDemo(name, webDir);
    try {
      if (!interrupted) {
        console.log(`데모 ${name}: ${run.graph.flow.title}`);
        console.log(`화면 주소(한 번만, 10분 안에 열 수 있음): ${await run.openUrl(run.flowId)}`);
        console.log("멈추려면 Ctrl+C를 누르세요.");
        await Promise.race([signal, run.server.done]);
      }
    } finally {
      await run.stop();
    }
  } catch (err) {
    // Ctrl+C also reaches git and fails the start. The handlers run only after such a synchronous call, so they get a moment.
    await setTimeout(50);
    if (!interrupted) {
      console.error(`데모를 띄우지 못했습니다: ${(err as Error).message}`);
      return 1;
    }
  }
  console.log("데모를 멈추고 임시 폴더를 지웠습니다.");
  return 0;
}
