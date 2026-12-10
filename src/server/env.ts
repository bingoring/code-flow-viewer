export const ENV_ALLOWLIST = ["HOME", "USER", "LOGNAME", "PATH", "LANG", "TMPDIR", "SHELL"] as const;

/** Environment for detached servers and analyzers: only the allowlisted variables (R4). */
export function allowlistedEnv(src: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ENV_ALLOWLIST) {
    const v = src[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}
