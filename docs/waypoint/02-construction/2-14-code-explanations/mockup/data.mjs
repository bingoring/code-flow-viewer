// The mock flow, in the shape the server answers with, and what the explain calls of 2-14 would add to it.
import { CODE } from "./code.mjs";

export const Q = new URLSearchParams(location.search);
const linesOf = (repo, path) => CODE[`${repo}:${path}`].split("\n").slice(0, -1);
const lineOf = (repo, path, needle) => linesOf(repo, path).findIndex((l) => l.includes(needle)) + 1;
const ok = { confirmed: true };
const JOB_REPO = "example-worker";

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
  entry(6, "other", null),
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
  view: { kind: "ok", value: { activities: summaries.map(([seq]) => ({ seq, at: `2026-01-01T10:0${seq}:00.000Z`, actor: { kind: "main" }, toolName: seq === 3 ? "Edit" : "Read", inputPreview: "{}", result: "ok" })), edits: [] } },
};

/** What the explain call wrote for a step: how it works, what single lines do, code elsewhere that it uses, and what was not found. */
const note = (needle, text) => ({ line: lineOf("example-api", SERVICE, needle), text });
const source = (name, repoKey, path, needle, text, stepId = null) => ({ name, repoKey, path, line: lineOf(repoKey, path, needle), text, stepId });
export const EXPLAINED = {
  11: {
    how: "저장해 둔 상품과 비중을 읽고, 이 사용자가 살 수 있는 상품만 남겨 비중대로 섞는다. 새로 나온 상품이 있으면 하나를 맨 앞에 두고, 앞에서부터 `count`개를 돌려준다.",
    notes: [
      note("await picksCache.read()", "DB를 읽지 않고 캐시에 저장해 둔 값을 꺼낸다. `weights`는 예약 작업이 한 시간마다 새로 저장한다."),
      note("const weightOf = new Map", "상품 번호로 비중을 찾는 표다. 아래에서 순서를 정할 때 쓴다."),
      note("const pinned = new Set", "나온 지 사흘이 안 된 상품의 번호다. 맨 앞에 둘 상품을 고를 때 쓴다."),
      note("= orderByWeight(", "비중을 모르는 상품은 0으로 보아 맨 뒤로 보낸다."),
      note("const first =", "새 상품 가운데 섞은 순서에서 가장 앞선 하나만 고른다."),
      note("url: trackedUrl(", "상품 화면의 주소가 아니라 `/click/…`을 거쳐 가는 주소다. 이름으로 보아 클릭을 기록하려는 것이고, 누른 화면(`home`)도 담는다."),
    ],
    sources: [
      source("picksCache.read", "example-api", "src/picks/cache.ts", "async read()", "캐시의 `products:on-sale`과 `picks:weights`를 함께 읽는다. 비어 있으면 빈 목록이다."),
      source("toWeights", "example-worker", RECOMMEND, "function toWeights", "`weights`의 값을 정하는 곳이다. 비중은 최근 이레 동안 팔린 수에 1을 더한 값이고, 나온 지 사흘이 안 된 상품에 `pinned`를 붙인다.", 4),
      source("trackedUrl", "example-api", "src/picks/links.ts", "function trackedUrl", "화면 이름, 상품 번호, 사용자 번호로 `/click/…` 주소를 만든다."),
      source("PickList", "example-web", "src/components/pick-list.tsx", "function PickList", "여기서 만든 `url`을 쓰는 곳이다. 상품 이름에 거는 링크의 주소가 된다."),
    ],
    missing: ["`products:on-sale`을 저장하는 코드", "`/click/…` 주소를 받는 서버"],
  },
  13: {
    how: "상품마다 난수를 하나씩 뽑되, 비중이 클수록 큰 값이 나오기 쉽게 바꾼다. 그 값이 큰 순서로 세우므로 비중이 큰 상품이 앞에 올 가능성이 높고, 부를 때마다 순서는 달라진다.",
    notes: [
      note("Math.random() **", "0과 1 사이의 난수를 (1 ÷ 비중)번 거듭제곱한다. 난수가 0.5라면 비중 1은 0.5, 비중 4는 약 0.84가 된다."),
      note(".sort((a, b)", "값이 큰 것부터 세운다. 비중 4인 상품이 비중 1인 상품보다 앞에 올 확률은 80%다."),
      note(".map(({ item })", "순서를 정하는 데만 쓴 값을 버리고 상품만 남긴다."),
    ],
    sources: [],
    missing: [],
  },
};
if (Q.get("state") !== "none") for (const s of steps) if (EXPLAINED[s.id]) s.node.explained = EXPLAINED[s.id];
