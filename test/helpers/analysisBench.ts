import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import { AnalysisRunner, type AnalysisRunnerDeps } from "../../src/server/analysis/runner";
import { dataDirPaths, ensureDataDir, type DataDir } from "../../src/server/dataDir";
import { SessionIndex } from "../../src/server/sessions/sessionIndex";
import { migrate, openDatabase } from "../../src/server/store/db";
import { WorkspaceRegistry } from "../../src/server/workspaces/registry";
import { materializeShop } from "./exampleRepos";
import { installFakeClaude, type FakeScenario } from "./fakeClaude";
import type { scratch } from "./scratch";
import { SessionBuilder } from "./sessionBuilder";
import { makeTestHome, type TestHome } from "./testHome";
import { waitFor } from "./wait";

/** A runner over the example shop in its own HOME, with the fake claude. The caller cleans up the scratch, t and runner. */
export interface Bench {
  t: TestHome;
  base: string;
  shop: { web: string; api: string; worker: string };
  dataDir: DataDir;
  db: DatabaseSync;
  registry: WorkspaceRegistry;
  workspaceId: number;
  runner: AnalysisRunner;
}

/** A file of the api repo that every session here reads. */
export const API_FILE = "src/app.ts";

export async function makeBench(s: ReturnType<typeof scratch>, scenario: FakeScenario, opts: Partial<AnalysisRunnerDeps> = {}): Promise<Bench> {
  const home = makeTestHome();
  try {
    installFakeClaude(home, scenario);
    const base = s.realDir("cfv-run-");
    const shop = materializeShop(base, home.env);
    const dataDir = dataDirPaths(home.home);
    ensureDataDir(dataDir);
    const db = s.db(openDatabase(dataDir.db));
    migrate(db);
    const registry = new WorkspaceRegistry({ db, dataDir, env: home.env });
    const reg = await registry.register(base);
    if (!reg.ok) throw new Error(`register failed: ${reg.error}`);
    const runner = new AnalysisRunner({
      home: home.home,
      sessionIndex: new SessionIndex(db),
      db,
      dataDir,
      registry,
      env: home.env,
      claudeFallbacks: [],
      settings: { model: () => null },
      ...opts,
    });
    return { t: home, base, shop, dataDir, db, registry, workspaceId: reg.workspace.id, runner };
  } catch (e) {
    home.cleanup();
    throw e;
  }
}

/** A session in the api copy with `reads` Read calls (one activity each). */
export function writeSession(x: Bench, reads: number, opts: { branch?: string; write?: string } = {}): string {
  const b = new SessionBuilder({ home: x.t.home, cwd: x.shop.api, branch: opts.branch ?? "main" });
  b.user("주문 생성 흐름을 고쳐 줘");
  for (let i = 0; i < reads; i++) b.toolUse("Read", { file_path: join(x.shop.api, API_FILE) });
  if (opts.write !== undefined) b.toolUse("Write", { file_path: join(x.shop.api, API_FILE), content: opts.write });
  b.assistant("done");
  return b.write().sessionId;
}

/** A new scenario with fresh attempt counters and call log. */
export function resetFake(x: Bench, scenario: FakeScenario): void {
  for (const f of readdirSync(x.t.home)) {
    if (f.startsWith(".fake-claude-attempt-") || f === ".fake-claude-calls.jsonl") rmSync(join(x.t.home, f));
  }
  installFakeClaude(x.t, scenario);
}

export const settle = async (r: AnalysisRunner): Promise<void> => {
  expect(await waitFor(() => !r.running, 20_000, 20)).toBe(true);
};
