// The mock flow, in the shape the server answers with. ?same=1: the job lives in the repo of the endpoint. ?other=1: the page is the main path.
import { CODE } from "./code.mjs";

export const Q = new URLSearchParams(location.search);
const linesOf = (repo, path) => CODE[`${repo}:${path}`].split("\n").slice(0, -1);
const lineOf = (repo, path, needle) => linesOf(repo, path).findIndex((l) => l.includes(needle)) + 1;
const ok = { confirmed: true };
const JOB_REPO = Q.has("same") ? "example-api" : "example-worker";
if (Q.has("same")) for (const p of ["src/jobs/recommend.ts", "src/products/repo.ts"]) CODE[`example-api:${p}`] = CODE[`example-worker:${p}`];
if (Q.has("same")) CODE["example-api:src/picks/cache.ts"] = CODE["example-worker:src/picks/cache.ts"];

const steps = [];
/** `from` and `to`: text in the first and the last line. */
function step(id, repo, kind, name, path, from, to, more = {}) {
  const lines = linesOf(repo, path);
  const lineStart = lineOf(repo, path, from);
  const end = to === undefined ? lines.findIndex((l, i) => i >= lineStart - 1 && /^[})]/.test(l)) + 1 : lineOf(repo, path, to);
  const { child = null, seen = false, ...texts } = more;
  steps.push({
    id, ref: `s${id}`, group: null, child, isError: false, sessionSeen: seen,
    node: { key: `${repo}#${id}`, repoKey: repo, kind, locator: `${path}#${name}`, name, path, lineStart, lineEnd: end, registrationEnd: null, inputs: [], outputs: [], role: null, notes: [], verdict: ok, ...texts },
  });
}
const links = [];
function link(fromStepId, toStepId, kind, at, why = null) {
  const evidence = at && { repoKey: at[0], path: at[1], line: lineOf(...at) };
  links.push({ fromStepId, toStepId, kind, evidence, claimed: evidence, linkKey: null, why, verdict: ok });
}

const RECOMMEND = "src/jobs/recommend.ts", SERVICE = "src/picks/service.ts";
step(1, JOB_REPO, "function", "refreshPicks", RECOMMEND, "function refreshPicks", undefined, { seen: true, role: "상품마다 추천에 쓸 비중을 다시 정한다" });
step(2, JOB_REPO, "db_query", "findOnSale", "src/products/repo.ts", "function findOnSale");
step(3, JOB_REPO, "db_query", "countSold", "src/products/repo.ts", "function countSold");
step(4, JOB_REPO, "function", "toWeights", RECOMMEND, "function toWeights", undefined, { seen: true });
step(5, JOB_REPO, "external_call", "saveWeights", "src/picks/cache.ts", "function saveWeights");
step(6, "example-web", "screen", "HomePage", "src/pages/home.tsx", "function HomePage");
step(7, "example-web", "function", "loadPicks", "src/api/picks.ts", "function loadPicks");
step(8, "example-web", "send", "GET /picks", "src/api/picks.ts", "fetch(", "fetch(");
step(9, "example-api", "endpoint", "GET /picks", "src/routes/picks.ts", "picks.get(", undefined);
step(10, "example-api", "filter", "requireUser", "src/middleware/auth.ts", "function requireUser");
step(11, "example-api", "function", "pickProducts", SERVICE, "function pickProducts", undefined, { seen: true, role: "판매 비중대로 추천 상품을 뽑는다" });
step(12, "example-api", "function", "isAvailable", SERVICE, "function isAvailable");
step(13, "example-api", "function", "orderByWeight", SERVICE, "function orderByWeight", undefined, { seen: true, role: "비중이 큰 상품일수록 앞에 오게 섞는다" });

link(1, 2, "call", [JOB_REPO, RECOMMEND, "await findOnSale("]);
link(1, 3, "call", [JOB_REPO, RECOMMEND, "await countSold("]);
link(1, 4, "call", [JOB_REPO, RECOMMEND, "= toWeights("]);
link(1, 5, "call", [JOB_REPO, RECOMMEND, "await saveWeights("]);
link(6, 7, "call", ["example-web", "src/pages/home.tsx", "usePromise(loadPicks)"]);
link(7, 8, "contain", null);
link(8, 9, "boundary", ["example-web", "src/api/picks.ts", "fetch("]);
link(9, 10, "register", ["example-api", "src/routes/picks.ts", "picks.get("]);
link(9, 11, "call", ["example-api", "src/routes/picks.ts", "await pickProducts("]);
link(11, 12, "call", ["example-api", SERVICE, "isAvailable(p, user)"], "살 수 없는 상품을 먼저 뺀다");
link(11, 13, "call", ["example-api", SERVICE, "= orderByWeight("], "보여 줄 순서를 비중대로 정한다");

const entry = (stepId, role, trigger) => ({ stepId, role, basis: "session_activity", basisActivitySeq: 1, basisVerdict: "accepted", trigger });
const entries = [
  entry(1, "other", { kind: "schedule", name: "1시간마다 예약 실행", line: { repoKey: JOB_REPO, path: RECOMMEND, line: lineOf(JOB_REPO, RECOMMEND, "Runs once an hour") } }),
  entry(6, Q.has("other") ? "main" : "other", null),
];
const summaries = [[1, "추천 갱신 작업 읽기", 1], [2, "추천 상품 뽑는 함수 읽기", 11], [3, "비중 계산 고치기", 4], [4, "순서 정하는 함수 읽기", 13]];
const flow = {
  id: 1, runId: "run", sessionId: "session", title: "추천 상품의 비중 계산과 노출", sessionTaskIndex: 1, status: "latest", codeBasis: "current", debug: null,
  steps, links, entries, activities: summaries.map(([seq, summary, stepId]) => ({ seq, kind: seq === 3 ? "edit" : "read", summary, stepId, verdict: "match" })),
};
const repos = ["example-worker", "example-web", "example-api"].map((repoKey) => ({ repoKey, displayName: repoKey }));
export const DATA = {
  graph: { flow, verdicts: {} },
  run: { kind: "ok", value: { analysis: { warnings: [], codeState: { basis: "current", repos } } } },
  status: { kind: "ok", value: { comparedWithDefault: false, files: [...new Set(steps.map((s) => `${s.node.repoKey}:${s.node.path}`))].map((k) => ({ repoKey: k.split(":")[0], path: k.split(":")[1], state: "same" })) } },
  view: { kind: "ok", value: { activities: summaries.map(([seq]) => ({ seq, at: `2026-01-01T10:0${seq}:00.000Z`, actor: { kind: "main" }, toolName: seq === 3 ? "Edit" : "Read", inputPreview: "{}", result: "ok" })), fileEdits: [], hiddenEdits: 0 } },
};
