import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appVersion } from "../../shared/version";
import { dataDirPaths, ensureDataDir } from "../dataDir";
import { startServer } from "../serve";
import { dataDirFailure } from "./errors";
import { openCommand } from "./open";
import { statusCommand } from "./status";
import { stopCommand } from "./stop";

async function serve(): Promise<number> {
  // R386: a log line that cannot be written (the disk is full) is lost; it must not end the server and its analysis.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  const server = await startServer({
    home: homedir(), // R1: the only place that reads the real home
    version: appVersion(),
    env: process.env,
    webDir: join(dirname(fileURLToPath(import.meta.url)), "web"), // R33
    onReady: (stop) => {
      for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => void stop(sig));
    },
  });
  await server.done;
  // R11: ending on its own, Node closes its signal watchers a few milliseconds before the process is gone, and a
  // SIGTERM in that gap would end it by signal instead of with code 0. beforeExit comes once nothing is left to do
  // (the SIGKILL timer of R31 and log writes included); exiting from there skips that teardown.
  process.once("beforeExit", (code) => process.exit(code));
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === "serve") {
    try {
      return await serve();
    } catch (err) {
      process.stdout.write(`${new Date().toISOString()} server failed to start: ${(err as Error).message}\n`);
      return 1;
    }
  }
  if (command === "open" || command === "stop" || command === "status") {
    const serverScript = fileURLToPath(import.meta.url);
    const d = dataDirPaths(homedir()); // R1
    const out = (line: string): void => void process.stdout.write(`${line}\n`);
    try {
      ensureDataDir(d);
    } catch (err) {
      // R38: e.g. ~/.code-flow-viewer is a file, or HOME cannot be written.
      out(`code-flow-viewer 오류: ${dataDirFailure(err).message}`);
      return 1;
    }
    if (command === "open") return openCommand({ d, version: appVersion(), serverScript, env: process.env, out });
    if (command === "status") return statusCommand({ d, out });
    return stopCommand({ d, force: rest.includes("--force"), launcherPath: join(dirname(dirname(serverScript)), "bin", "cfv"), out });
  }
  console.error(`code-flow-viewer 오류: 알 수 없는 명령입니다: ${command ?? ""}`);
  return 1;
}

// Run only as the entry file (the bundle), not when imported by tests.
const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
