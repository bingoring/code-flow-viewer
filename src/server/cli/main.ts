import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appVersion } from "../../shared/version";
import { startServer } from "../serve";

async function serve(): Promise<number> {
  const server = await startServer({
    home: homedir(), // R1: the only place that reads the real home
    version: appVersion(),
    webDir: join(dirname(fileURLToPath(import.meta.url)), "web"), // R33
  });
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => void server.stop(sig));
  await server.done;
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const [command] = argv;
  if (command === "serve") {
    try {
      return await serve();
    } catch (err) {
      process.stdout.write(`${new Date().toISOString()} server failed to start: ${(err as Error).message}\n`);
      return 1;
    }
  }
  console.error(`code-flow-viewer 오류: 알 수 없는 명령입니다: ${command ?? ""}`);
  return 1;
}

// Run only as the entry file (the bundle), not when imported by tests.
const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
