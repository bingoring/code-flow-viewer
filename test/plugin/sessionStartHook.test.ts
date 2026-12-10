import { afterEach, beforeEach, expect, it } from "vitest";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

function hook(projectDir?: string, cwd?: string) {
  return runProcess("/bin/sh", [`${process.cwd()}/plugin/hooks/session-start.sh`], {
    env: projectDir ? { ...t.env, CLAUDE_PROJECT_DIR: projectDir } : t.env,
    cwd,
    input: '{"session_id":"s1","source":"startup"}',
  });
}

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
  expect(readdirSync(inbox).filter((f) => f !== "rejected")[0]).toMatch(/^session-start-\d+-\d+\.json$/);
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
  expect(readdirSync(inbox)).toEqual(["rejected"].filter((n) => existsSync(`${inbox}/${n}`)));
  rmSync(dataRoot, { recursive: true });
  expect((await hook(`${ws}/api`)).code).toBe(0);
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
