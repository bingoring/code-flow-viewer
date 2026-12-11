import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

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
    GIT_AUTHOR_DATE: "2024-01-01T00:00:00Z",
    GIT_COMMITTER_DATE: "2024-01-01T00:00:00Z",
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
