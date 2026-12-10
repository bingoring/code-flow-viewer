import type { DataDir } from "../dataDir";
import { readServerInfo } from "../lifecycle/serverInfo";
import { health } from "./client";

export async function statusCommand(opts: { d: DataDir; out: (line: string) => void }): Promise<number> {
  const info = readServerInfo(opts.d.serverJson);
  const h = info ? await health(info) : null;
  opts.out(h ? JSON.stringify(h) : "서버가 꺼져 있습니다.");
  return 0;
}
