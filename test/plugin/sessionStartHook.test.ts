import { afterEach, beforeEach, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { makeTestHome, type TestHome } from "../helpers/testHome";
import { runProcess } from "../helpers/proc";
import { SessionStartEventFileSchema } from "../../src/server/inbox";

let t: TestHome;
let ws: string;
let dataRoot: string;
let inbox: string;

async function git(cwd: string, args: string[]): Promise<void> {
  const r = await runProcess("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    env: { ...t.env, GIT_CONFIG_NOSYSTEM: "1" },
    cwd,
  });
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
}

async function mkRepo(dir: string, branch: string, commit = true): Promise<void> {
  mkdirSync(dir, { recursive: true });
  await git(dir, ["init", "-q", "-b", branch]);
  if (commit) await git(dir, ["commit", "-q", "--allow-empty", "-m", "c1"]);
}

const HOOK_INPUT = '{"session_id":"s1","source":"startup"}';

function hook(projectDir?: string, cwd?: string, input: string = HOOK_INPUT, env: NodeJS.ProcessEnv = t.env) {
  return runProcess("/bin/sh", [`${process.cwd()}/plugin/hooks/session-start.sh`], {
    env: projectDir ? { ...env, CLAUDE_PROJECT_DIR: projectDir } : env,
    cwd,
    input,
  });
}

const inboxFiles = () => readdirSync(inbox).filter((f) => f !== "rejected");

function onlyEvent() {
  const files = readdirSync(inbox).filter((f) => f.endsWith(".json"));
  expect(files).toHaveLength(1);
  return SessionStartEventFileSchema.parse(JSON.parse(readFileSync(`${inbox}/${files[0]}`, "utf8")));
}

beforeEach(async () => {
  t = makeTestHome();
  ws = `${t.home}/ws`;
  dataRoot = `${t.home}/.code-flow-viewer`;
  inbox = `${dataRoot}/inbox`;
  mkdirSync(inbox, { recursive: true });
  writeFileSync(`${dataRoot}/workspaces`, `${ws}\n`);
  await mkRepo(`${ws}/api`, "main");
  await mkRepo(`${ws}/web`, "feature/x");
  await mkRepo(`${ws}/empty`, "main", false);
  await mkRepo(`${ws}/.hidden`, "main");
  mkdirSync(`${ws}/my notes`, { recursive: true });
});
afterEach(() => t.cleanup());

it("writes one event for the matching workspace, skipping non-git folders and empty repos (R36)", async () => {
  const r = await hook(`${ws}/api`);
  expect([r.code, r.stdout, r.stderr]).toEqual([0, "", ""]);
  expect(readdirSync(inbox)[0]).toMatch(/^session-start-\d+-\d+\.json$/);
  const ev = onlyEvent();
  expect(ev).toMatchObject({ workspace: ws, cwd: `${ws}/api`, hookInput: { session_id: "s1" } });
  expect(ev.repos.map((x) => [x.path, x.branch]).sort()).toEqual([[`${ws}/api`, "main"], [`${ws}/web`, "feature/x"]]);
  expect(ev.repos.every((x) => /^[0-9a-f]{40}$/.test(x.head))).toBe(true);
  expect(readdirSync(inbox).some((f) => f.endsWith(".tmp"))).toBe(false);
});

it("uses PWD when CLAUDE_PROJECT_DIR is missing", async () => {
  expect((await hook(undefined, `${ws}/web`)).code).toBe(0);
  expect(onlyEvent().cwd).toBe(`${ws}/web`);
});

it("escapes quotes and backslashes, and skips paths with control characters", async () => {
  await mkRepo(`${ws}/a"b`, "main");
  await mkRepo(`${ws}/c\\d`, "main");
  await mkRepo(`${ws}/"bad\nname"`, "main");
  expect((await hook(`${ws}/api`)).code).toBe(0);
  const paths = onlyEvent().repos.map((x) => x.path);
  expect(paths).toEqual(expect.arrayContaining([`${ws}/a"b`, `${ws}/c\\d`]));
  expect(paths.some((p) => p.includes("\n"))).toBe(false);
});

it("skips repos whose names contain a tab, CR or DEL", async () => {
  for (const n of ["t\tb", "c\rr", "d\x7fl"]) await mkRepo(`${ws}/${n}`, "main");
  expect((await hook(`${ws}/api`)).code).toBe(0);
  expect(onlyEvent().repos.map((x) => x.path).sort()).toEqual([`${ws}/api`, `${ws}/web`]);
});

it("still writes a valid event when jq is not on PATH (R36)", async () => {
  const bin = `${t.home}/tool-bin`;
  mkdirSync(bin);
  for (const tool of ["git", "sed", "grep", "cat", "date", "mv", "rm", "mkdir", "dirname", "env"]) {
    for (const d of ["/usr/bin", "/bin"]) {
      if (existsSync(`${d}/${tool}`)) {
        symlinkSync(`${d}/${tool}`, `${bin}/${tool}`);
        break;
      }
    }
  }
  const env = { ...t.env, PATH: bin };
  expect(existsSync(`${bin}/jq`)).toBe(false);
  const r = await hook(`${ws}/api`, undefined, HOOK_INPUT, env);
  expect([r.code, r.stdout, r.stderr]).toEqual([0, "", ""]);
  expect(onlyEvent()).toMatchObject({ workspace: ws, hookInput: { session_id: "s1", source: "startup" } });
});

it("writes nothing for empty stdin or stdin that is not an object", async () => {
  for (const input of ["", "  \n", "not json", "[1]", '{"session_id":"s1"', 'x{"session_id":"s1"}']) {
    expect((await hook(`${ws}/api`, undefined, input)).code).toBe(0);
  }
  expect(inboxFiles()).toEqual([]);
});

it("keeps stdin as-is when it is a padded object", async () => {
  expect((await hook(`${ws}/api`, undefined, '\n  {"session_id":"s1"}  \n')).code).toBe(0);
  expect(onlyEvent().hookInput).toEqual({ session_id: "s1" });
});

it("writes nothing when the data folder exists but workspaces does not", async () => {
  rmSync(`${dataRoot}/workspaces`);
  expect((await hook(`${ws}/api`)).code).toBe(0);
  expect(readdirSync(inbox)).toEqual([]);
});

it("counts W itself as a repo and reports a detached HEAD with an empty branch", async () => {
  const w = `${t.home}/solo`;
  await mkRepo(w, "main");
  await git(w, ["checkout", "-q", "--detach"]);
  writeFileSync(`${dataRoot}/workspaces`, `${w}\n`);
  expect((await hook(w)).code).toBe(0);
  expect(onlyEvent().repos).toMatchObject([{ path: w, branch: "" }]);
});

it("matches a workspaces line with a trailing slash and CRLF", async () => {
  writeFileSync(`${dataRoot}/workspaces`, `${ws}/\r\n`);
  expect((await hook(`${ws}/api`)).code).toBe(0);
  expect(onlyEvent().workspace).toBe(ws);
});

it("does not report an enclosing repo's HEAD for a broken .git subfolder", async () => {
  await mkRepo(ws, "main");
  mkdirSync(`${ws}/broken`);
  mkdirSync(`${ws}/broken/.git`);
  expect((await hook(`${ws}/api`)).code).toBe(0);
  expect(onlyEvent().repos.map((x) => x.path)).not.toContain(`${ws}/broken`);
});

it("handles a workspace path with spaces", async () => {
  const w = `${t.home}/my ws`;
  await mkRepo(`${w}/a`, "main");
  writeFileSync(`${dataRoot}/workspaces`, `${w}\n`);
  expect((await hook(`${w}/a`)).code).toBe(0);
  expect(onlyEvent()).toMatchObject({ workspace: w, repos: [{ path: `${w}/a` }] });
});

it("writes nothing outside workspaces, for prefix look-alikes, or without a data folder", async () => {
  expect((await hook("/tmp/elsewhere")).code).toBe(0);
  expect((await hook(`${ws}2/api`)).code).toBe(0);
  expect(readdirSync(inbox)).toEqual([]);
  rmSync(dataRoot, { recursive: true });
  expect((await hook(`${ws}/api`)).code).toBe(0);
  expect(existsSync(dataRoot)).toBe(false);
});

it("reads all of stdin before anything else, even without a data folder (W7)", async () => {
  rmSync(dataRoot, { recursive: true });
  const child = spawn("/bin/sh", [`${process.cwd()}/plugin/hooks/session-start.sh`], {
    env: { ...t.env, CLAUDE_PROJECT_DIR: `${ws}/api` },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.on("data", (b: Buffer) => (stdout += b));
  let stdinError: string | null = null;
  // The writer must see its whole input taken: no EPIPE from a hook that exited without reading it.
  const written = new Promise<boolean>((resolve) => {
    child.stdin.on("finish", () => resolve(true));
    child.stdin.on("error", (e: NodeJS.ErrnoException) => { stdinError = e.code ?? e.message; resolve(false); });
  });
  child.stdin.end(Buffer.alloc(1 << 20, "{")); // 1 MB: far more than a pipe holds
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  const allWritten = await written;
  expect([code, stdout, stdinError]).toEqual([0, "", null]);
  expect(allWritten).toBe(true);
  expect(existsSync(dataRoot)).toBe(false);
});

it("exits 0 silently on bad stdin", async () => {
  const r = await runProcess("/bin/sh", [`${process.cwd()}/plugin/hooks/session-start.sh`], {
    env: { ...t.env, CLAUDE_PROJECT_DIR: `${ws}/api` },
    input: "not json",
  });
  expect([r.code, r.stdout, r.stderr]).toEqual([0, "", ""]);
  expect(readdirSync(inbox)).toEqual([]);
});
