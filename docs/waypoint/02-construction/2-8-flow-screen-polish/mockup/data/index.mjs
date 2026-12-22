// Mock data: what the demo server answers for examples/shop, plus the claims that stage 5 and 6 would add (role, why, notes, trigger).
import flowA from "./flow.json";
import viewA from "./session-view.json";
import statusA from "./code-status.json";
import codeA from "./code.json";
import runA from "./run.json";
import { SETTLE } from "./settle.mjs";

const repoKey = (name) => runA.analysis.codeState.repos.find((r) => r.displayName === name).repoKey;
const WEB = repoKey("example-web"), API = repoKey("example-api"), WORKER = repoKey("example-worker");

/** Request 5: at most 40 characters each. role: of a step. why: of a link. notes: at most 2 lines of a step. */
const claimsA = {
  roles: {
    1: "주문을 확인하고 결제를 시작하는 화면",
    2: "주문 번호로 결제 API를 부른다",
    3: "결제 요청을 받아 접수만 하고 바로 답한다",
    5: "로그인한 사용자만 통과시킨다",
    6: "같은 IP가 너무 자주 부르는 것을 막는다",
    7: "관리자만 통과시킨다",
    8: "결제할 주문과 금액을 워커에 넘긴다",
    9: "결제 요청 메시지를 큐에 넣는다",
    10: "결제 요청 메시지를 처리 함수에 잇는다",
    11: "주문 하나의 결제를 승인받는다",
    12: "결제 회사에 승인을 요청한다",
    13: "결제 회사의 응답을 승인 여부로 바꾼다",
  },
  why: {
    "1-2": "버튼을 누르면 결제가 시작된다",
    "3-5": "로그인 확인",
    "3-6": "요청 횟수 제한",
    "3-7": "관리자 확인",
    "3-8": "결제는 오래 걸려 워커에 맡긴다",
    "11-12": "실제 승인은 결제 회사가 한다",
    "12-13": "회사마다 다른 상태 값을 하나로 맞춘다",
  },
  notes: { 11: [{ line: 7, text: "거절되면 오류를 던져 처리를 멈춘다" }], 13: [{ line: 3, text: "승인 여부는 status 값으로만 정한다" }] },
};

const ok = (value) => ({ kind: "ok", value });
const yes = { confirmed: true };
const JOB = "src/jobs/settle.ts";
const node = (id, repo, kind, name, path, lineStart, lineEnd, inputs, outputs) => ({
  id, isError: false, child: null, group: null, sessionSeen: true,
  node: { key: `n${id}`, repoKey: repo, kind, locator: name, name, path, lineStart, lineEnd, registrationEnd: null, inputs, outputs, verdict: yes },
});
const link = (from, to, kind, path, line) => { const at = path ? { repoKey: WORKER, path, line } : null; return { fromStepId: from, toStepId: to, kind, evidence: at, claimed: at, linkKey: null, verdict: yes }; };

/** Request 6: the trigger is drawn as a card of a lane of its own, but it is not a step of the flow. */
export const TRIGGER_ID = 100;
export const OUTSIDE = "outside";
const flowB = {
  flow: {
    ...flowA.flow, id: 2, title: "하루치 결제 정산", debug: null,
    steps: [
      node(TRIGGER_ID, OUTSIDE, "cron", "매일 새벽 예약 실행", "", 1, 1, [], []),
      node(1, WORKER, "function", "settleDailyPayments", JOB, 9, 23, ["event.date"], ["date", "total"]),
      node(2, WORKER, "db_query", "orders.findPaidOn", "src/db/orders.ts", 12, 18, ["date", "limit"], ["Order[]"]),
      node(3, WORKER, "external_call", "PaymentGateway.capture", "src/gateway.ts", 14, 22, ["orderId", "amount"], ["approved"]),
      node(4, WORKER, "send", "send action settlementFinished", JOB, 22, 22, ["date", "total"], ["action", "date", "total"]),
      node(5, API, "queue_action", "action settlementFinished", "src/queue/actions.ts", 5, 9, ["message"], []),
    ],
    links: [link(TRIGGER_ID, 1, "call"), link(1, 2, "call", JOB, 11), link(1, 3, "call", JOB, 17), link(1, 4, "contain"), link(4, 5, "boundary", JOB, 22)],
    entries: [{ stepId: TRIGGER_ID, role: "main", basis: "none", basisActivitySeq: null, basisVerdict: null }],
    activities: [
      { seq: 1, kind: "read", summary: "정산 작업 코드 읽기", stepId: 1, verdict: "match", basis: null },
      { seq: 2, kind: "search", summary: "예약 등록 코드를 찾았으나 없음", stepId: null, verdict: null, basis: null },
      { seq: 3, kind: "edit", summary: "빈 날의 정산을 건너뛰게 수정", stepId: 1, verdict: "guess", basis: null },
    ],
  },
};
const claimsB = {
  roles: { 1: "어제 결제된 주문을 모아 매입을 확정한다", 2: "그날 결제된 주문을 읽는다", 3: "승인된 결제의 매입을 확정한다", 4: "정산이 끝났다고 알린다" },
  why: { "1-2": "확정할 주문을 먼저 모은다", "1-3": "승인만 된 돈은 아직 받은 것이 아니다", "1-4": "정산 합계를 백엔드에 알린다" },
  notes: { 1: [{ line: 10, text: "날짜가 없으면 어제 것을 정산한다" }, { line: 18, text: "승인되지 않은 주문은 합계에서 뺀다" }] },
  trigger: { kind: "schedule", name: "매일 새벽 예약 실행", stepId: 1, basis: { repoKey: WORKER, path: JOB, line: 8 } },
};
const lines = SETTLE.trimEnd().split("\n");
const codeB = { [`${WORKER}:${JOB}`]: { content: "analyzed", path: JOB, from: 1, totalLines: lines.length, lines, cutLines: false } };

export const FLOWS = {
  a: { graph: flowA, view: ok(viewA), status: ok(statusA), run: ok(runA), code: codeA, claims: claimsA },
  b: {
    graph: flowB, run: ok(runA), code: codeB, claims: claimsB,
    view: ok({ ...viewA, edits: [], activities: [] }),
    status: ok({ ...statusA, files: [WORKER, API].flatMap((repo) => flowB.flow.steps.filter((s) => s.node.repoKey === repo).map((s) => ({ repoKey: repo, path: s.node.path, state: "same" }))) }),
  },
};
export const REPOS = { WEB, API, WORKER };
