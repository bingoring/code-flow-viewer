import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { dataDirPaths, ensureDataDir, type DataDir } from "../../src/server/dataDir";
import { insertAnalysisRun, updateAnalysisPhase } from "../../src/server/store/analysisStore";
import { migrate, openDatabase } from "../../src/server/store/db";
import { saveVerifiedRun } from "../../src/server/store/mapStore";
import { insertWorkspace, replaceRepos } from "../../src/server/store/workspaceStore";
import { blobSha1OfBytes } from "../../src/server/verify/codeReader";
import type { VerifiedNode } from "../../src/server/verify/types";
import type { RepoCodeState, SessionRead } from "../../src/shared/api";
import { makeGitRepo } from "./exampleRepos";
import type { scratch } from "./scratch";
import type { TestHome } from "./testHome";

// A made-up library whose steps are explained: the day a book is due, and the desk that says which days it is closed.

const rule = (n: number): string => `import { openDays } from "./days";\n\nexport function rule${n}(day: Date): Date {\n  return openDays.next(day);\n}\n`;

export const LIBRARY_FILES: Record<string, Record<string, string>> = {
  desk: {
    "src/calendar.ts": `export async function saveClosedDays(days: string[]) {\n  await cache.set("closed-days", days);\n}\n`,
  },
  library: {
    "src/days.ts": `export const openDays = {\n  next(day: Date): Date {\n    return isClosed(day) ? skip(day) : day;\n  },\n};\n`,
    "src/due.ts": `import { openDays } from "./days";\n\nexport function dueDate(from: Date): Date {\n  const last = addDays(from, LOAN_DAYS);\n  return openDays.next(last);\n}\n`,
    ...Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`src/rule${n}.ts`, rule(n)])),
  },
};

const node = (repoKey: string, name: string, path: string, lineStart: number, lineEnd: number, role: string | null = null): VerifiedNode => ({
  key: name, repoKey, kind: "function", locator: `${path}#${name}`, name, path, lineStart, lineEnd,
  inputs: [], outputs: [], role, notes: [], verdict: { confirmed: true }, registrationEnd: null,
});

/** In the order the steps are explained: six in the first call, two in the second. */
export const LIBRARY_STEPS = [
  node("desk", "saveClosedDays", "src/calendar.ts", 1, 3),
  node("library", "openDays.next", "src/days.ts", 2, 4),
  node("library", "dueDate", "src/due.ts", 3, 6, "반납일을 정한다"),
  ...[1, 2, 3, 4, 5].map((n) => node("library", `rule${n}`, `src/rule${n}.ts`, 3, 5)),
];

/** Two flows of one run; both have `dueDate`. */
const FLOWS = [
  { title: "반납일 정하기", steps: ["dueDate", "openDays.next", "saveClosedDays"] },
  { title: "연장 규칙", steps: ["dueDate", "rule1", "rule2", "rule3", "rule4", "rule5"] },
];

export interface Library {
  root: string;
  dataDir: DataDir;
  db: DatabaseSync;
  workspaceId: number;
  /** The folder of each repo; its key is its name here. */
  repo: Record<string, string>;
  flowIds: number[];
  idOf(step: string): number;
  /** The key of a step in the answers of the API. */
  keyOf(step: string): string;
  /** Registers these repos of the workspace, each with its folder as the default copy. */
  register(repos: Record<string, string>): void;
}

export const RUN_ID = "11111111-1111-4111-8111-111111111111";

export const commitOf = (dir: string, t: TestHome, rev = "HEAD"): string =>
  execFileSync("git", ["-C", dir, "rev-parse", rev], { env: { ...t.env, GIT_CONFIG_GLOBAL: "/dev/null" }, encoding: "utf8" }).trim();

/** A finished analysis of the library, made without calling anything. `state` changes the stored copy of a repo. */
export function makeLibrary(s: ReturnType<typeof scratch>, t: TestHome, o: { state?: Record<string, Partial<RepoCodeState>>; model?: string } = {}): Library {
  const root = s.realDir("cfv-library-");
  const repo: Record<string, string> = {};
  for (const [name, files] of Object.entries(LIBRARY_FILES)) makeGitRepo((repo[name] = join(root, name)), files, { env: t.env });
  const dataDir = dataDirPaths(t.home);
  ensureDataDir(dataDir);
  const db = s.db(openDatabase(dataDir.db));
  migrate(db);
  const workspaceId = insertWorkspace(db, { root, name: "library", registeredAt: "t" });
  const register = (repos: Record<string, string>): void =>
    replaceRepos(
      db,
      workspaceId,
      {
        repos: Object.entries(repos).map(([key, path]) => ({ key, displayName: key, defaultCopyPath: path, defaultCopyBy: "auto", copies: [{ path, kind: "checkout", branch: "main" }] })),
        skipped: [],
        truncated: false,
      },
      "t",
    );
  register(repo);

  insertAnalysisRun(db, {
    id: RUN_ID, workspaceId, sessionId: "s", sessionFile: "/f", analyzerVersion: "1", model: o.model ?? null, batchSize: 1, concurrency: 1, startedAt: "t",
  });
  const repos = Object.entries(repo).map(([repoKey, path]): RepoCodeState => ({
    repoKey, displayName: repoKey, copyPath: path, baseCopyPath: path, usedTempWorktree: false, commit: commitOf(path, t), branch: "main", targetBranch: null, dirty: false, ...o.state?.[repoKey],
  }));
  updateAnalysisPhase(db, RUN_ID, "analyzing", { codeState: { basis: "current_fallback", repos, missingEditFiles: [], skippedEditFiles: [] } });
  const files = Object.entries(LIBRARY_FILES).flatMap(([repoKey, all]) => Object.entries(all).map(([path, text]) => ({ repoKey, path, text })));
  saveVerifiedRun(db, {
    runId: RUN_ID,
    workspaceId,
    sessionId: "s",
    verified: {
      nodes: LIBRARY_STEPS,
      links: [],
      flows: FLOWS.map(({ title, steps }, index) => ({
        index, title, sessionTaskIndex: null, links: [], entries: [], debug: null,
        steps: steps.map((nodeKey, i) => ({ ref: `f${index}s${i}`, nodeKey, group: null, child: null, isError: false })),
      })),
      activities: [],
      fileStates: files.map(({ repoKey, path, text }) => ({ repoKey, path, state: "ok", blobSha1: blobSha1OfBytes(Buffer.from(text)) })),
      warnings: [],
    },
    complete: { sessionSnapshot: { fileEdits: [] } as unknown as SessionRead, output: {}, finishedAt: "t", durationMs: 1 },
  });
  const flowIds = (db.prepare("SELECT id FROM flows WHERE run_id = ? ORDER BY flow_index").all(RUN_ID) as { id: number }[]).map((f) => f.id);
  const idOf = (step: string): number => (db.prepare("SELECT id FROM map_nodes WHERE name = ?").get(step) as { id: number }).id;
  const keyOf = (step: string): string => (db.prepare("SELECT node_key FROM map_nodes WHERE name = ?").get(step) as { node_key: string }).node_key;
  return { root, dataDir, db, workspaceId, repo, flowIds, idOf, keyOf, register };
}

/** Changes a file of a repo. */
export function edit(dir: string, path: string, change: (text: string) => string = (t) => `// changed\n${t}`): void {
  const file = join(dir, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, change(readFileSync(file, "utf8")));
}
