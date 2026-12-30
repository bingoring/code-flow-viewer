// The demo of the explanations (2-14): one long function with as much said of it as there can be, code of another repo,
// things that were not found, a part of the flow that nothing leads to, and a step of which nothing is said. A made-up library.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { makeGitRepo } from "../../test/helpers/exampleRepos";
import { SessionBuilder } from "../../test/helpers/sessionBuilder";
import { blockOf, claimedLink, claimedNode, lineOf, runAnalysis, type AnalysisRun, type AnalyzerFlow, type BatchActivities, type Explanations } from "../../test/helpers/shopRun";
import { makeTestHome } from "../../test/helpers/testHome";

const HEAD = "// Example only: read, never run.";
const ROUTE = "src/routes/loans.ts";
const RENEW = "src/loans/renew.ts";
const CALENDAR = "src/loans/calendar.ts";
const REPO = "src/loans/repo.ts";
const HOLDS = "src/holds/repo.ts";
const NOTICE = "src/notices/send.ts";
const CLOSED = "src/closedDays.ts";
const BUTTON = "src/pages/loan.tsx";

const LIBRARY: Record<string, string> = {
  [ROUTE]: `${HEAD}
import { Router } from 'express';
import { renewLoan } from '../loans/renew';

const router = Router();

router.post('/loans/:id/renew', async (req, res) => {
  const result = await renewLoan(req.params.id, req.user.id);
  res.status(result.ok ? 200 : 409).json(result);
});
`,
  [RENEW]: `${HEAD}
import { cache } from '../cache';
import { holdRepo } from '../holds/repo';
import { sendNotice } from '../notices/send';
import { nextOpenDay } from './calendar';
import { loanRepo } from './repo';

const LOAN_DAYS = 14;
const MAX_RENEWALS = 2;
const PENALTY_PER_DAY = 100;
const MAX_PENALTY = 3000;
const DAY_MS = 86_400_000;

type RenewRules = { maxRenewals: number; extraDaysByGrade: Record<string, number> };
type RenewResult = { ok: true; dueAt: Date; penalty: number; left: number } | { ok: false; reason: string };

export async function renewLoan(loanId: string, memberId: string, now = new Date()): Promise<RenewResult> {
  const loan = await loanRepo.find(loanId);
  if (!loan || loan.memberId !== memberId) return { ok: false, reason: 'not_found' };
  if (loan.returnedAt) return { ok: false, reason: 'returned' };

  const rules = await cache.get<RenewRules>('renew-rules');
  const maxRenewals = rules?.maxRenewals ?? MAX_RENEWALS;
  if (loan.renewals >= maxRenewals) return { ok: false, reason: 'too_many' };

  const holds = await holdRepo.waitingFor(loan.bookId);
  const waiting = holds.filter((hold) => !hold.readyAt);
  const copies = await loanRepo.copiesOnShelf(loan.bookId);
  if (waiting.length > copies) return { ok: false, reason: 'reserved' };

  const closedDays = new Set((await cache.get<string[]>('closed-days')) ?? []);
  const extraDays = rules?.extraDaysByGrade[loan.grade] ?? 0;
  const from = loan.dueAt > now ? loan.dueAt : now;
  const wanted = new Date(from.getTime() + (LOAN_DAYS + extraDays) * DAY_MS);
  const dueAt = nextOpenDay(wanted, closedDays);

  const lateDays = Math.max(0, Math.ceil((now.getTime() - loan.dueAt.getTime()) / DAY_MS));
  const penalty = Math.min(lateDays * PENALTY_PER_DAY, MAX_PENALTY);

  await loanRepo.save({ ...loan, dueAt, renewals: loan.renewals + 1, penalty: loan.penalty + penalty });
  await sendNotice(memberId, { kind: 'renewed', bookId: loan.bookId, dueAt });
  return { ok: true, dueAt, penalty, left: maxRenewals - loan.renewals - 1 };
}
`,
  [CALENDAR]: `${HEAD}
const DAY_MS = 86_400_000;

export function nextOpenDay(day: Date, closedDays: Set<string>): Date {
  let open = day;
  while (closedDays.has(open.toISOString().slice(0, 10))) {
    open = new Date(open.getTime() + DAY_MS);
  }
  return open;
}
`,
  [REPO]: `${HEAD}
import { db } from '../db';

export const loanRepo = {
  async find(id: string) {
    return db.one('SELECT * FROM loans WHERE id = ?', [id]);
  },
  async copiesOnShelf(bookId: string) {
    return db.count('SELECT COUNT(*) FROM copies WHERE book_id = ? AND on_shelf = 1', [bookId]);
  },
  async save(loan: Loan) {
    await db.run('UPDATE loans SET due_at = ?, renewals = ?, penalty = ? WHERE id = ?', [loan.dueAt, loan.renewals, loan.penalty, loan.id]);
  },
};
`,
  [HOLDS]: `${HEAD}
import { db } from '../db';

export const holdRepo = {
  async waitingFor(bookId: string) {
    return db.all('SELECT * FROM holds WHERE book_id = ? ORDER BY created_at', [bookId]);
  },
};
`,
  [NOTICE]: `${HEAD}
export async function sendNotice(memberId: string, notice: object): Promise<void> {
  await fetch('https://notice.example.com/send', { method: 'POST', body: JSON.stringify({ memberId, ...notice }) });
}
`,
};

const DESK: Record<string, string> = {
  [CLOSED]: `${HEAD}
import { cache } from './cache';

export async function saveClosedDays(days: string[]): Promise<void> {
  const sorted = [...new Set(days)].sort();
  await cache.set('closed-days', sorted);
}
`,
  [BUTTON]: `${HEAD}
export function RenewButton({ loan }: { loan: Loan }) {
  const [result, setResult] = useState<RenewResult | null>(null);
  return (
    <section>
      <button disabled={result?.left === 0} onClick={async () => setResult(await renew(loan.id))}>Renew</button>
      {result?.ok && <p>{result.left} more</p>}
    </section>
  );
}
`,
};

interface Repos {
  library: string;
  desk: string;
}

function flowOf({ library, desk }: Repos): AnalyzerFlow {
  const at = (repo: string, code: Record<string, string>, path: string, needle: string) => [{ repo, path, line: lineOf(code[path]!, needle) }];
  const fn = (repo: string, code: Record<string, string>, path: string, name: string) => claimedNode(repo, "function", `${path}#${name}`, name, path, blockOf(code[path]!, `function ${name}(`));
  const route = "router.post('/loans/:id/renew'";
  return {
    title: "대출 연장과 반납일",
    sessionTaskIndex: 1,
    steps: [
      { ref: "route", node: { ...claimedNode(library, "endpoint", "POST /loans/:id/renew", "POST /loans/:id/renew", ROUTE, blockOf(LIBRARY[ROUTE]!, route, "});")), role: "빌린 책의 연장 요청을 받는다" } },
      { ref: "renew", node: { ...fn(library, LIBRARY, RENEW, "renewLoan"), inputs: ["loanId", "memberId"], outputs: ["dueAt", "penalty", "left"], role: "빌린 책의 반납일을 뒤로 미룬다" } },
      { ref: "open", node: { ...fn(library, LIBRARY, CALENDAR, "nextOpenDay"), role: "도서관이 여는 가장 가까운 날을 찾는다" } },
      { ref: "notice", node: { ...fn(library, LIBRARY, NOTICE, "sendNotice"), kind: "external_call", locator: `${NOTICE}#sendNotice@http:notice.example.com` } },
      { ref: "closed", node: { ...fn(desk, DESK, CLOSED, "saveClosedDays"), role: "쉬는 날의 목록을 저장한다" } },
    ],
    links: [
      { ...claimedLink("route", "renew", "call", at(library, LIBRARY, ROUTE, "renewLoan(req")), why: "연장할 수 있는지 확인하고 연장한다" },
      { ...claimedLink("renew", "open", "call", at(library, LIBRARY, RENEW, "nextOpenDay(wanted")), why: "쉬는 날에 반납일이 걸리지 않게 한다" },
      claimedLink("renew", "notice", "call", at(library, LIBRARY, RENEW, "sendNotice(memberId")),
    ],
    entries: [
      { step: "route", basis: "session_activity", basisActivitySeq: 1 },
      { step: "closed", basis: "none", trigger: { kind: "event", name: "안내 데스크에서 쉬는 날 저장" } },
    ],
  };
}

function explanationsOf({ library, desk }: Repos): Explanations {
  const line = (needle: string): number => lineOf(LIBRARY[RENEW]!, needle);
  const source = (name: string, repo: string, path: string, needle: string, text: string) => ({ name, repo, path, line: lineOf((repo === desk ? DESK : LIBRARY)[path]!, needle), text });
  return {
    "POST /loans/:id/renew": { how: "주소의 번호와 로그인한 회원의 번호를 넘기고, 연장하지 못하면 이유를 담아 409로 답한다." },
    renewLoan: {
      how:
        "대출 기록을 읽어 이 회원이 연장할 수 있는지 네 번 확인하고, 하나라도 걸리면 이유를 돌려주고 끝난다. 모두 통과하면 지금의 반납일이나 오늘 가운데 늦은 날부터 `LOAN_DAYS`일을 더한다. 회원 등급에 따라 며칠을 더 주고, 도서관이 쉬는 날이면 다음에 여는 날로 미룬다. 늦은 날만큼 벌점을 더해 저장한 뒤 회원에게 알리고, 앞으로 몇 번 더 연장할 수 있는지를 함께 돌려준다.",
      notes: [
        { line: line("loanRepo.find("), text: "없는 번호이면 값이 비어 있어 다음 줄에서 먼저 확인한다" },
        { line: line("loan.memberId !== memberId"), text: "남의 대출이어도 없는 것과 같은 이유를 돌려준다. 번호를 바꿔 가며 남의 대출이 있는지 알아낼 수 없게 하려는 것으로 보인다" },
        { line: line("cache.get<RenewRules>"), text: "연장 규칙이다. 캐시에 없으면 아래에서 기본값을 쓴다" },
        { line: line("const maxRenewals"), text: "마지막 줄의 `left`를 구할 때도 쓴다" },
        { line: line("holdRepo.waitingFor("), text: "이 책을 예약하고 기다리는 사람들이다" },
        { line: line("holds.filter("), text: "`readyAt`이 있으면 이미 책을 받아 둔 사람이라 뺀다" },
        { line: line("copiesOnShelf("), text: "서가에 남은 같은 책의 수다" },
        { line: line("waiting.length > copies"), text: "남은 책보다 기다리는 사람이 많을 때만 연장을 막는다" },
        { line: line("const closedDays"), text: "쉬는 날의 목록이다. 날짜가 있는지만 빨리 찾으려고 `Set`으로 바꾼다" },
        { line: line("const from ="), text: "이미 늦었으면 오늘부터, 아니면 지금의 반납일부터 센다" },
        { line: line("const penalty ="), text: "아무리 늦어도 `MAX_PENALTY`를 넘지 않는다" },
        { line: line("return { ok: true"), text: "`left`가 0이면 화면이 연장 버튼을 막는다" },
      ],
      sources: [
        source("loanRepo.find", library, REPO, "async find(", "대출 한 건을 DB에서 읽는다"),
        source("holdRepo.waitingFor", library, HOLDS, "async waitingFor(", "먼저 예약한 순서로 돌려준다"),
        source("saveClosedDays", desk, CLOSED, "export async function saveClosedDays", "`closed-days`를 저장하는 곳이다. 안내 데스크에서 목록을 고칠 때 부른다"),
        source("PENALTY_PER_DAY", library, RENEW, "const PENALTY_PER_DAY", "하루 늦을 때마다 더하는 벌점이다"),
        source("loanRepo.save", library, REPO, "async save(", "새 반납일과 연장 횟수, 벌점을 한 번에 저장한다"),
        source("result.left", desk, BUTTON, "result?.left === 0", "`left`를 쓰는 곳이다. 0이면 연장 버튼을 누를 수 없다"),
      ],
      missing: ["`renew-rules`를 저장하는 코드", "예약한 책이 준비되면 `readyAt`을 채우는 코드", "쌓인 벌점을 없애는 코드", "`loan.grade`를 정하는 코드"],
    },
    nextOpenDay: {
      how: "받은 날부터 하루씩 뒤로 가며 쉬는 날의 목록에 없는 첫날을 찾는다.",
      notes: [{ line: lineOf(LIBRARY[CALENDAR]!, "while ("), text: "시각은 버리고 날짜만 비교한다" }],
      sources: [source("saveClosedDays", desk, CLOSED, "export async function saveClosedDays", "`closedDays`에 들어 있는 날을 정하는 곳이다")],
    },
    saveClosedDays: {
      how: "같은 날을 하나로 합치고 날짜 순서로 놓은 뒤 캐시에 저장한다. 연장할 때 이 목록을 읽는다.",
      sources: [source("closed-days", library, RENEW, "'closed-days'", "여기서 저장한 목록을 읽어 쓰는 곳이다")],
    },
  };
}

/** Analyzes a session that reads how a loan is renewed. */
export async function runExplained(opts: { webDir?: string; signal?: AbortSignal } = {}): Promise<AnalysisRun> {
  const t = makeTestHome();
  try {
    const workspaceDir = join(t.home, "library");
    mkdirSync(workspaceDir);
    const repos: Repos = { library: join(workspaceDir, "example-library"), desk: join(workspaceDir, "example-desk") };
    makeGitRepo(repos.library, LIBRARY, { env: t.env });
    makeGitRepo(repos.desk, DESK, { env: t.env });

    const session = new SessionBuilder({ home: t.home, cwd: repos.library });
    session.user("대출을 연장할 때 반납일이 어떻게 정해지는지 알려 줘");
    session.toolUse("Read", { file_path: join(repos.library, ROUTE) }); // seq 1
    session.toolUse("Read", { file_path: join(repos.library, RENEW) }); // seq 2
    session.toolUse("Read", { file_path: join(repos.library, CALENDAR) }); // seq 3
    session.assistant("The due date moves from the later of today and the old one, to a day the library is open.");
    const { sessionId } = session.write();

    const read = (path: string, step: string, summary: string) => ({ kind: "read", targets: [{ repo: repos.library, path }], summary, mapping: [{ flow: 0, step }] });
    const batchActivities: BatchActivities = {
      1: read(ROUTE, "route", "연장 요청을 받는 곳 읽기"),
      2: read(RENEW, "renew", "연장하는 함수 읽기"),
      3: read(CALENDAR, "open", "쉬는 날을 건너뛰는 함수 읽기"),
    };
    return await runAnalysis({ ...opts, t, workspaceDir, sessionId, flows: [flowOf(repos)], batchActivities, explanations: explanationsOf(repos) });
  } catch (err) {
    t.cleanup();
    throw err;
  }
}
