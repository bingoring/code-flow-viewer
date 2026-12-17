import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readSnippet } from "../../../src/server/flow/snippet";
import { readGitBlob } from "../../../src/server/git/git";
import { makeGitRepo } from "../../helpers/exampleRepos";
import { linkThroughLongPath } from "../../helpers/longLinks";
import { makeTestHome, type TestHome } from "../../helpers/testHome";

let t: TestHome;
afterEach(() => t?.cleanup());

const MIB = 1024 * 1024;
const A = "src/a.ts";
const ANALYZED = "one\ntwo\nthree\n";
const hashOf = (content: string | Buffer): string => {
  const bytes = Buffer.from(content as string);
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
};

function put(root: string, rel: string, content: string | Buffer): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), content);
}

/** The chosen copy with A as it was analyzed: a git repo that has it committed, or (git: false) a plain folder. */
function setup(opts: { git?: boolean; analyzed?: string } = {}) {
  t = makeTestHome();
  const copy = join(t.home, "copy");
  const analyzed = opts.analyzed ?? ANALYZED;
  if (opts.git ?? true) makeGitRepo(copy, { [A]: analyzed }, { env: t.env });
  else put(copy, A, analyzed);
  const read = (over: { from?: number; to?: number; blobSha1?: string | null; baseCopyPath?: string | null; copyRoot?: string } = {}) =>
    readSnippet({
      copyRoot: over.copyRoot ?? copy,
      baseCopyPath: over.baseCopyPath ?? null,
      file: { repoKey: "shop", path: A, state: "ok", blobSha1: over.blobSha1 === undefined ? hashOf(analyzed) : over.blobSha1 },
      from: over.from ?? 1,
      to: over.to ?? 400,
      env: t.env,
    });
  return { copy, file: join(copy, A), read };
}

const lines = (content: "analyzed" | "current", text: string[], over: { from?: number; totalLines?: number; cutLines?: boolean } = {}) => ({
  repoKey: "shop", path: A, content, from: 1, totalLines: text.length, lines: text, cutLines: false, ...over,
});
const unavailable = (reason: string) => ({ repoKey: "shop", path: A, content: "unavailable", reason });

describe("readSnippet: which content (R137)", () => {
  it("R137: a file that did not change is analyzed, in a folder without git too", async () => {
    expect(await setup().read()).toEqual(lines("analyzed", ["one", "two", "three"]));
    t.cleanup();
    expect(await setup({ git: false }).read()).toEqual(lines("analyzed", ["one", "two", "three"]));
  });

  it("R137: a file that changed or was deleted after a commit gives the old content from git as analyzed", async () => {
    const x = setup();
    writeFileSync(x.file, "new content\n");
    expect(await x.read()).toEqual(lines("analyzed", ["one", "two", "three"]));
    unlinkSync(x.file);
    expect(await x.read()).toEqual(lines("analyzed", ["one", "two", "three"]));
  });

  it("R137: content that only the repo of baseCopyPath has is read from there", async () => {
    const x = setup();
    const other = join(t.home, "other");
    makeGitRepo(other, { [A]: "another clone\n" }, { env: t.env });
    expect(await x.read({ copyRoot: other })).toEqual(lines("current", ["another clone"]));
    expect(await x.read({ copyRoot: other, baseCopyPath: x.copy })).toEqual(lines("analyzed", ["one", "two", "three"]));
    // A base copy that is gone is skipped.
    expect(await x.read({ copyRoot: other, baseCopyPath: join(t.home, "gone") })).toEqual(lines("current", ["another clone"]));
  });

  it("R137: the file of baseCopyPath itself is never read, only what git has", async () => {
    const x = setup();
    const base = join(t.home, "base");
    put(base, A, "never committed\n");
    unlinkSync(x.file);
    expect(await x.read({ baseCopyPath: base, blobSha1: hashOf("never committed\n") })).toEqual(unavailable("missing"));
  });

  it("R137: content that was never committed and has changed since gives the file of now as current", async () => {
    const x = setup();
    writeFileSync(x.file, "now\n");
    expect(await x.read({ blobSha1: hashOf("analyzed but never committed\n") })).toEqual(lines("current", ["now"]));
  });

  it("R137: neither a file nor content in git is missing; a folder or a FIFO in its place is missing too", async () => {
    const x = setup({ git: false });
    unlinkSync(x.file);
    expect(await x.read()).toEqual(unavailable("missing"));
    mkdirSync(x.file);
    expect(await x.read()).toEqual(unavailable("missing"));
    rmSync(x.file, { recursive: true });
    execFileSync("mkfifo", [x.file]);
    expect(await x.read()).toEqual(unavailable("missing"));
  });

  it("R137: a file that cannot be read is unreadable, unless git has the analyzed content", async () => {
    if (process.getuid?.() === 0) return; // root reads anything
    const x = setup();
    chmodSync(x.file, 0o000);
    try {
      expect(await x.read({ blobSha1: hashOf("never committed\n") })).toEqual(unavailable("unreadable"));
      expect(await x.read({ blobSha1: null })).toEqual(unavailable("unreadable"));
      expect(await x.read()).toEqual(lines("analyzed", ["one", "two", "three"]));
    } finally {
      chmodSync(x.file, 0o600);
    }
  });

  it("R137: a dangling link is missing; a link to itself and a file in a closed folder are unreadable", async () => {
    const x = setup({ git: false });
    unlinkSync(x.file);
    symlinkSync(join(t.home, "gone.ts"), x.file);
    expect(await x.read()).toEqual(unavailable("missing"));
    unlinkSync(x.file);
    symlinkSync(x.file, x.file);
    expect(await x.read()).toEqual(unavailable("unreadable"));
    if (process.getuid?.() === 0) return; // root reads anything
    unlinkSync(x.file);
    put(x.copy, A, ANALYZED);
    chmodSync(dirname(x.file), 0o000);
    try {
      expect(await x.read()).toEqual(unavailable("unreadable"));
    } finally {
      chmodSync(dirname(x.file), 0o700);
    }
  });

  it("R136: a file that now is a link out of the copy through a path too long for realpath is missing", async () => {
    const x = setup({ git: false });
    put(t.home, "outside/secret.ts", "SECRET\n");
    unlinkSync(x.file);
    linkThroughLongPath(x.copy, x.file, join(t.home, "outside/secret.ts"));
    expect(readFileSync(x.file, "utf8")).toBe("SECRET\n"); // the system follows it
    // With the hash of the outside content it would be analyzed, with any other it would be current.
    for (const blobSha1 of [hashOf("SECRET\n"), hashOf(ANALYZED), null]) expect(await x.read({ blobSha1 })).toEqual(unavailable("missing"));
  });

  // Only macOS asks for permission to read a link itself. Root may read anything.
  it.skipIf(process.platform !== "darwin" || process.getuid?.() === 0)("R136: a file that now is a link out of the copy that may not be read itself is missing", async () => {
    const x = setup({ git: false });
    put(t.home, "outside/secret.ts", "SECRET\n");
    unlinkSync(x.file);
    symlinkSync(join(t.home, "outside/secret.ts"), x.file);
    execFileSync("chmod", ["-h", "000", x.file]);
    expect(readFileSync(x.file, "utf8")).toBe("SECRET\n"); // the system follows it
    for (const blobSha1 of [hashOf("SECRET\n"), hashOf(ANALYZED), null]) expect(await x.read({ blobSha1 })).toEqual(unavailable("missing"));
  });

  it("R137: without a stored hash the file of now is current, and missing when it is gone", async () => {
    const x = setup();
    expect(await x.read({ blobSha1: null })).toEqual(lines("current", ["one", "two", "three"]));
    unlinkSync(x.file);
    expect(await x.read({ blobSha1: null })).toEqual(unavailable("missing"));
  });

  it("R137: what git answers is used only when its own hash is the stored one", async () => {
    const x = setup();
    put(x.copy, "other.ts", "replaced\n");
    // git answers a replaced object with the content of another one.
    const run = (...args: string[]) => execFileSync("git", args, { cwd: x.copy, env: t.env, encoding: "utf8" }).trim();
    run("replace", hashOf(ANALYZED), run("hash-object", "-w", "other.ts"));
    expect((await readGitBlob(x.copy, hashOf(ANALYZED), { env: t.env }))?.toString()).toBe("replaced\n");
    writeFileSync(x.file, "now\n");
    expect(await x.read()).toEqual(lines("current", ["now"]));
  });
});

describe("readSnippet: which lines (R138)", () => {
  it("R138: gives the lines from..to with the number of all lines; to may be past the end", async () => {
    const x = setup({ git: false, analyzed: "1\n2\n3\n4\n5" });
    expect(await x.read({ from: 2, to: 3 })).toEqual(lines("analyzed", ["2", "3"], { from: 2, totalLines: 5 }));
    expect(await x.read({ from: 4, to: 9 })).toEqual(lines("analyzed", ["4", "5"], { from: 4, totalLines: 5 }));
    expect(await x.read({ from: 5, to: 5 })).toEqual(lines("analyzed", ["5"], { from: 5, totalLines: 5 }));
  });

  it("R138: a from past the end gives no lines", async () => {
    const x = setup({ git: false });
    expect(await x.read({ from: 4, to: 10 })).toEqual(lines("analyzed", [], { from: 4, totalLines: 3 }));
    t.cleanup();
    const empty = setup({ git: false, analyzed: "" });
    expect(await empty.read()).toEqual(lines("analyzed", []));
  });

  it("R138: the CR of a CRLF line end is removed", async () => {
    const x = setup({ git: false, analyzed: "one\r\n둘\r\n" });
    expect(await x.read()).toEqual(lines("analyzed", ["one", "둘"]));
  });

  it("R138: a line over 500 characters is cut, and cutLines speaks only of the returned lines", async () => {
    const x = setup({ git: false, analyzed: `${"가".repeat(500)}\n${"나".repeat(501)}\n` });
    expect(await x.read()).toEqual(lines("analyzed", ["가".repeat(500), "나".repeat(500)], { cutLines: true }));
    expect(await x.read({ from: 1, to: 1 })).toEqual(lines("analyzed", ["가".repeat(500)], { totalLines: 2 }));
  });

  it("R138: a cut does not leave half of a character behind", async () => {
    const [half, whole] = ["가".repeat(499) + "😀", "가".repeat(498) + "😀"];
    const x = setup({ git: false, analyzed: `${half}\n${whole}\n` });
    expect(await x.read()).toEqual(lines("analyzed", ["가".repeat(499), whole], { cutLines: true }));
  });

  it("R138: a file with a NUL byte or over 8 MiB is too_large_or_binary, analyzed or current", async () => {
    const x = setup({ git: false });
    for (const content of [Buffer.from("a\0b\n"), Buffer.alloc(8 * MIB + 1, 0x61)]) {
      writeFileSync(x.file, content);
      expect(await x.read({ blobSha1: hashOf(content) })).toEqual(unavailable("too_large_or_binary"));
      expect(await x.read({ blobSha1: null })).toEqual(unavailable("too_large_or_binary"));
    }
  });

  it("R138: old content from git with a NUL byte is too_large_or_binary, not the file of now", async () => {
    const x = setup({ analyzed: "a\0b\n" });
    writeFileSync(x.file, "now\n");
    expect(await x.read()).toEqual(unavailable("too_large_or_binary"));
  });

  it("R138: old content over 8 MiB is not taken from git; the file of now is current", async () => {
    const x = setup({ analyzed: "a".repeat(8 * MIB + 1) });
    writeFileSync(x.file, "now\n");
    expect(await x.read()).toEqual(lines("current", ["now"]));
  });
});
