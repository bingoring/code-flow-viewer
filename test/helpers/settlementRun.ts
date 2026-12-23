// The settlement of examples/shop (2-9): a flow that starts outside the code, once by a schedule and once by a message that
// no repo sends. For integration tests and the demo server, so nothing from vitest here either.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { materializeShop } from "./exampleRepos";
import { SessionBuilder } from "./sessionBuilder";
import { blockOf, claimedLink, claimedNode, lineOf, runAnalysis, type AnalysisRun, type AnalyzerFlow, type BatchActivities, type ShopParts } from "./shopRun";
import { makeTestHome, type TestHome } from "./testHome";

const JOB = "src/jobs/settlement.ts";
const SERVICE = "src/settlement/service.ts";
const LEDGER = "src/settlement/ledger.ts";
const PAYOUT = "src/settlement/payout.ts";
const ACTIONS = "src/actions/index.ts";
const HANDLER = "src/actions/settlement.ts";
const ADDS = "sum + record.amount";
const TAKES_OFF = "sum + (record.type === 'refund' ? -record.amount : record.amount)";

/** The analyzer's flow of the settlement, with its own words, and the line numbers of the files in `repo`. */
function settlementFlow(repo: string, beforeLine: number): AnalyzerFlow {
  const read = (path: string): string => readFileSync(join(repo, path), "utf8");
  const at = (path: string, needle: string) => ({ repo, path, line: lineOf(read(path), needle) });
  const fn = (path: string, name: string) =>
    claimedNode(repo, "function", `${path}#${name}`, name, path, blockOf(read(path), `function ${name}(`));
  const ledger = (name: string) => ({ ...fn(LEDGER, name), kind: "external_call" as const, locator: `${LEDGER}#${name}@http:ledger.example.com` });
  const note = (path: string, needle: string, text: string) => ({ line: lineOf(read(path), needle), text });
  const actionLine = at(ACTIONS, "export const actions").line;

  return {
    title: "하루치 결제 정산",
    sessionTaskIndex: 1,
    steps: [
      { ref: "nightly", node: { ...fn(JOB, "runNightlySettlement"), inputs: ["day"], role: "어제 하루의 정산을 시작한다", notes: [note(JOB, "function runNightlySettlement(", "날짜가 없으면 어제 것을 정산한다")] } },
      { ref: "settle", node: { ...fn(SERVICE, "settleDay"), inputs: ["day"], role: "하루치 거래로 지급할 금액을 확정한다", notes: [note(SERVICE, "records.length === 0", "거래가 없는 날은 지급 기록을 남기지 않는다")] } },
      { ref: "records", node: { ...ledger("recordsOf"), inputs: ["day"], outputs: ["LedgerRecord[]"], role: "그날의 결제와 환불을 장부에서 가져온다" } },
      { ref: "payout", node: { ...fn(PAYOUT, "payoutOf"), inputs: ["records"], outputs: ["amount"], role: "수수료를 뺀 지급액을 정한다" }, isError: true },
      { ref: "save", node: { ...ledger("savePayout"), inputs: ["day", "amount"], role: "지급할 금액을 장부에 남긴다" } },
      { ref: "action", node: { ...claimedNode(repo, "queue_action", "action:settlementRequested", "action settlementRequested", ACTIONS, [actionLine, actionLine]), inputs: ["message.day"] } },
      { ref: "handler", node: { ...fn(HANDLER, "handleSettlementRequested"), inputs: ["message.day"], role: "요청받은 날짜를 다시 정산한다" } },
    ],
    links: [
      { ...claimedLink("nightly", "settle", "call", [at(JOB, "settleDay(day)")]), why: "정산 방법은 재정산과 같다" },
      { ...claimedLink("settle", "records", "call", [at(SERVICE, "recordsOf(day)")]), why: "정산할 거래를 먼저 모은다" },
      { ...claimedLink("settle", "payout", "call", [at(SERVICE, "payoutOf(records)")]), why: "거래 합계에서 수수료를 뺀다" },
      { ...claimedLink("settle", "save", "call", [at(SERVICE, "savePayout(day")]), why: "지급은 장부를 보고 이뤄진다" },
      claimedLink("action", "handler", "register", []),
      { ...claimedLink("handler", "settle", "call", [at(HANDLER, "settleDay(message.day)")]), why: "밤에 도는 정산과 같은 일을 한다" },
    ],
    entries: [
      { step: "nightly", basis: "session_activity", basisActivitySeq: 1, trigger: { kind: "schedule", name: "매일 새벽 예약 실행", line: at(JOB, "Runs once a night") } },
      { step: "action", basis: "none", trigger: { kind: "event", name: "재정산 요청 메시지" } },
    ],
    debug: {
      symptom: { source: "사용자", errorType: "금액 불일치", message: "환불이 있는 날의 지급액이 실제보다 크다", activitySeq: 1 },
      errorStep: "payout",
      causes: [{ step: "payout", line: { repo, path: PAYOUT, beforeLine }, name: "환불을 매출에 더함", activitySeqs: [5] }],
    },
  };
}

/** The shop repos in workspaceDir with the session's fix of the payout, and the parts of the analysis of that session. */
export function settlementParts(t: TestHome, workspaceDir: string): ShopParts {
  const shop = materializeShop(workspaceDir, t.env);
  const repo = shop.worker;
  const file = (path: string): string => join(repo, path);
  const original = readFileSync(file(PAYOUT), "utf8");
  writeFileSync(file(PAYOUT), original.replace(ADDS, TAKES_OFF)); // stays uncommitted

  const session = new SessionBuilder({ home: t.home, cwd: repo });
  session.user("환불이 있는 날은 정산 금액이 실제보다 크게 나와요. 원인을 찾아서 고쳐 줘");
  session.toolUse("Read", { file_path: file(JOB) }); // seq 1
  session.toolUse("Grep", { pattern: "runNightlySettlement", path: workspaceDir }); // seq 2
  session.toolUse("Read", { file_path: file(SERVICE) }); // seq 3
  session.toolUse("Read", { file_path: file(PAYOUT) }); // seq 4
  session.toolUse("Edit", { file_path: file(PAYOUT), old_string: ADDS, new_string: TAKES_OFF }, { timestamp: "2026-01-01T00:10:00.000Z", resultTimestamp: "2026-01-01T00:10:01.000Z" }); // seq 5
  session.delta({ path: file(PAYOUT), version: 1, backupFileName: "payout000001@v1", backupTime: "2026-01-01T00:10:00.500Z" });
  session.backupFile("payout000001@v1", original);
  session.assistant("payoutOf added the refunds to the sales; it takes them off now.");

  const read = (path: string, step: string, summary: string) => ({ kind: "read", targets: [{ repo, path }], summary, mapping: [{ flow: 0, step }] });
  const batch: BatchActivities = {
    1: read(JOB, "nightly", "밤마다 도는 정산 작업 읽기"),
    2: { kind: "search", targets: [], summary: "정산 작업을 부르는 곳을 찾았으나 없음", mapping: [{ flow: 0, step: null }] },
    3: read(SERVICE, "settle", "하루치 정산 읽기"),
    4: read(PAYOUT, "payout", "지급액 계산 읽기"),
    5: { ...read(PAYOUT, "payout", "환불을 매출에서 빼도록 수정"), kind: "edit" },
  };
  return { shop, session, flow: settlementFlow(repo, lineOf(original, ADDS)), batch };
}

/** Analyzes the session that fixes the settlement. */
export async function runSettlement(opts: { webDir?: string; signal?: AbortSignal } = {}): Promise<AnalysisRun> {
  const t = makeTestHome();
  try {
    const workspaceDir = join(t.home, "shop");
    mkdirSync(workspaceDir);
    const { session, flow, batch } = settlementParts(t, workspaceDir);
    const { sessionId } = session.write();
    return await runAnalysis({ ...opts, t, workspaceDir, sessionId, flows: [flow], batchActivities: batch });
  } catch (err) {
    t.cleanup();
    throw err;
  }
}
