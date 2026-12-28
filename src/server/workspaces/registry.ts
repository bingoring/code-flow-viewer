import { randomBytes } from "node:crypto";
import { promises as fs, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { ScanResult, ServerEvent, Workspace, WorkspaceListItem } from "../../shared/api";
import type { DataDir } from "../dataDir";
import { runGit, type GitResult } from "../git/git";
import { foldersOverlap, isInsideOrEqual, normalizeRoot, pathsOverlap, realPathOrSelf } from "../paths";
import { chooseDefaultCopy, keepUnread, parseWorktreeList, scanWorkspace, type ScanOutcome } from "../repos/scan";
import {
  deleteWorkspace,
  getWorkspace,
  insertWorkspace,
  listOutsideCopies,
  listRepos,
  listWorkspaces,
  ownerDefaults,
  repoCounts,
  workspaceCounts,
  replaceRepos,
  setRepoDefaultCopy,
  upsertOutsideCopies,
  type WorkspaceRow,
} from "../store/workspaceStore";

/** Register, scan and refresh reject with it once shutdown() was called; routes answer 503 server_stopping (R225). */
export class RegistryStoppedError extends Error {
  constructor() {
    super("The workspace registry is stopped");
    this.name = "RegistryStoppedError";
  }
}

/** A rescan ran out of its time budget and saved nothing; routes answer 503 scan_timeout (R226). */
export class ScanTimeoutError extends Error {
  constructor() {
    super("The scan ran out of time");
    this.name = "ScanTimeoutError";
  }
}

export type RegisterResult =
  | { ok: true; workspace: Workspace; scan: ScanResult }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string; conflictId?: number };

/** R210. activeRunId is for the route to fill from the runner. */
export type RemoveResult =
  | { ok: true; deleted: { analyses: number; flows: number } }
  | {
      ok: false;
      status: 404 | 409 | 500 | 503;
      error: "workspace_not_found" | "analysis_running" | "scan_running" | "workspaces_file_write_failed" | "internal_error" | "server_stopping";
      activeRunId?: string | null;
    }
  | { ok: false; status: 409; error: "analyses_changed"; analyses: number; flows: number };

/** R212: on success the workspace's repos as WorkspaceReposResponse has them. */
export type SetDefaultResult =
  | { ok: true; repos: ScanResult["repos"] }
  | {
      ok: false;
      status: 400 | 404 | 409 | 503;
      error: "copy_not_found" | "workspace_not_found" | "repo_not_found" | "analysis_running" | "scan_running" | "server_stopping";
    };

export interface WorkspaceRegistryOptions {
  db: DatabaseSync;
  dataDir: DataDir;
  env: NodeJS.ProcessEnv;
  now?: () => Date;
  scan?: typeof scanWorkspace;
  writeFile?: (path: string, text: string) => void;
  git?: typeof runGit;
  log?: (line: string) => void;
  /** R181: told after a register, a saved scan, a delete and a default-copy change. */
  notify?: (e: ServerEvent) => void;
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
  private readonly notifyFn: ((e: ServerEvent) => void) | undefined;
  /** R56: the scan of each workspace, shared by concurrent callers; registeredAt tells a reused id apart (R211). */
  private readonly running = new Map<number, { registeredAt: string; promise: Promise<ScanResult | null> }>();
  /** R225: every scan and refresh still running; shutdown() waits for them. */
  private readonly inflight = new Set<Promise<unknown>>();
  private readonly abort = new AbortController();
  private stopped = false;
  private readonly lastRefresh = new Map<number, number>();
  /** R379: the refresh of each workspace that is running, shared by concurrent callers like a scan. */
  private readonly refreshing = new Map<number, { registeredAt: string; promise: Promise<void> }>();

  constructor(opts: WorkspaceRegistryOptions) {
    this.db = opts.db;
    this.dataDir = opts.dataDir;
    this.env = opts.env;
    this.now = opts.now ?? (() => new Date());
    this.scanFn = opts.scan ?? scanWorkspace;
    this.writeFileFn = opts.writeFile ?? ((path, text) => writeFileSync(path, text, { mode: 0o600 }));
    this.git = opts.git ?? runGit;
    this.log = opts.log ?? (() => {});
    this.notifyFn = opts.notify;
  }

  /** W1. Rejects with RegistryStoppedError after shutdown(), also when shutdown cut its first scan (R225). */
  async register(path: string): Promise<RegisterResult> {
    if (this.stopped) throw new RegistryStoppedError();
    const norm = await normalizeRoot(path);
    if (this.stopped) throw new RegistryStoppedError(); // shutdown came while the path was checked
    if (!norm.ok) return { ok: false, status: norm.error === "path_not_found" ? 404 : 400, error: norm.error };
    const root = norm.root;
    // R370: the data folder holds the access key and every stored session, and the analyzer reads the whole workspace.
    if (await foldersOverlap(root, this.dataDir.root)) return { ok: false, status: 400, error: "data_folder" };
    if (this.stopped) throw new RegistryStoppedError();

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

    // R181: one event for a registration whose row stays committed, also when its first scan fails or is cut by
    // shutdown; sent once that scan ends (it sends none itself). The row is this registration's while id and
    // registered_at match (R211).
    const committed = (): boolean => getWorkspace(this.db, id)?.registeredAt === at;
    let scan: ScanResult | null;
    try {
      scan = await this.startScan(getWorkspace(this.db, id)!, true);
    } catch (err) {
      if (committed()) this.emit(id);
      if (err instanceof RegistryStoppedError) throw err;
      this.log(`workspace scan failed ${codeOf(err)}`);
      return { ok: false, status: 500, error: "internal_error" };
    }
    const ws = getWorkspace(this.db, id);
    if (!ws || !scan || !committed()) return { ok: false, status: 500, error: "internal_error" };
    this.emit(id);
    return { ok: true, workspace: ws, scan };
  }

  /**
   * W2, R56: concurrent callers for one workspace share one run. Null when the workspace does not exist or is
   * deleted before the scan is stored (R211). Rejects with ScanTimeoutError when the time budget runs out (R226)
   * and with RegistryStoppedError after shutdown() (R225).
   */
  async scan(id: number): Promise<ScanResult | null> {
    if (this.stopped) throw new RegistryStoppedError();
    const ws = getWorkspace(this.db, id);
    if (!ws) return null;
    return this.startScan(ws, false);
  }

  /** R210, R212: a scan of this workspace is running. */
  scanning(id: number): boolean {
    return this.running.has(id);
  }

  private startScan(ws: WorkspaceRow, firstScan: boolean): Promise<ScanResult | null> {
    const shared = this.running.get(ws.id);
    if (shared && shared.registeredAt === ws.registeredAt) return shared.promise;
    // A deleted workspace's scan may still run under the same id (R211): it is not shared, and its end
    // leaves the new entry alone.
    const promise: Promise<ScanResult | null> = this.runScan(ws, firstScan).finally(() => {
      if (this.running.get(ws.id)?.promise === promise) this.running.delete(ws.id);
    });
    this.running.set(ws.id, { registeredAt: ws.registeredAt, promise });
    this.track(promise);
    return promise;
  }

  private async runScan(ws: WorkspaceRow, firstScan: boolean): Promise<ScanResult | null> {
    let outcome: ScanOutcome;
    try {
      outcome = await this.scanFn(ws.root, this.env, { ownerDefaults: ownerDefaults(this.db, ws.id), appWorktrees: this.appWorktrees(), signal: this.abort.signal });
    } catch (err) {
      // R225: shutdown aborted the scan's git.
      if (this.stopped || (err as { name?: unknown } | null)?.name === "AbortError") throw new RegistryStoppedError();
      throw err;
    }
    // R225: a scan that ends after shutdown saves nothing, even when its git was already done.
    if (this.stopped) throw new RegistryStoppedError();
    // R226: the first scan of a registration keeps what it found; a rescan keeps the stored repos instead.
    if (outcome.timedOut && !firstScan) throw new ScanTimeoutError();
    const result = firstScan ? outcome.result : await keepUnread(outcome, listRepos(this.db, ws.id), ws.root, { env: this.env, signal: this.abort.signal });
    if (this.stopped) throw new RegistryStoppedError();
    // R211: deleted meanwhile, or a new workspace got the id.
    if (getWorkspace(this.db, ws.id)?.registeredAt !== ws.registeredAt) return null;
    const at = this.now().toISOString();
    // R223: each outside copy with the key of the repo it belongs to.
    const outside = new Map<string, string>();
    for (const repo of result.repos) {
      for (const c of repo.copies) if (!isInsideOrEqual(c.path, ws.root) && !outside.has(c.path)) outside.set(c.path, repo.key);
    }
    this.db.exec("BEGIN");
    try {
      replaceRepos(this.db, ws.id, result, at);
      upsertOutsideCopies(this.db, ws.id, [...outside].map(([path, repoKey]) => ({ path, repoKey })), at);
      this.db.exec("COMMIT");
    } catch (err) {
      this.rollback();
      throw err;
    }
    if (!firstScan) this.emit(ws.id); // register sends the first scan's event
    return result;
  }

  /**
   * W8, R210: deletes the workspace when nothing uses it and the screen saw the current analysis count.
   * Synchronous from the checks to COMMIT, so no run or scan can start in between.
   */
  remove(id: number, expectedAnalyses: number, busy: (id: number) => boolean): RemoveResult {
    if (this.stopped) return { ok: false, status: 503, error: "server_stopping" };
    if (!getWorkspace(this.db, id)) return { ok: false, status: 404, error: "workspace_not_found" };
    if (busy(id)) return { ok: false, status: 409, error: "analysis_running" };
    if (this.scanning(id)) return { ok: false, status: 409, error: "scan_running" };
    const counts = workspaceCounts(this.db).get(id) ?? { analyses: 0, flows: 0 };
    if (counts.analyses !== expectedAnalyses) return { ok: false, status: 409, error: "analyses_changed", analyses: counts.analyses, flows: counts.flows };
    // R47 order: the file is rewritten from the table inside the transaction, before COMMIT.
    this.db.exec("BEGIN");
    try {
      deleteWorkspace(this.db, id);
    } catch (err) {
      this.rollback();
      this.log(`workspace delete failed ${codeOf(err)}`);
      return { ok: false, status: 500, error: "internal_error" };
    }
    try {
      this.writeWorkspacesFile();
    } catch (err) {
      this.rollback();
      this.log(`workspace delete failed ${codeOf(err)}`);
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
    this.lastRefresh.delete(id);
    this.emit(id);
    return { ok: true, deleted: { analyses: counts.analyses, flows: counts.flows } };
  }

  /**
   * W9, R212: a path that is one of the repo's copies becomes the owner's default; null goes back to the copy
   * R55 picks from the stored copies.
   */
  setDefaultCopy(id: number, repoKey: string, path: string | null, busy: (id: number) => boolean): SetDefaultResult {
    if (this.stopped) return { ok: false, status: 503, error: "server_stopping" };
    const ws = getWorkspace(this.db, id);
    if (!ws) return { ok: false, status: 404, error: "workspace_not_found" };
    if (busy(id)) return { ok: false, status: 409, error: "analysis_running" };
    if (this.scanning(id)) return { ok: false, status: 409, error: "scan_running" };
    const repo = listRepos(this.db, id).find((r) => r.key === repoKey);
    if (!repo) return { ok: false, status: 404, error: "repo_not_found" };
    if (path !== null) {
      if (!repo.copies.some((c) => c.path === path)) return { ok: false, status: 400, error: "copy_not_found" };
      setRepoDefaultCopy(this.db, id, repoKey, path, "owner");
    } else {
      setRepoDefaultCopy(this.db, id, repoKey, chooseDefaultCopy(repo.key, repo.copies, { root: ws.root }).path, "auto");
    }
    this.emit(id);
    return { ok: true, repos: listRepos(this.db, id) };
  }

  /**
   * R225: from this call on, register, scan, refresh, remove and default-copy changes are refused, and the git
   * calls of running scans and refreshes are aborted. The promise settles when those scans and refreshes end.
   */
  shutdown(): Promise<void> {
    this.stopped = true;
    this.abort.abort();
    return Promise.allSettled([...this.inflight]).then(() => undefined);
  }

  /** R377: the real path of the folder analyses make their temporary worktrees in. */
  private appWorktrees(): string {
    try {
      return realpathSync.native(this.dataDir.worktrees);
    } catch {
      return this.dataDir.worktrees;
    }
  }

  private track(p: Promise<unknown>): void {
    this.inflight.add(p);
    const forget = (): void => {
      this.inflight.delete(p);
    };
    p.then(forget, forget);
  }

  private emit(workspaceId: number): void {
    try {
      this.notifyFn?.({ kind: "workspace", data: { workspaceId } });
    } catch (err) {
      this.log(`workspace notify failed ${codeOf(err)}`);
    }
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
      out.push({ path: c.path, workspaceId: c.workspaceId });
    }
    return out;
  }

  /**
   * R56: adds worktrees made outside the root since the last look. A new one is added only when its
   * top level is its own folder and its common git dir is the default copy's (R53). Failed calls are
   * skipped; each call gets min(2 s, what is left of 3 s); once per 10 s per workspace. Each copy found is
   * stored with its repo's key (R223). Rejects with RegistryStoppedError after shutdown() (R225). A call made while
   * a refresh runs waits for that one (R379).
   */
  async refreshOutsideCopies(id: number): Promise<void> {
    if (this.stopped) throw new RegistryStoppedError();
    const ws = getWorkspace(this.db, id);
    if (!ws) return;
    const shared = this.refreshing.get(id);
    if (shared?.registeredAt === ws.registeredAt) return shared.promise;
    const promise: Promise<void> = this.runRefresh(ws).finally(() => {
      if (this.refreshing.get(id)?.promise === promise) this.refreshing.delete(id);
    });
    this.refreshing.set(id, { registeredAt: ws.registeredAt, promise });
    this.track(promise);
    return promise;
  }

  private async runRefresh(ws: WorkspaceRow): Promise<void> {
    const { id } = ws;
    const start = this.now().getTime();
    const last = this.lastRefresh.get(id);
    if (last !== undefined && start - last < REFRESH_INTERVAL_MS) return;
    this.lastRefresh.set(id, start);
    const signal = this.abort.signal;
    // null once the budget is spent: no call starts after that. R225: after shutdown no call starts, and an aborted one ends the refresh.
    const git = async (cwd: string, args: string[]): Promise<GitResult | null> => {
      if (signal.aborted) throw new RegistryStoppedError();
      const left = REFRESH_BUDGET_MS - (this.now().getTime() - start);
      if (left <= 0) return null;
      const r = await this.git(cwd, args, { env: this.env, timeoutMs: Math.min(REFRESH_CALL_MS, left), signal });
      if (!r.ok && r.reason === "aborted") throw new RegistryStoppedError();
      return r;
    };
    const appWorktrees = this.appWorktrees();
    // path -> stored repo key (null: stored before migration 6)
    const known = new Map(listOutsideCopies(this.db).filter((c) => c.workspaceId === id).map((c) => [c.path, c.repoKey] as const));
    const found = new Map<string, string>(); // path -> repo key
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
        if (isInsideOrEqual(real, ws.root) || isInsideOrEqual(real, appWorktrees)) continue;
        if (found.has(real)) continue;
        // R223: a stored copy with this repo's key needs no git call. A new one, or a stored one without a key or
        // with another repo's, takes this repo's key only after the R53 check: a deleted worktree's folder reused
        // by another repo is still listed by the old repo.
        if (known.get(real) === repo.key) {
          found.set(real, repo.key);
          continue;
        }
        if (common === undefined) {
          const c = await git(repo.defaultCopyPath, ["rev-parse", "--git-common-dir"]);
          if (c === null) break repos;
          const line = c.ok ? c.stdout.split("\n")[0] : "";
          common = line ? await realPathOrSelf(resolve(repo.defaultCopyPath, line)) : null;
        }
        if (common === null) continue;
        const check = await git(real, ["rev-parse", "--show-toplevel", "--git-common-dir"]);
        if (check === null) break repos;
        if (!check.ok) continue;
        const [top, wtCommon] = check.stdout.split("\n");
        if (!top || !wtCommon) continue;
        if ((await realPathOrSelf(top)) !== real || (await realPathOrSelf(resolve(real, wtCommon))) !== common) continue;
        found.set(real, repo.key);
      }
    }
    if (this.stopped) throw new RegistryStoppedError(); // R225: a cut refresh saves nothing
    // R211: deleted meanwhile, or a new workspace got the id.
    if (found.size === 0 || getWorkspace(this.db, id)?.registeredAt !== ws.registeredAt) return;
    upsertOutsideCopies(this.db, id, [...found].map(([path, repoKey]) => ({ path, repoKey })), this.now().toISOString());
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
