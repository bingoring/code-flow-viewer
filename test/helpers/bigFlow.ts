// A flow of a chosen size over three small repos, to look at and to time a big flow (R169). The code is generated, so
// every function, call and registration the flow names is really there and the verifier confirms all of it but WRONG_EVIDENCE.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeGitRepo } from "./exampleRepos";
import { SessionBuilder } from "./sessionBuilder";
import { blockOf, claimedLink, claimedNode, lineOf, runAnalysis, type AnalysisRun, type AnalyzerFlow, type BatchActivities } from "./shopRun";
import { makeTestHome } from "./testHome";

/** One screen sends a request per topic. Each runs through filters and functions of the api, a queue, and an action and functions of the worker. */
const TOPICS = ["order", "refund", "coupon", "delivery"];
const FILTERS = ["Auth", "Limit", "Audit"];
/** The screen, and per topic: the request, the endpoint, the filter group with its filters, the queue message and the action. */
const FIXED_STEPS = 1 + TOPICS.length * (5 + FILTERS.length);
/** Chains of functions: one in the api and one in the worker per topic. */
const CHAINS = TOPICS.length * 2;

/**
 * Links that stay unconfirmed, because the analyzer names the first line of the file as their evidence: two inside each
 * repo, one from the screen to the api and one from the api to the worker. A smaller flow lacks the functions of some.
 */
const WRONG_EVIDENCE = new Set([
  "screen>refundRequest",
  "screen>deliveryRequest",
  "couponRequest>couponEndpoint",
  "orderApi2>orderApi3",
  "couponApi4>couponApi5",
  "deliveryMessage>deliveryAction",
  "orderWork4>orderWork5",
  "refundWork2>refundWork3",
]);

const HEAD = "// Example only: read, never run.";
const PAGE = "src/pages/desk.tsx";
const ACTIONS = "src/actions.ts";

/** The names and files of one topic. */
interface Topic {
  name: string;
  sender: string;
  filters: string[];
  apiFns: string[];
  workFns: string[];
  routeFile: string;
  filterFile: string;
  stepFile: string;
}

function topicsOf(steps: number): Topic[] {
  const functions = steps - FIXED_STEPS;
  if (functions < CHAINS) throw new Error(`a big flow has at least ${FIXED_STEPS + CHAINS} steps`);
  const chain = (prefix: string, index: number): string[] =>
    Array.from({ length: Math.floor(functions / CHAINS) + (index < functions % CHAINS ? 1 : 0) }, (_, i) => `${prefix}${i + 1}`);
  return TOPICS.map((name, i) => ({
    name,
    sender: `send${name[0]!.toUpperCase()}${name.slice(1)}`,
    filters: FILTERS.map((f) => `${name}${f}`),
    apiFns: chain(`${name}Api`, i * 2),
    workFns: chain(`${name}Work`, i * 2 + 1),
    routeFile: `src/routes/${name}.ts`,
    filterFile: `src/filters/${name}.ts`,
    stepFile: `src/${name}/steps.ts`,
  }));
}

const file = (lines: string[]): string => [HEAD, ...lines, ""].join("\n");

/** Functions that each call the next one; the last one ends with `end`. */
const chainFile = (fns: string[], end: string): string =>
  file(fns.flatMap((fn, i) => ["", `export async function ${fn}(input: Input): Promise<void> {`, `  ${fns[i + 1] ? `await ${fns[i + 1]}(input);` : end}`, "}"]));

interface Code {
  web: Record<string, string>;
  api: Record<string, string>;
  worker: Record<string, string>;
}

function codeOf(topics: Topic[]): Code {
  const requests = topics.flatMap((t) => [
    `async function ${t.sender}(id: string, amount: number): Promise<void> {`,
    `  await fetch('/${t.name}/run', { method: 'POST', body: JSON.stringify({ id, amount }) });`,
    "}",
    "",
  ]);
  const buttons = topics.map((t) => `      <button onClick={() => ${t.sender}(id, 500)}>${t.name}</button>`);
  const code: Code = {
    web: { [PAGE]: file([...requests, "export default function DeskPage({ id }: { id: string }) {", "  return (", "    <main>", ...buttons, "    </main>", "  );", "}"]) },
    api: {},
    worker: {
      [ACTIONS]: file([...topics.map((t) => `import { ${t.workFns[0]} } from './${t.name}/steps';`), "", "export const actions = {", ...topics.map((t) => `  ${t.name}Requested: ${t.workFns[0]},`), "};"]),
    },
  };
  for (const t of topics) {
    code.api[t.routeFile] = file([
      `import { ${t.filters.join(", ")} } from '../filters/${t.name}';`,
      `import { ${t.apiFns[0]} } from '../${t.name}/steps';`,
      "",
      `router.post('/${t.name}/run', ${t.filters.join(", ")}, async (req, res) => {`,
      `  await ${t.apiFns[0]}(req.body);`,
      "  res.status(202).end();",
      "});",
    ]);
    code.api[t.filterFile] = file(t.filters.flatMap((f) => ["", `export function ${f}(req: Request, res: Response, next: () => void): void {`, "  next();", "}"]));
    code.api[t.stepFile] = chainFile(t.apiFns, `await queue.send({ action: '${t.name}Requested', ...input });`);
    code.worker[t.stepFile] = chainFile(t.workFns, "if (!input.amount) throw new Error('amount is missing');");
  }
  return code;
}

interface Repos {
  web: string;
  api: string;
  worker: string;
}

/** The analyzer's flow over that code. `beforeLine` is the line of the session's edit before it. */
function flowOf(topics: Topic[], code: Code, repos: Repos, beforeLine: number): AnalyzerFlow {
  const { web, api, worker } = repos;
  const page = code.web[PAGE]!;
  const actions = code.worker[ACTIONS]!;
  const steps: AnalyzerFlow["steps"] = [{ ref: "screen", node: claimedNode(web, "screen", "screen:/desk", "Desk page", PAGE, blockOf(page, "export default function DeskPage")) }];
  const links: AnalyzerFlow["links"] = [];

  /** The functions of a chain, each called by the one before it. */
  const addChain = (repo: string, path: string, text: string, fns: string[]): void => {
    for (const [i, fn] of fns.entries()) {
      steps.push({ ref: fn, node: claimedNode(repo, "function", `${path}#${fn}`, fn, path, blockOf(text, `function ${fn}(`)) });
      if (i > 0) links.push(claimedLink(fns[i - 1]!, fn, "call", [{ repo, path, line: lineOf(text, `await ${fn}(`) }]));
    }
  };

  for (const t of topics) {
    const [request, endpoint, group, message, action] = ["Request", "Endpoint", "Filters", "Message", "Action"].map((part) => `${t.name}${part}`) as [string, string, string, string, string];
    const route = code.api[t.routeFile]!;
    const filters = code.api[t.filterFile]!;
    const apiCode = code.api[t.stepFile]!;
    const address = `POST /${t.name}/run`;
    const queued = `${t.name}Requested`;
    const routeLine = lineOf(route, "router.post(");
    const requestLine = lineOf(page, `fetch('/${t.name}/run'`);
    const messageLine = lineOf(apiCode, "queue.send(");
    const actionLine = lineOf(actions, `${queued}:`);
    const lastApiFn = t.apiFns.at(-1)!;

    steps.push(
      { ref: request, node: claimedNode(web, "send", `send:http:${address}@${PAGE}#${t.sender}`, address, PAGE, blockOf(page, `function ${t.sender}(`)) },
      { ref: endpoint, node: claimedNode(api, "endpoint", address, address, t.routeFile, blockOf(route, "router.post(", "});")) },
      { ref: group, group: { name: "필터", ownerRef: endpoint } },
      ...t.filters.map((f, order) => ({
        ref: f,
        node: claimedNode(api, "filter", `${t.filterFile}#${f}`, f, t.filterFile, blockOf(filters, `function ${f}(`)),
        child: { groupRef: group, order },
      })),
    );
    addChain(api, t.stepFile, apiCode, t.apiFns);
    steps.push(
      { ref: message, node: claimedNode(api, "send", `send:action:${queued}@${t.stepFile}#${lastApiFn}`, queued, t.stepFile, [messageLine, messageLine]) },
      { ref: action, node: claimedNode(worker, "queue_action", `action:${queued}`, queued, ACTIONS, [actionLine, actionLine]) },
    );
    addChain(worker, t.stepFile, code.worker[t.stepFile]!, t.workFns);

    links.push(
      claimedLink("screen", request, "call", [{ repo: web, path: PAGE, line: lineOf(page, `=> ${t.sender}(`) }]),
      claimedLink(request, endpoint, "boundary", [{ repo: web, path: PAGE, line: requestLine }], { type: "http", value: address }),
      ...t.filters.map((f) => claimedLink(endpoint, f, "register", [{ repo: api, path: t.routeFile, line: routeLine }])),
      claimedLink(endpoint, t.apiFns[0]!, "call", [{ repo: api, path: t.routeFile, line: lineOf(route, `await ${t.apiFns[0]}(`) }]),
      claimedLink(lastApiFn, message, "contain", []),
      claimedLink(message, action, "boundary", [{ repo: api, path: t.stepFile, line: messageLine }], { type: "action", value: queued }),
      claimedLink(action, t.workFns[0]!, "register", []),
    );
  }

  for (const l of links) if (WRONG_EVIDENCE.has(`${l.from}>${l.to}`)) l.evidence[0]!.line = 1;

  const errorStep = topics[0]!.workFns.at(-1)!;
  steps.find((s) => s.ref === errorStep)!.isError = true;
  return {
    title: `단계 ${steps.length}개 흐름`,
    sessionTaskIndex: 1,
    steps,
    links,
    entries: [{ step: "screen", basis: "error_request" }],
    debug: {
      symptom: { source: "errtrack", errorType: "AmountError", message: "amount is missing", count: 4, requestPath: `/${topics[0]!.name}/run` },
      errorStep,
      causes: [{ step: `${topics[0]!.name}Request`, line: { repo: web, path: PAGE, beforeLine }, name: "주문 요청에 금액이 없음", activitySeqs: [7] }],
    },
  };
}

/** Builds three repos, a session in the first one (six reads and an edit) and a flow of `steps` steps, groups included, and analyzes it. */
export async function runBig(opts: { steps: number; webDir?: string; signal?: AbortSignal }): Promise<AnalysisRun> {
  const topics = topicsOf(opts.steps);
  const code = codeOf(topics);
  const t = makeTestHome();
  try {
    const workspaceDir = join(t.home, "big");
    mkdirSync(workspaceDir);
    const repos: Repos = { web: join(workspaceDir, "big-web"), api: join(workspaceDir, "big-api"), worker: join(workspaceDir, "big-worker") };

    // The session's edit: the first request, the order, did not send the amount. The edit stays uncommitted.
    const fixed = "JSON.stringify({ id, amount })";
    const broken = "JSON.stringify({ id })";
    const page = join(repos.web, PAGE);
    const original = code.web[PAGE]!.replace(fixed, broken);
    makeGitRepo(repos.web, { ...code.web, [PAGE]: original }, { env: t.env });
    makeGitRepo(repos.api, code.api, { env: t.env });
    makeGitRepo(repos.worker, code.worker, { env: t.env });
    writeFileSync(page, code.web[PAGE]!);

    const order = topics[0]!;
    const session = new SessionBuilder({ home: t.home, cwd: repos.web, branch: "main" });
    session.user("주문이 가끔 실패해요. 원인을 찾아서 고쳐 줘");
    const batch: BatchActivities = {};
    const reads: [repo: string, path: string, step: string, summary: string][] = [
      [repos.web, PAGE, "orderRequest", "주문 요청 읽기"],
      [repos.api, order.routeFile, "orderEndpoint", "주문 주소 읽기"],
      [repos.api, order.filterFile, order.filters[0]!, "주문 필터 읽기"],
      [repos.api, order.stepFile, order.apiFns[0]!, "주문 처리 함수 읽기"],
      [repos.worker, ACTIONS, "orderAction", "큐 액션 목록 읽기"],
      [repos.worker, order.stepFile, order.workFns.at(-1)!, "에러가 난 함수 읽기"],
    ];
    for (const [i, [repo, path, step, summary]] of reads.entries()) {
      session.toolUse("Read", { file_path: join(repo, path) });
      batch[i + 1] = { kind: "read", targets: [{ repo, path }], summary, mapping: [{ flow: 0, step }] };
    }
    session.toolUse("Edit", { file_path: page, old_string: broken, new_string: fixed }, { toolUseResult: { originalFile: original } });
    batch[reads.length + 1] = { kind: "edit", targets: [{ repo: repos.web, path: PAGE }], summary: "주문 요청에 금액 추가", mapping: [{ flow: 0, step: "orderRequest" }] };
    session.assistant("The order request did not send the amount; fixed.");

    const flow = flowOf(topics, code, repos, lineOf(original, broken));
    return await runAnalysis({ t, workspaceDir, sessionId: session.write().sessionId, flows: [flow], batchActivities: batch, webDir: opts.webDir, signal: opts.signal });
  } catch (err) {
    t.cleanup();
    throw err;
  }
}
