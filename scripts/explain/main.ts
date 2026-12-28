// Dev-only: explains the steps of one flow with the real claude, within a number of calls that was agreed on (2-14 R491).
// Like the crosscheck it reads os.homedir(), here to refuse the data folder of the server that is in use.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { JobSlot } from "../../src/server/analysis/jobSlot";
import { removeTempCopy } from "../../src/server/analysis/worktree";
import type { AnalyzerOutcome } from "../../src/server/analyzer/runClaude";
import { dataDirPaths, ensureDataDir, type DataDir } from "../../src/server/dataDir";
import { allowlistedEnv } from "../../src/server/env";
import type { DropReason } from "../../src/server/explain/check";
import { copiesFor } from "../../src/server/explain/copies";
import { answersTo, Explainer, storeAnswers, type MadeCall } from "../../src/server/explain/explainer";
import { EXPLAINER_VERSION } from "../../src/server/explain/prompt";
import { fileId, holdInstance } from "../../src/server/lifecycle/instanceLock";
import { migrate, openDatabase } from "../../src/server/store/db";
import { codeSteps, getExplainJob, runOfFlow } from "../../src/server/store/explainStore";
import { getModelSetting } from "../../src/server/store/settingsStore";
import { getWorkspace } from "../../src/server/store/workspaceStore";

export const USAGE = `사용법:
  node scripts/explain.mjs --data <폴더> --flow <번호> --max-calls <N>   모델을 부른다. 필요한 호출이 N번보다 많으면 시작하지 않는다
  node scripts/explain.mjs --data <폴더> --flow <번호> --recheck         모델을 부르지 않고, 남겨 둔 답을 다시 확인해 저장한다
<폴더>에는 .code-flow-viewer 폴더(DB의 사본)가 있어야 한다. 지금 쓰는 데이터 폴더는 받지 않는다.`;

export interface Args {
  data: string;
  flow: number;
  mode: { kind: "call"; maxCalls: number } | { kind: "recheck" };
}

export function parseArgs(argv: string[]): Args | null {
  const given = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i]!;
    if (given.has(name)) return null;
    if (name === "--recheck") given.set(name, "");
    else if (["--data", "--flow", "--max-calls"].includes(name) && argv[i + 1] !== undefined) given.set(name, argv[++i]!);
    else return null;
  }
  const count = (name: string): number | null => (/^[1-9]\d*$/.test(given.get(name) ?? "") ? Number(given.get(name)) : null);
  const data = given.get("--data");
  const flow = count("--flow");
  const maxCalls = count("--max-calls");
  if (data === undefined || data === "" || flow === null || given.has("--recheck") === given.has("--max-calls")) return null;
  if (given.has("--recheck")) return { data, flow, mode: { kind: "recheck" } };
  return maxCalls === null ? null : { data, flow, mode: { kind: "call", maxCalls } };
}

export interface ExplainOptions {
  args: Args;
  /** Whose data folder is refused. */
  home: string;
  env: NodeJS.ProcessEnv;
  print(line: string): void;
  signal?: AbortSignal;
  claudeFallbacks?: string[];
}

/** `outcome`: null while the call goes on, and for good when nothing was there any more to hear of its end. */
export type RecordedCall = MadeCall & { outcome: AnalyzerOutcome | null };

const rawDirOf = (d: DataDir): string => join(d.root, "explain-raw");

/** Every call that was made with this data folder, the oldest first. */
function recordedCalls(d: DataDir): RecordedCall[] {
  const dir = rawDirOf(d);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as RecordedCall);
}

/** R491: a call is written down before it is made, so that none goes uncounted. */
function recorder(d: DataDir): (call: MadeCall) => (outcome: AnalyzerOutcome) => void {
  mkdirSync(rawDirOf(d), { recursive: true, mode: 0o700 });
  let next = recordedCalls(d).length + 1;
  return (call) => {
    const file = join(rawDirOf(d), `${String(next++).padStart(4, "0")}.json`);
    // Renamed once it is whole: a full disk or a kill leaves what was there, never half a file.
    const write = (outcome: RecordedCall["outcome"]): void => {
      writeFileSync(`${file}.part`, `${JSON.stringify({ ...call, outcome }, null, 1)}\n`, { mode: 0o600 });
      renameSync(`${file}.part`, file);
    };
    write(null);
    return write;
  };
}

/** Whether both are there and are one file or folder, whatever their names. */
const isSame = (a: string, b: string): boolean => fileId(a) !== null && fileId(a) === fileId(b);

/** The exit code: 0 done, 1 it could not begin or did not get to the end. */
export async function runExplain(o: ExplainOptions): Promise<number> {
  const { args, home, env, print } = o;
  const d = dataDirPaths(resolve(args.data));
  if (!existsSync(d.db)) {
    print(`DB가 없습니다: ${d.db}`);
    return 1;
  }
  const own = dataDirPaths(home);
  if (isSame(own.root, d.root) || isSame(own.db, d.db)) {
    print("지금 쓰는 데이터 폴더에는 쓰지 않습니다. DB의 사본이 있는 폴더를 지정하세요.");
    return 1;
  }
  ensureDataDir(d);
  const release = holdInstance(d.instanceLock);
  if (release === null) {
    print("이 데이터 폴더를 쓰는 서버가 켜져 있습니다. 서버를 끄고 다시 실행하세요.");
    return 1;
  }
  let db: DatabaseSync | null = null;
  try {
    db = openDatabase(d.db);
    migrate(db);
    return args.mode.kind === "recheck" ? await recheck(db, d, o) : await callClaude(db, d, args.mode.maxCalls, o);
  } finally {
    db?.close();
    release();
  }
}

async function callClaude(db: DatabaseSync, d: DataDir, maxCalls: number, o: ExplainOptions): Promise<number> {
  const { args: { flow }, env, print, signal, claudeFallbacks } = o;
  const slot = new JobSlot();
  // R491: a call that fails is not tried again.
  const explainer = new Explainer({ db, dataDir: d, env, slot, settings: { model: () => getModelSetting(db) }, attempts: 1, record: recorder(d), claudeFallbacks, log: print });
  const before = recordedCalls(d).length;
  const stop = (): void => void slot.shutdown();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const look = await explainer.estimate(flow);
    if (!look.ok) {
      print(`흐름 ${flow}번이 없습니다.`);
      return 1;
    }
    const { steps, calls, skipped, model } = look.estimate;
    print(`설명할 단계 ${steps}개, 필요한 호출 ${calls}번(상한 ${maxCalls}번), 모델 ${model ?? "계정 기본"}, 앞서 이 폴더에서 부른 횟수 ${before}번`);
    const left = Object.values(skipped).reduce((a, b) => a + b, 0);
    if (left > 0) {
      print(`분석한 때와 코드가 다른 단계가 ${left}개 있어 시작하지 않습니다(${JSON.stringify(skipped)}).`);
      return 1;
    }
    if (calls > maxCalls) {
      print("필요한 호출이 상한보다 많아 시작하지 않습니다.");
      return 1;
    }
    const started = await explainer.start(flow, calls);
    if (!started.ok) {
      print(`시작하지 못했습니다: ${started.error}`);
      return 1;
    }
    await slot.active?.promise;
  } finally {
    signal?.removeEventListener("abort", stop);
    await slot.shutdown();
    await explainer.shutdown();
  }
  const made = recordedCalls(d).slice(before);
  for (const { batch, nodeIds, outcome } of made) {
    const end = outcome === null ? "끝을 알 수 없음" : `${Math.round(outcome.durationMs / 1000)}초, 도구 ${outcome.toolCalls}번, ${outcome.ok ? "성공" : `실패(${outcome.failure})`}`;
    print(`호출 ${batch}: 단계 ${nodeIds.length}개, ${end}`);
  }
  const job = getExplainJob(db, runOfFlow(db, flow)!.runId);
  print(`부른 횟수 ${made.length}번, 끝난 상태 ${job?.status}${job?.failureCode ? `(${job.failureCode})` : ""}`);
  // What was left out and why: the same check again, on the answers that were just kept.
  await recheck(db, d, o);
  return job?.status === "done" ? 0 : 1;
}

/** R491: the kept answers to the prompt as it is now go through the check as it is now. The newest answer on a step counts. */
async function recheck(db: DatabaseSync, d: DataDir, { args: { flow }, env, print, signal = new AbortController().signal }: ExplainOptions): Promise<number> {
  const run = runOfFlow(db, flow);
  const workspace = run && getWorkspace(db, run.workspaceId);
  if (!run || !workspace) {
    print(`흐름 ${flow}번이 없습니다.`);
    return 1;
  }
  const kept = recordedCalls(d).filter((c) => c.runId === run.runId && c.version === EXPLAINER_VERSION && c.outcome?.ok);
  if (kept.length === 0) {
    print("이 지시문으로 받아 남겨 둔 답이 없습니다.");
    return 1;
  }
  const stepOf = new Map(codeSteps(db, run.runId, null).map((s) => [s.nodeId, s]));
  const completed = getExplainJob(db, run.runId)?.completedCalls;
  const temp: string[] = [];
  const dropped = new Map<DropReason, string[]>();
  let shapeless = 0;
  let unchecked = 0;
  try {
    const { repos } = await copiesFor(db, { ...run, workspaceRoot: workspace.root }, { dataDir: d, env, signal, temp });
    for (const [i, call] of kept.entries()) {
      if (signal.aborted) break;
      const answer = call.outcome?.ok && answersTo(call.nodeIds.map((id) => stepOf.get(id)!), call.outcome.structuredOutput);
      if (!answer || !answer.ok) {
        print(`${i + 1}번째 답은 모양이 맞지 않습니다.`);
        continue;
      }
      const isNewest = (nodeId: number): boolean => !kept.slice(i + 1).some((later) => later.nodeIds.includes(nodeId));
      const given = answer.steps.filter(({ step }) => isNewest(step.nodeId));
      for (const { answer: a } of given) shapeless += a.leftOut;
      const onDrop = (reason: DropReason, what: string): void => void dropped.set(reason, [...(dropped.get(reason) ?? []), what]);
      unchecked += (await storeAnswers(db, run.runId, given, repos, { onDrop, replaces: true })).length;
    }
  } finally {
    for (const dir of temp) await removeTempCopy(dir);
    // Storing counts as a call that has ended; none was made here.
    if (completed !== undefined) db.prepare("UPDATE explain_jobs SET completed_calls = ? WHERE run_id = ?").run(completed, run.runId);
  }
  if (signal.aborted) {
    print("멈췄습니다. 남겨 둔 답은 --recheck로 다시 확인할 수 있습니다.");
    return 1;
  }
  const counts = [...dropped].map(([reason, what]) => `${reason} ${what.length}`);
  print(`버린 글: ${[...(shapeless > 0 ? [`shape ${shapeless}`] : []), ...counts].join(", ") || "없음"}`);
  for (const [reason, what] of dropped) for (const w of what) print(`  ${reason}: ${w}`);
  if (unchecked > 0) print(`단계 ${unchecked}개는 답을 받은 때와 코드가 달라 다시 확인하지 못했습니다. 저장된 설명은 그대로 두었습니다.`);
  return unchecked > 0 ? 1 : 0;
}

export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if (args === null) {
    console.error(USAGE);
    return 1;
  }
  const cut = new AbortController();
  // `on`, not `once`: a second one would end the script and leave the calls running, which no one counts.
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(name, () => cut.abort());
  return runExplain({ args, home: homedir(), env: allowlistedEnv(process.env), print: (line) => console.log(line), signal: cut.signal });
}
