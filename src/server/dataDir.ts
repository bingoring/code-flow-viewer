import { chmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface DataDir {
  root: string;
  db: string;
  serverJson: string;
  startLock: string;
  /** R382. */
  instanceLock: string;
  inbox: string;
  inboxRejected: string;
  workspaces: string;
  runs: string;
  worktrees: string;
  logs: string;
  serverLog: string;
}

/** The caller passes the home directory; only the CLI entry reads the OS home directory (R1). */
export function dataDirPaths(home: string): DataDir {
  const root = join(home, ".code-flow-viewer");
  const inbox = join(root, "inbox");
  const logs = join(root, "logs");
  return {
    root,
    db: join(root, "cfv.db"),
    serverJson: join(root, "server.json"),
    startLock: join(root, "start.lock"),
    instanceLock: join(root, "server.lock"),
    inbox,
    inboxRejected: join(inbox, "rejected"),
    workspaces: join(root, "workspaces"),
    runs: join(root, "runs"),
    worktrees: join(root, "worktrees"),
    logs,
    serverLog: join(logs, "server.log"),
  };
}

export function ensureDataDir(d: DataDir): void {
  for (const dir of [d.root, d.inbox, d.inboxRejected, d.runs, d.worktrees, d.logs]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  if ((statSync(d.root).mode & 0o777) !== 0o700) chmodSync(d.root, 0o700);
  try {
    writeFileSync(d.workspaces, "", { flag: "wx", mode: 0o600 });
  } catch (e) {
    // Two open commands may create it at the same time.
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
}
