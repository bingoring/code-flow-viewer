import { describe, it, expect, afterEach } from "vitest";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { runGit } from "../../../src/server/git/git";

let t: TestHome;
afterEach(() => t?.cleanup());
const fakeGit = (body: string): void => {
  const f = join(t.fakeBin, "git");
  writeFileSync(f, `#!/bin/sh\n${body}\n`);
  chmodSync(f, 0o755);
};

describe("runGit (R49)", () => {
  it("R49: args start with --no-optional-locks -C <cwd>, env is allowlisted plus git variables", async () => {
    t = makeTestHome();
    fakeGit('echo "$@"\necho "$GIT_OPTIONAL_LOCKS $GIT_TERMINAL_PROMPT $LC_ALL $FOO"');
    const dir = t.home;
    const r = await runGit(dir, ["status"], { env: { ...t.env, FOO: "leak" } });
    expect(r).toEqual({ ok: true, stdout: `--no-optional-locks -C ${dir} status\n0 0 C \n` });
  });
  it("R49: a failing command returns ok:false reason exit with its code, without throwing", async () => {
    t = makeTestHome();
    fakeGit("exit 3");
    expect(await runGit(t.home, ["x"], { env: t.env })).toEqual({ ok: false, reason: "exit", code: 3 });
  });
  it("R49: a slow command returns reason timeout", async () => {
    t = makeTestHome();
    fakeGit("sleep 5");
    expect(await runGit(t.home, ["x"], { env: t.env, timeoutMs: 200 })).toEqual({ ok: false, reason: "timeout", code: null });
  });
  it("R49: more than 1 MiB of output returns reason output_limit", async () => {
    t = makeTestHome();
    fakeGit("head -c 1100000 /dev/zero | tr '\\0' a");
    expect(await runGit(t.home, ["x"], { env: t.env })).toEqual({ ok: false, reason: "output_limit", code: null });
  });
  it("R49: a missing git binary returns reason spawn", async () => {
    t = makeTestHome();
    expect(await runGit(t.home, ["x"], { env: { ...t.env, PATH: join(t.home, "empty") } })).toEqual({ ok: false, reason: "spawn", code: null });
  });
});
