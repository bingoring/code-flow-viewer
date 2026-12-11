import { promises as fs } from "node:fs";
import { basename, dirname, join } from "node:path";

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

async function hasSubagentFiles(dir: string, id: string): Promise<boolean> {
  try {
    const subs = await fs.readdir(join(dir, id, "subagents"), { withFileTypes: true });
    return subs.some((e) => e.isFile() && /^agent-.+\.jsonl$/.test(e.name));
  } catch {
    return false;
  }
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

/** R57: the `agent-<id>.jsonl` files of a session, sorted by agent id. */
export async function subagentFilesOf(sessionFile: string): Promise<{ agentId: string; file: string; metaFile: string }[]> {
  const dir = join(dirname(sessionFile), basename(sessionFile, ".jsonl"), "subagents");
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: { agentId: string; file: string; metaFile: string }[] = [];
  for (const e of entries) {
    const m = e.isFile() ? /^agent-(.+)\.jsonl$/.exec(e.name) : null;
    if (m) out.push({ agentId: m[1]!, file: join(dir, e.name), metaFile: join(dir, `agent-${m[1]!}.meta.json`) });
  }
  return out.sort((a, b) => (a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0));
}
