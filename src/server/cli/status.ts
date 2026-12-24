import type { DataDir } from "../dataDir";
import { findServer, SILENT } from "./client";
import { describeError } from "./errors";

export async function statusCommand(opts: { d: DataDir; out: (line: string) => void }): Promise<number> {
  try {
    const found = await findServer(opts.d, 0);
    opts.out(found.kind === "answers" ? JSON.stringify(found.health) : found.kind === "silent" ? SILENT : "서버가 꺼져 있습니다.");
    return 0;
  } catch (err) {
    opts.out(`code-flow-viewer 오류: ${describeError(err)}`);
    return 1;
  }
}
