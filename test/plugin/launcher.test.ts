import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { makeTestHome, type TestHome } from "../helpers/testHome";
import { runProcess } from "../helpers/proc";

let t: TestHome;
let root: string;

function fakeNode(dir: string, major: number, label: string): void {
  mkdirSync(dir, { recursive: true });
  const f = `${dir}/node`;
  writeFileSync(f, `#!/bin/sh\nif [ "$1" = "-p" ]; then echo ${major}; else echo "${label} $*"; fi\n`);
  chmodSync(f, 0o755);
}

beforeEach(() => {
  t = makeTestHome();
  root = `${t.home}/plugin-root`;
  mkdirSync(`${root}/bin`, { recursive: true });
  mkdirSync(`${root}/dist`);
  copyFileSync("plugin/bin/cfv", `${root}/bin/cfv`);
  chmodSync(`${root}/bin/cfv`, 0o755);
});
afterEach(() => t.cleanup());

describe("launcher", () => {
  it("explains a missing build (R37)", async () => {
    const r = await runProcess("/bin/sh", [`${root}/bin/cfv`, "status"], { env: t.env });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("pnpm install && pnpm build");
  });

  it("passes arguments to dist/server.mjs with a Node 24+ found on PATH", async () => {
    writeFileSync(`${root}/dist/server.mjs`, 'console.log(process.argv.slice(2).join(" "))');
    expect((await runProcess("/bin/sh", [`${root}/bin/cfv`, "open", "x"], { env: t.env })).stdout.trim()).toBe("open x");
  });

  it("skips an old node on PATH and picks the highest nvm version", async () => {
    fakeNode(`${t.home}/old`, 22, "old");
    fakeNode(`${t.home}/.nvm/versions/node/v24.9.0/bin`, 24, "v24.9.0");
    fakeNode(`${t.home}/.nvm/versions/node/v24.20.0/bin`, 24, "v24.20.0");
    writeFileSync(`${root}/dist/server.mjs`, "");
    const r = await runProcess("/bin/sh", [`${root}/bin/cfv`, "open"], { env: { ...t.env, PATH: `${t.home}/old:/usr/bin:/bin` } });
    expect(r.stdout.trim()).toBe(`v24.20.0 ${root}/dist/server.mjs open`);
  });

  // Skipped on Macs with Homebrew or /usr/local node, so the "no Node" text is not exercised there.
  it.skipIf(existsSync("/opt/homebrew/bin/node") || existsSync("/usr/local/bin/node"))("explains a missing Node (R37)", async () => {
    writeFileSync(`${root}/dist/server.mjs`, "");
    const r = await runProcess("/bin/sh", [`${root}/bin/cfv`, "open"], { env: { ...t.env, PATH: "/usr/bin:/bin" } });
    expect(r.code).toBe(1);
    expect(r.stdout).toContain("Node.js 24 이상이 필요합니다");
  });
});

describe("launcher paths", () => {
  it("finds nvm node when HOME has a space, and ignores CDPATH", async () => {
    const home = `${t.home}/my home`;
    fakeNode(`${home}/.nvm/versions/node/v24.1.0/bin`, 24, "v24.1.0");
    writeFileSync(`${root}/dist/server.mjs`, "");
    const r = await runProcess("/bin/sh", ["bin/cfv", "open"], {
      env: { ...t.env, HOME: home, PATH: "/usr/bin:/bin", CDPATH: `${t.home}:/` },
      cwd: root,
    });
    expect(r.stdout.trim()).toBe(`v24.1.0 ${root}/dist/server.mjs open`);
  });
});
