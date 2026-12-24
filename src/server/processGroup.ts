const KILL_GRACE_MS = 3000;

/** Whether a process of the group with this leader still runs. */
export function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Sends the signal to the group. False when there is none any more. */
export function signalGroup(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** SIGTERM the process group, SIGKILL after 3 seconds if it is still alive (R31, R82). Ignores pids that are not a real child group. */
export function killProcessGroup(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return;
  if (!signalGroup(pid, "SIGTERM")) return;
  setTimeout(() => {
    if (groupAlive(pid)) signalGroup(pid, "SIGKILL");
  }, KILL_GRACE_MS); // not unref'd: the process must stay alive until SIGKILL escalation fires (R31)
}
