// The settlement of examples/shop (2-9): a flow that starts outside the code, once by a schedule and once by a message that
// no repo sends. For integration tests and the demo server, so nothing from vitest here either.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { materializeShop } from "./exampleRepos";
import { SessionBuilder } from "./sessionBuilder";
import { blockOf, claimedLink, claimedNode, lineOf, runAnalysis, type AnalysisRun, type AnalyzerFlow, type BatchActivities, type Explanations, type ShopParts } from "./shopRun";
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

/** What the explaining calls say of the settlement (2-14). The action has none. */
function settlementExplanations(repo: string): Explanations {
  const line = (path: string, needle: string): number => lineOf(readFileSync(join(repo, path), "utf8"), needle);
  const note = (path: string, needle: string, text: string) => ({ line: line(path, needle), text });
  const source = (name: string, path: string, needle: string, text: string) => ({ name, repo, path, line: line(path, needle), text });
  return {
    runNightlySettlement: {
      how: "`day`를 받지 않으면 어제 날짜로 `settleDay`를 부른다. 이 함수 자체는 계산을 하지 않는다.",
      notes: [note(JOB, "function runNightlySettlement(", "날짜를 넘기면 지난 날도 다시 정산할 수 있다")],
      sources: [source("yesterday", JOB, "function yesterday()", "오늘에서 하루를 빼 날짜만 남긴다")],
      missing: ["새벽 2시에 이 함수를 부르는 예약 설정"],
    },
    settleDay: {
      how: "그날의 거래를 장부에서 모두 읽고, 수수료를 뺀 금액을 계산해 장부에 남긴다. 거래가 없으면 아무것도 남기지 않고 끝난다.",
      notes: [
        note(SERVICE, "recordsOf(day)", "결제와 환불이 한 목록에 섞여 있다. 둘은 `type`으로 구분한다"),
        note(SERVICE, "records.length === 0", "거래가 없는 날에 0원 지급이 남지 않게 한다"),
        note(SERVICE, "savePayout(day", "같은 날짜로 다시 부르면 금액을 한 번 더 남긴다"),
      ],
      sources: [
        source("LedgerRecord", LEDGER, "export type LedgerRecord", "거래 한 건의 모양이다. `type`이 결제인지 환불인지를 알려 준다"),
        source("FEE_RATE", PAYOUT, "const FEE_RATE", "`payoutOf`가 빼는 수수료의 비율이다"),
        source("savePayout", LEDGER, "export async function savePayout", "`day`와 `amount`를 장부 서버에 보낸다"),
      ],
      missing: ["장부에 남은 금액을 읽어 실제로 지급하는 코드"],
    },
    recordsOf: { how: "장부 서버에 날짜를 넘겨 그날의 거래를 받는다. 응답이 실패인지는 확인하지 않는다.", notes: [note(LEDGER, "return (await res.json())", "받은 값의 모양을 확인하지 않고 그대로 믿는다")] },
    payoutOf: {
      how: "결제는 더하고 환불은 뺀 합계에서 수수료 비율만큼을 덜어 내고, 원 단위로 반올림한다.",
      notes: [
        note(PAYOUT, "records.reduce(", "`type`이 `refund`인 거래는 금액을 빼서 더한다"),
        note(PAYOUT, "return Math.round(", "환불이 더 많은 날에는 음수가 될 수 있다"),
      ],
      sources: [
        source("FEE_RATE", PAYOUT, "const FEE_RATE", "합계에 곱하는 수수료의 비율이다"),
        source("payoutOf", SERVICE, "payoutOf(records)", "여기서 만든 금액을 그날의 지급액으로 남긴다"),
      ],
    },
    handleSettlementRequested: { how: "메시지에 담긴 `day`로 정산을 다시 한다. 날짜가 없으면 오류를 던진다.", missing: ["재정산 요청 메시지를 보내는 코드"] },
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
  return { shop, session, flow: settlementFlow(repo, lineOf(original, ADDS)), batch, explanations: settlementExplanations(repo) };
}

/** Analyzes the session that fixes the settlement. */
export async function runSettlement(opts: { webDir?: string; signal?: AbortSignal } = {}): Promise<AnalysisRun> {
  const t = makeTestHome();
  try {
    const workspaceDir = join(t.home, "shop");
    mkdirSync(workspaceDir);
    const { session, flow, batch, explanations } = settlementParts(t, workspaceDir);
    const { sessionId } = session.write();
    return await runAnalysis({ ...opts, t, workspaceDir, sessionId, flows: [flow], batchActivities: batch, explanations });
  } catch (err) {
    t.cleanup();
    throw err;
  }
}
