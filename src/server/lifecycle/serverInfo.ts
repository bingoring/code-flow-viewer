import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { z } from "zod";

export const ServerInfoSchema = z.object({
  app: z.literal("code-flow-viewer"),
  version: z.string(),
  instanceId: z.string().min(1),
  pid: z.number().int().positive(),
  port: z.number().int().min(1).max(65535),
  key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  startedAt: z.iso.datetime(),
});

export type ServerInfo = z.infer<typeof ServerInfoSchema>;

/** Missing, unparsable or foreign files all read as "no server info" (null). */
export function readServerInfo(file: string): ServerInfo | null {
  try {
    const parsed = ServerInfoSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Atomic write: temp file with mode 0600, then rename (R9). One that cannot be put in its place is not left behind: it has the key. */
export function writeServerInfo(file: string, info: ServerInfo): void {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(info), { mode: 0o600 });
  try {
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Removes the file only when it still belongs to this instance (R11). */
export function removeServerInfoIfOwned(file: string, instanceId: string): boolean {
  const current = readServerInfo(file);
  if (!current || current.instanceId !== instanceId) return false;
  rmSync(file, { force: true });
  return true;
}
