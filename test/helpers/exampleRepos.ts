import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Creates a git repo at dir with one commit (fixed author and date, R80). The message is `init <folder name>` so different repos get different root commits. */
export function makeGitRepo(
  dir: string,
  files: Record<string, string>,
  opts: { env?: NodeJS.ProcessEnv; origin?: string } = {},
): void {
  const env: NodeJS.ProcessEnv = {
    ...(opts.env ?? { PATH: process.env.PATH, HOME: dir }),
    GIT_AUTHOR_NAME: "Example",
    GIT_AUTHOR_EMAIL: "example@example.com",
    GIT_COMMITTER_NAME: "Example",
    GIT_COMMITTER_EMAIL: "example@example.com",
    GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const git = (...args: string[]): void => {
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env, stdio: "pipe" });
  };
  mkdirSync(dir, { recursive: true });
  git("init", "-q", "-b", "main");
  if (opts.origin) git("remote", "add", "origin", opts.origin);
  for (const [name, content] of Object.entries(files)) {
    const f = join(dir, name);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, content);
  }
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", `init ${basename(dir)}`);
}

const SHOP_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "examples", "shop");

function listFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? listFiles(p) : [p];
  });
}

/** Copies examples/shop/<name> to baseDir/<name> for the three repos and commits each as a git repo (R79, R80). */
export function materializeShop(baseDir: string, env?: NodeJS.ProcessEnv): { web: string; api: string; worker: string } {
  const make = (name: string): string => {
    const src = join(SHOP_DIR, name);
    const files: Record<string, string> = {};
    for (const f of listFiles(src)) files[relative(src, f)] = readFileSync(f, "utf8");
    const dir = join(baseDir, name);
    makeGitRepo(dir, files, { env });
    return dir;
  };
  return { web: make("example-web"), api: make("example-api"), worker: make("example-worker") };
}
