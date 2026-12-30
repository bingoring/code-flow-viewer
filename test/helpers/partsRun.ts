// A flow of two parts of examples/shop (2-13 R448): the settlement that a schedule starts, and the daily report that a
// request reads. No line leads from one to the other. For integration tests and the demo server, so no vitest here either.
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { settlementParts } from "./settlementRun";
import { blockOf, claimedLink, claimedNode, lineOf, runAnalysis, type AnalysisRun, type ShopParts } from "./shopRun";
import { makeTestHome, type TestHome } from "./testHome";

const AUTH = "src/middleware/auth.ts";
const ROUTES = "src/routes/reports.ts";
const REPO = "src/reports/repo.ts";

/** The parts of the settlement's analysis without its second way in, and with the report beside it. Both entries have the same basis, so neither is the main one and both show at once. */
export function twoParts(t: TestHome, workspaceDir: string): ShopParts {
  const { shop, session, flow, batch } = settlementParts(t, workspaceDir);
  const repo = shop.api;
  const read = (path: string): string => readFileSync(join(repo, path), "utf8");
  const at = (path: string, needle: string) => ({ repo, path, line: lineOf(read(path), needle) });
  const route = blockOf(read(ROUTES), "r.get(", ");");
  const filter = (name: string) => claimedNode(repo, "filter", `${AUTH}#${name}`, name, AUTH, blockOf(read(AUTH), `export function ${name}`));

  const minute = (n: number) => ({ timestamp: `2026-01-01T00:${n}:00.000Z`, resultTimestamp: `2026-01-01T00:${n}:01.000Z` });
  session.toolUse("Read", { file_path: join(repo, ROUTES) }, minute(11)); // seq 6
  session.toolUse("Read", { file_path: join(repo, REPO) }, minute(12)); // seq 7

  const settlement = new Set(["nightly", "settle", "records", "payout", "save"]);
  return {
    shop,
    session,
    flow: {
      ...flow,
      title: "하루치 정산과 일일 보고서",
      steps: [
        ...flow.steps.filter((s) => settlement.has(s.ref)),
        { ref: "daily", node: { ...claimedNode(repo, "endpoint", "GET /reports/daily/:day", "GET /reports/daily/:day", ROUTES, route), inputs: ["params.day"], outputs: ["daily_reports"], role: "하루치 보고서를 돌려준다" } },
        { ref: "filters", group: { name: "필터", ownerRef: "daily" } },
        { ref: "requireUser", node: { ...filter("requireUser"), role: "로그인한 사용자만 통과시킨다" }, child: { groupRef: "filters", order: 0 } },
        { ref: "requireAdmin", node: { ...filter("requireAdmin"), role: "관리자만 통과시킨다" }, child: { groupRef: "filters", order: 1 } },
        { ref: "find", node: { ...claimedNode(repo, "function", `${REPO}#ReportRepo.find`, "ReportRepo.find", REPO, blockOf(read(REPO), "find()")), outputs: ["daily_reports"], role: "저장된 보고서를 읽는다" } },
      ],
      links: [
        ...flow.links.filter((l) => settlement.has(l.from) && settlement.has(l.to)),
        claimedLink("daily", "requireUser", "register", [at(ROUTES, "reportsRouter.use(requireUser)")]),
        claimedLink("daily", "requireAdmin", "register", [at(ROUTES, "r.use('/daily'")]),
        { ...claimedLink("daily", "find", "call", [at(ROUTES, "repo.find()")]), why: "보고서는 미리 만들어 저장해 둔 것이다" },
      ],
      entries: [
        flow.entries.find((e) => e.step === "nightly")!,
        { step: "daily", basis: "session_activity", basisActivitySeq: 6 },
      ],
    },
    batch: {
      ...batch,
      6: { kind: "read", targets: [{ repo, path: ROUTES }], summary: "일일 보고서 조회 읽기", mapping: [{ flow: 0, step: "daily" }] },
      7: { kind: "read", targets: [{ repo, path: REPO }], summary: "보고서를 읽는 쿼리 확인", mapping: [{ flow: 0, step: "find" }] },
    },
  };
}

/** Analyzes the session that looks at the settlement and at the report. */
export async function runParts(opts: { webDir?: string; signal?: AbortSignal } = {}): Promise<AnalysisRun> {
  const t = makeTestHome();
  try {
    const workspaceDir = join(t.home, "shop");
    mkdirSync(workspaceDir);
    const { session, flow, batch } = twoParts(t, workspaceDir);
    const { sessionId } = session.write();
    return await runAnalysis({ ...opts, t, workspaceDir, sessionId, flows: [flow], batchActivities: batch });
  } catch (err) {
    t.cleanup();
    throw err;
  }
}
