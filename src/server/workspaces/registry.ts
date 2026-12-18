import { randomBytes } from "node:crypto";
import { promises as fs, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ScanResult, Workspace, WorkspaceListItem } from "../../shared/api";
import type { DataDir } from "../dataDir";
import { runGit, type GitResult } from "../git/git";
import { isInsideOrEqual, normalizeRoot, pathsOverlap, realPathOrSelf } from "../paths";
import { parseWorktreeList, scanWorkspace } from "../repos/scan";
import {
  getWorkspace,
  insertWorkspace,
  listOutsideCopies,
  listRepos,
  listWorkspaces,
  ownerDefaults,
  repoCounts,
  workspaceCounts,
  replaceRepos,
  upsertOutsideCopies,
} from "../store/workspaceStore";

export type RegisterResult =
  | { ok: true; workspace: Workspace; scan: ScanResult }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string; conflictId?: number };

export interface WorkspaceRegistryOptions {
  db: DatabaseSync;
  dataDir: DataDir;
  env: NodeJS.ProcessEnv;
  now?: () => Date;
  scan?: typeof scanWorkspace;
  writeFile?: (path: string, text: string) => void;
  git?: typeof runGit;
  log?: (line: string) => void;
}

const NAME_LIMIT = 40;
const REFRESH_CALL_MS = 2000;
const REFRESH_BUDGET_MS = 3000;
const REFRESH_INTERVAL_MS = 10_000;

const codeOf = (err: unknown): string => {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === "string" && /^[A-Z0-9_]+$/.test(c) ? c : "unknown";
};

export class WorkspaceRegistry {
  private readonly db: DatabaseSync;
  private readonly dataDir: DataDir;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => Date;
  private readonly scanFn: typeof scanWorkspace;
  private readonly writeFileFn: (path: string, text: string) => void;
  private readonly git: typeof runGit;
  private readonly log: (line: string) => void;
  private readonly running = new Map<number, Promise<ScanResult>>();
  private readonly lastRefresh = new Map<number, number>();

  constructor(opts: WorkspaceRegistryOptions) {
    this.db = opts.db;
    this.dataDir = opts.dataDir;
    this.env = opts.env;
    this.now = opts.now ?? (() => new Date());
    this.scanFn = opts.scan ?? scanWorkspace;
    this.writeFileFn = opts.writeFile ?? ((path, text) => writeFileSync(path, text, { mode: 0o600 }));
    this.git = opts.git ?? runGit;
    this.log = opts.log ?? (() => {});
  }

  /** W1. */
  async register(path: string): Promise<RegisterResult> {
    const norm = await normalizeRoot(path);
    if (!norm.ok) return { ok: false, status: norm.error === "path_not_found" ? 404 : 400, error: norm.error };
    const root = norm.root;

    // R45: no await from here to the end of the transaction.
    const clash = listWorkspaces(this.db).find((w) => pathsOverlap(root, w.root));
    if (clash) return { ok: false, status: 409, error: "workspace_overlap", conflictId: clash.id };
    const at = this.now().toISOString();
    let id: number;
    this.db.exec("BEGIN");
    try {
      id = insertWorkspace(this.db, { root, name: [...basename(root)].slice(0, NAME_LIMIT).join(""), registeredAt: at });
      this.writeWorkspacesFile();
    } catch (err) {
      this.rollback();
      this.log(`workspace registration failed ${codeOf(err)}`);
      return { ok: false, status: 500, error: "workspaces_file_write_failed" };
    }
    try {
      this.db.exec("COMMIT");
    } catch (err) {
      this.rollback();
      try {
        this.writeWorkspacesFile();
      } catch (e) {
        this.log(`workspaces file rewrite failed ${codeOf(e)}`);
      }
      this.log(`workspace commit failed ${codeOf(err)}`);
      return { ok: false, status: 500, error: "internal_error" };
    }

    try {
      const scan = await this.scan(id);
      return { ok: true, workspace: getWorkspace(this.db, id)!, scan: scan! };
    } catch (err) {
      this.log(`workspace scan failed ${codeOf(err)}`);
      return { ok: false, status: 500, error: "internal_error" };
    }
  }

  /** W2, R56: concurrent callers for one workspace share one run. Null when the workspace does not exist. */
  async scan(id: number): Promise<ScanResult | null> {
    const shared = this.running.get(id);
    if (shared) return shared;
    const ws = getWorkspace(this.db, id);
    if (!ws) return null;
    const run = this.runScan(id, ws.root).finally(() => this.running.delete(id));
    this.running.set(id, run);
    return run;
  }

  private async runScan(id: number, root: string): Promise<ScanResult> {
    const { result } = await this.scanFn(root, this.env, { ownerDefaults: ownerDefaults(this.db, id) });
    const at = this.now().toISOString();
    const outside = [...new Set(result.repos.flatMap((r) => r.copies.map((c) => c.path)).filter((p) => !isInsideOrEqual(p, root)))];
    this.db.exec("BEGIN");
    try {
      replaceRepos(this.db, id, result, at);
      upsertOutsideCopies(this.db, id, outside, at);
      this.db.exec("COMMIT");
    } catch (err) {
      this.rollback();
      throw err;
    }
    return result;
  }

  list(): WorkspaceListItem[] {
    const counts = repoCounts(this.db);
    const runs = workspaceCounts(this.db);
    return listWorkspaces(this.db).map((w) => ({
      ...w,
      repoCount: counts.get(w.id) ?? 0,
      analysisCount: runs.get(w.id)?.analyses ?? 0,
      flowCount: runs.get(w.id)?.flows ?? 0,
    }));
  }

  repos(id: number): ScanResult["repos"] | null {
    return getWorkspace(this.db, id) ? listRepos(this.db, id) : null;
  }

  /** R63: every registered root, then each outside copy that no registered root contains (a shared copy goes to the smallest id). */
  owners(): { path: string; workspaceId: number }[] {
    const roots = listWorkspaces(this.db);
    const out: { path: string; workspaceId: number }[] = roots.map((w) => ({ path: w.root, workspaceId: w.id }));
    const seen = new Set<string>();
    for (const c of listOutsideCopies(this.db)) {
      if (seen.has(c.path) || roots.some((w) => isInsideOrEqual(c.path, w.root))) continue;
      seen.add(c.path);
      out.push(c);
    }
    return out;
  }

  /**
   * R56: adds worktrees made outside the root since the last look. A new one is added only when its
   * top level is its own folder and its common git dir is the default copy's (R53). Failed calls are
   * skipped; each call gets min(2 s, what is left of 3 s); once per 10 s per workspace.
   */
  async refreshOutsideCopies(id: number): Promise<void> {
    const ws = getWorkspace(this.db, id);
    if (!ws) return;
    const start = this.now().getTime();
    const last = this.lastRefresh.get(id);
    if (last !== undefined && start - last < REFRESH_INTERVAL_MS) return;
    this.lastRefresh.set(id, start);
    // null once the budget is spent: no call starts after that.
    const git = async (cwd: string, args: string[]): Promise<GitResult | null> => {
      const left = REFRESH_BUDGET_MS - (this.now().getTime() - start);
      if (left <= 0) return null;
      return this.git(cwd, args, { env: this.env, timeoutMs: Math.min(REFRESH_CALL_MS, left) });
    };
    const known = new Set(listOutsideCopies(this.db).filter((c) => c.workspaceId === id).map((c) => c.path));
    const found = new Set<string>();
    repos: for (const repo of listRepos(this.db, id)) {
      const r = await git(repo.defaultCopyPath, ["worktree", "list", "--porcelain"]);
      if (r === null) break;
      if (!r.ok) continue;
      let common: string | null | undefined; // the default copy's common git dir, asked once when needed
      for (const wt of parseWorktreeList(r.stdout)) {
        let real: string;
        try {
          real = await fs.realpath(wt);
        } catch {
          continue; // the folder is gone
        }
        if (isInsideOrEqual(real, ws.root)) continue;
        if (known.has(real)) {
          found.add(real);
          continue;
        }
        if (common === undefined) {
          const c = await git(repo.defaultCopyPath, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
          if (c === null) break repos;
          const line = c.ok ? c.stdout.split("\n")[0] : "";
          common = line ? await realPathOrSelf(line) : null;
        }
        if (common === null) continue;
        const check = await git(real, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
        if (check === null) break repos;
        if (!check.ok) continue;
        const [top, wtCommon] = check.stdout.split("\n");
        if (!top || !wtCommon) continue;
        if ((await realPathOrSelf(top)) !== real || (await realPathOrSelf(wtCommon)) !== common) continue;
        found.add(real);
      }
    }
    if (found.size > 0 && getWorkspace(this.db, id)) upsertOutsideCopies(this.db, id, [...found], this.now().toISOString());
  }

  /** R47: the file is a copy of the table; written to a temp file and renamed. */
  writeWorkspacesFile(): void {
    const text = listWorkspaces(this.db)
      .map((w) => w.root)
      .sort()
      .map((r) => `${r}\n`)
      .join("");
    const tmp = `${this.dataDir.workspaces}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      this.writeFileFn(tmp, text);
      renameSync(tmp, this.dataDir.workspaces);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }

  private rollback(): void {
    try {
      this.db.exec("ROLLBACK");
    } catch {
      // already rolled back
    }
  }
}
