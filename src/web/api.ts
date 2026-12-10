import type { ProbeResult, StatusResponse } from "../shared/api";

export type StatusOutcome = { kind: "ok"; status: StatusResponse } | { kind: "no_session" } | { kind: "error" };

export async function fetchStatus(): Promise<StatusOutcome> {
  try {
    const res = await fetch("/api/status", { credentials: "same-origin" });
    if (res.status === 401) return { kind: "no_session" };
    if (!res.ok) return { kind: "error" };
    return { kind: "ok", status: (await res.json()) as StatusResponse };
  } catch {
    return { kind: "error" };
  }
}

/** Runs the analyzer probe. On failure `error` is the HTTP status as text, or "network". */
export async function runProbe(): Promise<ProbeResult | { error: string }> {
  try {
    const res = await fetch("/api/analyzer/probe", { method: "POST", credentials: "same-origin" });
    if (!res.ok) return { error: String(res.status) };
    return (await res.json()) as ProbeResult;
  } catch {
    return { error: "network" };
  }
}
