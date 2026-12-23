import { join, relative } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import type { RepoCodeState, SessionRead } from "../../shared/api";
import { isInsideOrEqual } from "../paths";
import type { StoredBatch } from "../store/partialStore";

// R303, R312: what a run read of its session, kept whole. Reading the session file again would not give the same: its
// subagents' files grow, and the edits are computed from backups that Claude Code may have removed.

/** Everything writeRunInputs takes from the session. */
export interface SessionInputs {
  session: SessionRead;
  resultTexts: Map<string, string>;
  cwdByToolUseId: Map<string, string | null>;
}

interface Stored {
  v: 1;
  session: SessionRead;
  resultTexts: [string, string][];
  cwds: [string, string | null][];
}

/** A session can be tens of megabytes: the compression, which takes the longest, is off the main thread. */
export async function encodeSession(s: SessionInputs): Promise<Uint8Array> {
  const stored: Stored = { v: 1, session: s.session, resultTexts: [...s.resultTexts], cwds: [...s.cwdByToolUseId] };
  return promisify(gzip)(Buffer.from(JSON.stringify(stored), "utf8"));
}

/** Rejects when the bytes are not what encodeSession wrote. */
export async function decodeSession(gz: Uint8Array): Promise<SessionInputs> {
  const stored = JSON.parse((await promisify(gunzip)(gz)).toString("utf8")) as Stored;
  if (stored.v !== 1) throw new Error("unknown stored session version");
  return { session: stored.session, resultTexts: new Map(stored.resultTexts), cwdByToolUseId: new Map(stored.cwds) };
}

/**
 * A batch result with no path of a temporary worktree: that folder goes with its run. The base copy is another name of
 * the same place for the merge (R97).
 */
export function withoutTempPaths(batch: StoredBatch, copies: RepoCodeState[]): StoredBatch {
  const temps = copies.filter((c) => c.usedTempWorktree);
  if (temps.length === 0) return batch;
  const pathOf = (path: string): string => {
    const c = temps.find((t) => isInsideOrEqual(path, t.copyPath));
    return c === undefined ? path : join(c.baseCopyPath, relative(c.copyPath, path));
  };
  const activities = batch.value.activities.map((a) => ({ ...a, targets: a.targets.map((t) => ({ ...t, path: pathOf(t.path) })) }));
  return { ...batch, value: { activities } };
}
