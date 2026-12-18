import { stat } from "node:fs/promises";
import type { DatabaseSync } from "node:sqlite";
import type { RepoCodeState } from "../../shared/api";
import { listRepos } from "../store/workspaceStore";

/** The copy of a repo that the screen reads now. */
export interface ChosenCopy {
  root: string;
  /** True when it is the repo's default copy and not the copy the run read. */
  isDefault: boolean;
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * R126, R136: per repo, the run's own copy when it was not a temporary worktree and still exists, else the default copy.
 * null: the repo is no longer registered in the workspace, or neither folder exists.
 */
export async function chooseCopies(
  db: DatabaseSync,
  run: { workspaceId: number; repos: RepoCodeState[] },
  repoKeys: Iterable<string>,
): Promise<Map<string, ChosenCopy | null>> {
  const registered = new Map(listRepos(db, run.workspaceId).map((r) => [r.key, r.defaultCopyPath]));
  const runCopies = new Map(run.repos.map((r) => [r.repoKey, r]));

  const copyOf = new Map<string, ChosenCopy | null>();
  for (const repoKey of new Set(repoKeys)) {
    const defaultCopy = registered.get(repoKey);
    if (defaultCopy === undefined) {
      copyOf.set(repoKey, null);
      continue;
    }
    const own = runCopies.get(repoKey);
    if (own !== undefined && !own.usedTempWorktree && (await isDirectory(own.copyPath))) {
      copyOf.set(repoKey, { root: own.copyPath, isDefault: false });
    } else if (await isDirectory(defaultCopy)) {
      copyOf.set(repoKey, { root: defaultCopy, isDefault: defaultCopy !== own?.copyPath });
    } else {
      copyOf.set(repoKey, null);
    }
  }
  return copyOf;
}
