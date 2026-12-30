import { allowlistedEnv } from "../env";
import { isDirectory } from "../flow/copies";
import { claudeVersion, findClaude, isVersionAtLeast, MIN_CLAUDE_VERSION } from "./claudeBinary";

/** What a job needs before its first call: its folder, and a claude that is new enough. What it answers after an abort is of no use. */
export async function checkStart(
  workspaceRoot: string,
  o: { env: NodeJS.ProcessEnv; claudeFallbacks?: string[]; signal: AbortSignal },
): Promise<{ ok: true; claudePath: string; version: string } | { ok: false; detail: string }> {
  // spawn() in a folder that is gone fails with the ENOENT of a missing program.
  if (!(await isDirectory(workspaceRoot))) return { ok: false, detail: "작업 폴더가 없습니다. 지웠거나 옮겼는지 확인하세요." };
  const claudePath = findClaude(o.env, o.claudeFallbacks);
  if (claudePath === null) return { ok: false, detail: "claude 실행 파일을 찾지 못했습니다." };
  const version = await claudeVersion(claudePath, allowlistedEnv(o.env), o.signal);
  if (version === null || !isVersionAtLeast(version, MIN_CLAUDE_VERSION)) {
    return { ok: false, detail: `Claude Code ${MIN_CLAUDE_VERSION} 이상이 필요합니다(지금: ${version ?? "알 수 없음"}).` };
  }
  return { ok: true, claudePath, version };
}
