import { promises as fs } from "node:fs";
import { basename, dirname, join } from "node:path";
import { isOwnFolder } from "./regularFile";

const UUID_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const LONG_NAME = 200;

/** R57: the project folder name Claude Code uses for a working folder (non-alphanumerics become "-"). */
export function enc(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, "-");
}

export function projectsRoot(home: string): string {
  return join(home, ".claude", "projects");
}

/** R57: project folders whose name is enc(P), starts with enc(P) + "-", or is longer than 200 characters. */
export async function candidateProjectDirs(home: string, prefixes: string[]): Promise<string[]> {
  const root = projectsRoot(home);
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return []; // no projects folder (or unreadable): nothing to list
  }
  const encoded = prefixes.map(enc);
  return entries
    .filter((e) => e.isDirectory())
    .filter((e) => e.name.length > LONG_NAME || encoded.some((p) => e.name === p || e.name.startsWith(`${p}-`)))
    .map((e) => join(root, e.name))
    .sort();
}

export type SessionFiles = { ok: true; files: { id: string; file: string; hasSubagents: boolean }[] } | { ok: false };

const AGENT_FILE = /^agent-(.+)\.jsonl$/;
const SUBAGENT_FOLDER_DEPTH = 3; // R57: subagents/a/b/c/agent-<id>.jsonl is the deepest file read
const MAX_SUBAGENT_FILES = 10_000; // R57: per session

type AgentFileFound = { agentId: string; folder: string; rel: string; depth: number };

/**
 * R57: walks the `subagents/` of a session's folder breadth-first, names in sorted order, down to 3 folder levels below it,
 * without following symbolic links, and calls `onFile` for each `agent-<id>.jsonl` regular file
 * (`rel` is its path relative to `subagents/`) until `onFile` returns false. Meta (`.meta.json`)
 * and `journal` files do not match. Folders that cannot be read are skipped.
 */
async function walkSubagentFiles(sessionDir: string, onFile: (f: AgentFileFound) => boolean): Promise<void> {
  const dir = join(sessionDir, "subagents");
  // R381: no link is followed on the way to the first folder either.
  if (!(await isOwnFolder(sessionDir)) || !(await isOwnFolder(dir))) return;
  let level: { abs: string; rel: string }[] = [{ abs: dir, rel: "" }];
  for (let depth = 0; level.length > 0; depth++) {
    const next: { abs: string; rel: string }[] = [];
    for (const folder of level) {
      let entries;
      try {
        entries = await fs.readdir(folder.abs, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const e of entries) {
        const rel = folder.rel === "" ? e.name : `${folder.rel}/${e.name}`;
        if (e.isDirectory()) {
          if (depth < SUBAGENT_FOLDER_DEPTH) next.push({ abs: join(folder.abs, e.name), rel });
          continue;
        }
        const m = e.isFile() ? AGENT_FILE.exec(e.name) : null;
        if (m && !onFile({ agentId: m[1]!, folder: folder.abs, rel, depth })) return;
      }
    }
    level = next;
  }
}

async function hasSubagentFiles(dir: string, id: string): Promise<boolean> {
  let found = false;
  await walkSubagentFiles(join(dir, id), () => {
    found = true;
    return false; // the first one is enough
  });
  return found;
}

/** R57: the `<UUID>.jsonl` files directly under a project folder. `ok: false` when the folder cannot be listed. */
export async function sessionFilesIn(dir: string): Promise<SessionFiles> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return { ok: false };
  }
  const files: { id: string; file: string; hasSubagents: boolean }[] = [];
  for (const e of entries) {
    const m = e.isFile() ? UUID_FILE.exec(e.name) : null;
    if (!m) continue;
    files.push({ id: m[1]!, file: join(dir, e.name), hasSubagents: await hasSubagentFiles(dir, m[1]!) });
  }
  files.sort((a, b) => (a.file < b.file ? -1 : 1));
  return { ok: true, files };
}

/**
 * R57: the `agent-<id>.jsonl` files of a session (in `subagents/` and up to 3 folder levels below
 * it), sorted by agent id; each meta file is `agent-<id>.meta.json` in the same folder. Collecting
 * stops after `maxFiles` files (default 10,000). An id found more than once keeps the shallower
 * file, and at equal depth the lexicographically first relative path.
 */
export async function subagentFilesOf(
  sessionFile: string,
  opts: { maxFiles?: number } = {},
): Promise<{ agentId: string; file: string; metaFile: string }[]> {
  const dir = join(dirname(sessionFile), basename(sessionFile, ".jsonl"));
  const max = opts.maxFiles ?? MAX_SUBAGENT_FILES;
  const best = new Map<string, AgentFileFound>();
  let count = 0;
  await walkSubagentFiles(dir, (f) => {
    count++;
    const cur = best.get(f.agentId);
    if (!cur || f.depth < cur.depth || (f.depth === cur.depth && f.rel < cur.rel)) best.set(f.agentId, f);
    return count < max;
  });
  return [...best.values()]
    .map((f) => ({ agentId: f.agentId, file: join(f.folder, `agent-${f.agentId}.jsonl`), metaFile: join(f.folder, `agent-${f.agentId}.meta.json`) }))
    .sort((a, b) => (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0));
}
