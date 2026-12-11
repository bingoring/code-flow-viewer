// Dev-only SDK crosscheck (R81, W6). This file is the one place besides src/server/cli/main.ts that reads
// os.homedir() (documented dev-script exception to 2-1 R1); the rest of the code takes `home` as an argument.
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dataDirPaths, ensureDataDir } from "../../src/server/dataDir";
import { migrate, openDatabase } from "../../src/server/store/db";
import { candidateProjectDirs, projectsRoot, sessionFilesIn, subagentFilesOf } from "../../src/server/sessions/projects";
import { ownerOf } from "../../src/server/sessions/listSessions";
import { continueSummary, emptySummaryState } from "../../src/server/sessions/summary";
import { readSession, scanSession } from "../../src/server/sessions/readSession";
import { WorkspaceRegistry } from "../../src/server/workspaces/registry";
import { readFacts, type FileFacts } from "./facts";
import { compareSession, emptyReport, formatReport, hasMismatch, type CrosscheckReport, type SdkView } from "./compare";

export const USAGE = "사용법: pnpm crosscheck --workspace <폴더> [--limit <N>]  (N 기본 20)";
const DEFAULT_LIMIT = 20;

/** The subset of the Agent SDK's session functions used here (signatures of 0.3.337). */
export interface SdkSessions {
  getSessionInfo(id: string, o: { dir?: string }): Promise<{ customTitle?: string; createdAt?: number } | undefined>;
  getSessionMessages(id: string, o: { dir?: string }): Promise<{ uuid: string }[]>;
  listSubagents(id: string, o: { dir?: string }): Promise<string[]>;
  getSubagentMessages(id: string, agentId: string, o: { dir?: string }): Promise<{ uuid: string }[]>;
}

export function parseArgs(argv: string[]): { workspace: string; limit: number } | null {
  let workspace: string | null = null;
  let limit = DEFAULT_LIMIT;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--workspace" && argv[i + 1] !== undefined) workspace = argv[++i]!;
    else if (a === "--limit" && argv[i + 1] !== undefined) {
      limit = Number(argv[++i]);
      if (!Number.isInteger(limit) || limit < 1) return null;
    } else return null;
  }
  return workspace === null ? null : { workspace, limit };
}

export interface CrosscheckOptions {
  home: string;
  workspace: string;
  limit: number;
  sdk: SdkSessions;
}

/** W6: compares the `limit` newest sessions of the workspace with the SDK. Uses a temporary data folder and database. */
export async function runCrosscheck(opts: CrosscheckOptions): Promise<CrosscheckReport> {
  const tmp = mkdtempSync(join(realpathSync(tmpdir()), "cfv-crosscheck-"));
  const dataDir = dataDirPaths(tmp);
  let db: DatabaseSync | null = null;
  try {
    ensureDataDir(dataDir);
    db = openDatabase(dataDir.db);
    migrate(db);
    const registry = new WorkspaceRegistry({
      db,
      dataDir,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: opts.home },
    });
    const reg = await registry.register(resolve(opts.workspace));
    if (!reg.ok) throw new Error(`workspace_rejected ${reg.error}`);
    const id = reg.workspace.id;
    await registry.refreshOutsideCopies(id);
    const owners = registry.owners();
    const prefixes = owners.filter((o) => o.workspaceId === id).map((o) => o.path);

    const candidates: { id: string; file: string; mtimeMs: number }[] = [];
    for (const dir of await candidateProjectDirs(opts.home, prefixes)) {
      const listed = await sessionFilesIn(dir);
      if (!listed.ok) continue;
      for (const f of listed.files) {
        try {
          candidates.push({ id: f.id, file: f.file, mtimeMs: statSync(f.file).mtimeMs });
        } catch {
          // vanished while listing
        }
      }
    }
    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.file < b.file ? -1 : 1));

    const report = emptyReport();
    const ambiguousSeen = new Set<string>(); // each copy of an ambiguous id is a candidate; count the id once
    for (const c of candidates.slice(0, opts.limit)) {
      const { state } = await continueSummary(c.file, 0, emptySummaryState());
      const cwd = state.cwds[0];
      if (cwd === undefined || ownerOf(cwd, owners) !== id) continue;
      await compareOne(opts, report, ambiguousSeen, c.id, c.file, cwd, state);
    }
    return report;
  } finally {
    db?.close();
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function compareOne(
  opts: CrosscheckOptions,
  report: CrosscheckReport,
  ambiguousSeen: Set<string>,
  sessionId: string,
  file: string,
  cwd: string,
  state: { title: string; startedAt: string | null; customTitle: string | null },
): Promise<void> {
  if (foldersWithSession(opts.home, sessionId) > 1) {
    if (!ambiguousSeen.has(sessionId)) report.ambiguousIds++;
    ambiguousSeen.add(sessionId); // the SDK cannot tell which copy to read: not compared, not counted
    return;
  }
  const scan = await scanSession(opts.home, file, { collectUuids: true });
  const read = await readSession({ home: opts.home, file });
  report.sessions++;
  report.instructions += read.instructions.length;
  report.activities += read.activities.length;
  report.fileEdits += read.fileEdits.length;
  for (const e of read.fileEdits) {
    if (e.after.state === "known") report.afterKnown++;
    else report.afterUnknown[e.after.reason] = (report.afterUnknown[e.after.reason] ?? 0) + 1;
  }
  for (const [t, n] of Object.entries(read.info.unknownTypes)) report.unknownTypes[t] = (report.unknownTypes[t] ?? 0) + n;

  let o: { dir?: string } = { dir: cwd };
  let info = await opts.sdk.getSessionInfo(sessionId, o);
  if (info === undefined || info === null) {
    // The project folder name may differ from the one made from cwd; without `dir` the SDK searches every folder (W6 step 2).
    o = {};
    info = await opts.sdk.getSessionInfo(sessionId, o);
    if (info !== undefined && info !== null) report.retriedWithoutDir++;
  }
  const sdk: SdkView = {
    infoFound: info !== undefined && info !== null,
    messageUuids: (await opts.sdk.getSessionMessages(sessionId, o)).map((m) => m.uuid),
    subagents: new Map(),
    ...(info?.customTitle !== undefined ? { customTitle: info.customTitle } : {}),
    ...(info?.createdAt !== undefined ? { createdAt: info.createdAt } : {}),
  };
  for (const agentId of await opts.sdk.listSubagents(sessionId, o)) {
    sdk.subagents.set(agentId, (await opts.sdk.getSubagentMessages(sessionId, agentId, o)).map((m) => m.uuid));
  }
  const subagentFacts = new Map<string, FileFacts>();
  for (const f of await subagentFilesOf(file)) subagentFacts.set(f.agentId, await readFacts(f.file));
  const { mismatches, known } = compareSession(
    {
      userAssistantUuids: scan.uuids?.main ?? [],
      subagents: scan.uuids?.subagents ?? new Map(),
      title: state.title,
      startedAt: state.startedAt,
      customTitle: state.customTitle,
      facts: await readFacts(file),
      subagentFacts,
    },
    sdk,
  );
  for (const m of mismatches) report.mismatches[m].push(sessionId);
  report.known.queued += known.queued;
  report.known.compactionReorder += known.compactionReorder;
  report.known.parallelToolOrder += known.parallelToolOrder;
  report.known.snapshotStart += known.snapshotStart;
}

/** W6 step 2: how many project folders directly under the projects folder hold `<id>.jsonl`. */
function foldersWithSession(home: string, sessionId: string): number {
  const root = projectsRoot(home);
  let n = 0;
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return 0;
  }
  for (const name of names) {
    try {
      if (statSync(join(root, name, `${sessionId}.jsonl`)).isFile()) n++;
    } catch {
      // not in this folder
    }
  }
  return n;
}

/** Entry used by scripts/crosscheck.mjs. Returns the exit code. */
export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if (!args) {
    console.log(USAGE);
    return 2;
  }
  const home = homedir();
  // The SDK reads the projects folder from CLAUDE_CONFIG_DIR at call time; pin it to the home we read ourselves.
  process.env.CLAUDE_CONFIG_DIR = join(home, ".claude");
  const sdk = (await import("@anthropic-ai/claude-agent-sdk")) as unknown as SdkSessions;
  try {
    const report = await runCrosscheck({ home, workspace: args.workspace, limit: args.limit, sdk });
    console.log(formatReport(report));
    return hasMismatch(report) ? 1 : 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message.split("\n")[0]! : "unknown";
    console.error(`대조 검사를 하지 못했습니다: ${/^workspace_rejected \w+$/.test(msg) ? msg : "오류"}`);
    return 2;
  }
}
