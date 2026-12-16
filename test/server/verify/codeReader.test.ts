import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodeReader, blobSha1File, splitLines } from "../../../src/server/verify/codeReader";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

const MIB = 1024 * 1024;

function gitHash(dir: string, file: string): string {
  const cfg = join(dir, "empty-gitconfig");
  writeFileSync(cfg, "");
  const env = { PATH: process.env.PATH ?? "", GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: "1", HOME: dir };
  execFileSync("git", ["init", "-q"], { cwd: dir, env, stdio: "pipe" });
  return execFileSync("git", ["hash-object", "--no-filters", file], { cwd: dir, env, encoding: "utf8" }).trim();
}

describe("splitLines", () => {
  it("R113: splits on LF and drops one CR per line end", () => {
    expect(splitLines("a\r\nb\nc\r\r\n")).toEqual(["a", "b", "c\r"]);
  });
  it("R113: a trailing newline adds no empty last line", () => {
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\nb")).toEqual(["a", "b"]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
  });
  it("R113: an empty file has no lines", () => {
    expect(splitLines("")).toEqual([]);
    expect(splitLines("\n")).toEqual([""]);
  });
});

describe("blobSha1File", () => {
  it("R112: equals git hash-object --no-filters", async () => {
    const dir = s.realDir("cr-hash-");
    const files: Record<string, Buffer> = {
      "empty.txt": Buffer.alloc(0),
      "crlf.txt": Buffer.from("a\r\nb\r\n"),
      "utf8.txt": Buffer.from("안녕 世界 héllo 🙂\n"),
      "nonl.txt": Buffer.from("no trailing newline"),
      "big.bin": Buffer.alloc(9 * MIB, 0x61),
    };
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(dir, name), bytes);
    for (const name of Object.keys(files)) {
      expect(await blobSha1File(join(dir, name))).toBe(gitHash(dir, name));
    }
  });
});

describe("CodeReader", () => {
  function setup() {
    const root = s.realDir("cr-root-");
    return { root, reads: [] as string[] };
  }

  it("R111: reads lines and records an ok file state", async () => {
    const { root } = setup();
    writeFileSync(join(root, "a.ts"), "one\r\ntwo\n");
    const r = new CodeReader(new Map([["repo", root]]));
    expect(await r.read("repo", "a.ts")).toEqual({ ok: true, lines: ["one", "two"] });
    const states = r.fileStates();
    expect(states).toEqual([{ repoKey: "repo", path: "a.ts", state: "ok", blobSha1: await blobSha1File(join(root, "a.ts")) }]);
  });

  it("R111: a file over 8 MiB or with a NUL byte is file_unreadable but keeps its hash", async () => {
    const { root } = setup();
    writeFileSync(join(root, "big.txt"), Buffer.alloc(9 * MIB, 0x61));
    writeFileSync(join(root, "nul.bin"), Buffer.from([0x61, 0, 0x62]));
    writeFileSync(join(root, "edge.txt"), Buffer.alloc(8 * MIB, 0x61));
    const r = new CodeReader(new Map([["repo", root]]));
    expect(await r.read("repo", "big.txt")).toEqual({ ok: false, reason: "file_unreadable" });
    expect(await r.read("repo", "nul.bin")).toEqual({ ok: false, reason: "file_unreadable" });
    expect((await r.read("repo", "edge.txt")).ok).toBe(true);
    const byPath = new Map(r.fileStates().map((f) => [f.path, f]));
    for (const p of ["big.txt", "nul.bin", "edge.txt"]) {
      expect(byPath.get(p)?.state).toBe("ok");
      expect(byPath.get(p)?.blobSha1).toBe(await blobSha1File(join(root, p)));
    }
  });

  it("R111: a missing file is file_missing with state missing", async () => {
    const { root } = setup();
    const r = new CodeReader(new Map([["repo", root]]));
    expect(await r.read("repo", "nope.ts")).toEqual({ ok: false, reason: "file_missing" });
    expect(r.fileStates()).toEqual([{ repoKey: "repo", path: "nope.ts", state: "missing", blobSha1: null }]);
  });

  it.skipIf(process.getuid?.() === 0)("R111: an unreadable file is file_unreadable with no hash", async () => {
    const { root } = setup();
    const p = join(root, "locked.ts");
    writeFileSync(p, "secret\n");
    chmodSync(p, 0o000);
    const r = new CodeReader(new Map([["repo", root]]));
    expect(await r.read("repo", "locked.ts")).toEqual({ ok: false, reason: "file_unreadable" });
    expect(r.fileStates()).toEqual([{ repoKey: "repo", path: "locked.ts", state: "unreadable", blobSha1: null }]);
  });

  it("R111: a directory is file_unreadable", async () => {
    const { root } = setup();
    mkdirSync(join(root, "dir"));
    const r = new CodeReader(new Map([["repo", root]]));
    expect(await r.read("repo", "dir")).toEqual({ ok: false, reason: "file_unreadable" });
    expect(r.fileStates()[0]?.state).toBe("unreadable");
  });

  it("R111: paths outside the copy and unknown repos leave no file state", async () => {
    const { root } = setup();
    const outside = s.realDir("cr-out-");
    writeFileSync(join(outside, "x.ts"), "x\n");
    symlinkSync(outside, join(root, "link"));
    const r = new CodeReader(new Map([["repo", root]]));
    expect(await r.read("repo", "../x.ts")).toEqual({ ok: false, reason: "path_outside_copy" });
    expect(await r.read("repo", "/etc/hosts")).toEqual({ ok: false, reason: "path_outside_copy" });
    expect(await r.read("repo", "link/x.ts")).toEqual({ ok: false, reason: "path_outside_copy" });
    expect(await r.read("other", "a.ts")).toEqual({ ok: false, reason: "repo_missing" });
    expect(r.fileStates()).toEqual([]);
  });

  it("R111: reads each file from disk once, failures included", async () => {
    const { root, reads } = setup();
    writeFileSync(join(root, "a.ts"), "a\n");
    const r = new CodeReader(new Map([["repo", root]]), { onDiskRead: (p) => reads.push(p) });
    await r.read("repo", "a.ts");
    await r.read("repo", "a.ts");
    await r.read("repo", "gone.ts");
    await r.read("repo", "gone.ts");
    await Promise.all([r.read("repo", "a.ts"), r.read("repo", "a.ts")]);
    expect(reads).toHaveLength(2);
    expect(r.fileStates()).toHaveLength(2);
  });
});
