import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeSync, constants, openSync } from "node:fs";
import { CodeReader, blobSha1OfBytes, readBlob, splitLines } from "../../../src/server/verify/codeReader";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

const MIB = 1024 * 1024;
const blobSha1File = async (absPath: string): Promise<string> => (await readBlob(absPath)).sha1;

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
  it("R112: blobSha1OfBytes gives the same hash for the same bytes", async () => {
    const dir = s.realDir("cr-bytes-");
    for (const bytes of [Buffer.alloc(0), Buffer.from("안녕\r\n"), Buffer.from([0xff, 0x00, 0x0a])]) {
      writeFileSync(join(dir, "f"), bytes);
      expect(blobSha1OfBytes(bytes)).toBe(await blobSha1File(join(dir, "f")));
    }
  });
});

/** Settles with "hung" if p does not settle in ms; in that case opens the FIFO's write end to release the stuck thread. */
async function settleOrRelease<T>(p: Promise<T>, fifo: string, ms = 1500): Promise<{ v: T } | { err: unknown } | "hung"> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"hung">((res) => {
    timer = setTimeout(() => res("hung"), ms);
  });
  const settled = p.then(
    (v) => ({ v }),
    (err: unknown) => ({ err }),
  );
  const first = await Promise.race([settled, timeout]);
  clearTimeout(timer);
  if (first === "hung") {
    try {
      closeSync(openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK));
    } catch {
      // no reader yet; the stuck open will see EOF once a writer appears
    }
    await Promise.race([settled, new Promise((r) => setTimeout(r, 1000))]);
  }
  return first;
}

describe("special files", () => {
  it("R111: a FIFO is file_unreadable and does not block (CodeReader and blobSha1File)", async () => {
    const root = s.realDir("cr-fifo-");
    const fifo = join(root, "pipe");
    execFileSync("mkfifo", [fifo]);
    const r = new CodeReader(new Map([["repo", root]]));
    const viaReader = await settleOrRelease(r.read("repo", "pipe"), fifo);
    expect(viaReader).toEqual({ v: { ok: false, reason: "file_unreadable" } });
    expect(r.fileStates()).toEqual([{ repoKey: "repo", path: "pipe", state: "unreadable", blobSha1: null }]);
    const viaHash = await settleOrRelease(blobSha1File(fifo), fifo);
    expect(viaHash).toHaveProperty("err");
  }, 8000);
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

  it("R112 (2-7): peek gives what read gives and leaves no file state until the file is read", async () => {
    const { root } = setup();
    const opened: string[] = [];
    const r = new CodeReader(new Map([["repo", root]]), { onDiskRead: (p) => opened.push(p) });
    expect(await r.peek("repo", "nope.ts")).toEqual({ ok: false, reason: "file_missing" });
    const peeked = await r.peek("repo", "./edge.txt");
    expect(r.fileStates()).toEqual([]);
    expect(await r.read("repo", "edge.txt")).toBe(peeked);
    expect(r.fileStates().map((f) => f.path)).toEqual(["edge.txt"]);
    expect(opened).toHaveLength(2);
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

  it("R111, R112: a name that is too long for any file is file_unreadable, not outside the copy, and has a file state", async () => {
    const { root } = setup();
    const path = `${"n".repeat(300)}.ts`;
    const r = new CodeReader(new Map([["repo", root]]));
    expect(await r.read("repo", path)).toEqual({ ok: false, reason: "file_unreadable" });
    expect(r.fileStates()).toEqual([{ repoKey: "repo", path, state: "unreadable", blobSha1: null }]);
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

  // Only macOS asks for permission to read a link itself. Root may read anything.
  it.skipIf(process.platform !== "darwin" || process.getuid?.() === 0)("R108: a link out of the copy that may not be read itself is outside the copy and leaves no row", async () => {
    const { root } = setup();
    const outside = s.realDir("cr-out-");
    writeFileSync(join(outside, "x.ts"), "x\n");
    symlinkSync(join(outside, "x.ts"), join(root, "x.ts"));
    execFileSync("chmod", ["-h", "000", join(root, "x.ts")]);
    const r = new CodeReader(new Map([["repo", root]]));
    expect(await r.read("repo", "x.ts")).toEqual({ ok: false, reason: "path_outside_copy" });
    expect(r.fileStates()).toEqual([]);
  });

  it("R108: a path with a NUL character is outside the copy: nothing is read and no row is left", async () => {
    const { root, reads } = setup();
    writeFileSync(join(root, "a.ts"), "a\n");
    const r = new CodeReader(new Map([["repo", root]]), { onDiskRead: (p) => reads.push(p) });
    for (const path of ["a.ts\0", "a\0.ts"]) expect(await r.read("repo", path)).toEqual({ ok: false, reason: "path_outside_copy" });
    expect(reads).toEqual([]);
    expect(r.fileStates()).toEqual([]);
  });

  it("R113: the lines without module imports are built once per file and leave the content as it is", async () => {
    const { root } = setup();
    writeFileSync(join(root, "a.ts"), "import { b } from './b';\nb();\n");
    const r = new CodeReader(new Map([["repo", root]]));
    const first = await r.read("repo", "a.ts");
    const second = await r.read("repo", "./a.ts");
    if (!first.ok || !second.ok) throw new Error("unreadable");
    expect(first.masked).toEqual(["", "b();"]);
    expect(first.lines).toEqual(["import { b } from './b';", "b();"]);
    expect(second.masked).toBe(first.masked);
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

  it("R108/R112: a.ts and ./a.ts share one disk read and one row with the normalized path", async () => {
    const { root, reads } = setup();
    writeFileSync(join(root, "a.ts"), "a\n");
    const r = new CodeReader(new Map([["repo", root]]), { onDiskRead: (p) => reads.push(p) });
    expect(await r.read("repo", "a.ts")).toEqual({ ok: true, lines: ["a"] });
    expect(await r.read("repo", "./a.ts")).toEqual({ ok: true, lines: ["a"] });
    expect(reads).toHaveLength(1);
    expect(r.fileStates().map((f) => f.path)).toEqual(["a.ts"]);
  });

  it("R111: a NUL byte after the first 1 MiB chunk is file_unreadable with state ok and a hash", async () => {
    const { root } = setup();
    const bytes = Buffer.alloc(2 * MIB + 10, 0x61);
    bytes[MIB + 5] = 0;
    writeFileSync(join(root, "late-nul.bin"), bytes);
    const r = new CodeReader(new Map([["repo", root]]));
    expect(await r.read("repo", "late-nul.bin")).toEqual({ ok: false, reason: "file_unreadable" });
    expect(r.fileStates()).toEqual([
      { repoKey: "repo", path: "late-nul.bin", state: "ok", blobSha1: await blobSha1File(join(root, "late-nul.bin")) },
    ]);
  });

  it("R111: a file used as a directory is file_missing with state missing", async () => {
    const { root } = setup();
    writeFileSync(join(root, "a.ts"), "a\n");
    const r = new CodeReader(new Map([["repo", root]]));
    expect(await r.read("repo", "a.ts/x")).toEqual({ ok: false, reason: "file_missing" });
    expect(r.fileStates()).toEqual([{ repoKey: "repo", path: "a.ts/x", state: "missing", blobSha1: null }]);
  });
});
