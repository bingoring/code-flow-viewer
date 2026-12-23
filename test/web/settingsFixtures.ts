// Invented repos, scans and a status for the settings tests (2-6 task 11). No real repo, path or session id.
import type { ProbeResult, ScanResult, StatusResponse } from "../../src/shared/api";

export type Repo = ScanResult["repos"][number];

const ROOT = "/home/dev/projects/shop";

/** Two copies, the default chosen automatically. */
export const WEB: Repo = {
  key: "github.com/example/shop-web",
  displayName: "web",
  defaultCopyPath: `${ROOT}/web`,
  defaultCopyBy: "auto",
  copies: [
    { path: `${ROOT}/web`, kind: "checkout", branch: "main" },
    { path: "/home/dev/projects/shop-web-fix", kind: "worktree", branch: "fix/cart-total" },
  ],
};

/** Two copies, the owner chose the one outside the workspace. */
export const API: Repo = {
  key: "github.com/example/shop-api",
  displayName: "api",
  defaultCopyPath: "/home/dev/worktrees/shop-api-coupon",
  defaultCopyBy: "owner",
  copies: [
    { path: `${ROOT}/api`, kind: "checkout", branch: "main" },
    { path: "/home/dev/worktrees/shop-api-coupon", kind: "worktree", branch: "feat/coupon" },
  ],
};

/** One copy and no remote: its key is that of its root commit. */
export const DOCS: Repo = {
  key: "root:0f3a9c2e7b1d4a5c6e8f0a1b2c3d4e5f6a7b8c9d",
  displayName: "docs",
  defaultCopyPath: `${ROOT}/docs`,
  defaultCopyBy: "auto",
  copies: [{ path: `${ROOT}/docs`, kind: "checkout", branch: null }],
};

export const scan = (over: Partial<ScanResult> = {}): ScanResult => ({ repos: [WEB, API, DOCS], skipped: [], truncated: false, ...over });

/** A probe that passed: 2026-12-18 09:12:05 in Seoul, 4.2 s. */
export const PASSED: ProbeResult = {
  startedAt: "2026-12-18T00:12:01.000Z",
  finishedAt: "2026-12-18T00:12:05.200Z",
  claudePath: "/home/dev/.local/bin/claude",
  claudeVersion: "2.4.1",
  outcome: "ok",
  detail: null,
  durationMs: 4_200,
  toolCalls: 0,
  login: null,
};

export const STATUS: StatusResponse = {
  app: "code-flow-viewer",
  version: "0.6.0",
  instanceId: "i-1",
  startedAt: "2026-12-17T23:55:00.000Z",
  dataDir: "/home/dev/.code-flow-viewer",
  schemaVersion: 6,
  sessionStartEvents: 31,
  probeRunning: false,
  lastProbe: null,
  activeRun: null,
};
