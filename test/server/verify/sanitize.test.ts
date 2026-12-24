import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { resolveInCopy, sanitizeFlows } from "../../../src/server/verify/sanitize";
import type { Flows } from "../../../src/server/analysis/merge";
import type { NodeKind } from "../../../src/shared/analyzerSchema";
import { linkThroughLongPath } from "../../helpers/longLinks";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

type Step = Flows[number]["steps"][number];
type Flow = Flows[number];

function node(
  ref: string,
  over: { path?: string; locator?: string; kind?: NodeKind; child?: Step["child"] } = {},
): Step {
  return {
    ref,
    ...(over.child ? { child: over.child } : {}),
    node: {
      repo: "app",
      kind: over.kind ?? "function",
      locator: over.locator ?? `${over.path ?? "src/a.ts"}#fn_${ref}`,
      name: ref,
      path: over.path ?? "src/a.ts",
      lineStart: 1,
      lineEnd: 2,
      inputs: [],
      outputs: [],
    },
  };
}

function flow(over: Partial<Flow> & { steps: Step[] }): Flow {
  return { title: "t", sessionTaskIndex: 1, links: [], entries: [], ...over };
}

function env() {
  const root = s.realDir("cfv-san-copy-");
  const outside = s.realDir("cfv-san-out-");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "x");
  writeFileSync(join(outside, "secret.ts"), "x");
  return { root, outside };
}

const ctxOf = (root: string, seqs = [1, 2, 3], instr = [1, 2]) => ({
  seqs: new Set(seqs),
  instructionIndexes: new Set(instr),
  copyRoots: new Map([["app", root]]),
});

describe("resolveInCopy (R108)", () => {
  it("R108: a plain relative path and ./ prefixed path resolve inside the copy", async () => {
    const { root } = env();
    expect(await resolveInCopy(root, "src/a.ts")).toBe(join(root, "src", "a.ts"));
    expect(await resolveInCopy(root, "./src/a.ts")).toBe(join(root, "src", "a.ts"));
    expect(await resolveInCopy(root, "src/missing/deep.ts")).toBe(join(root, "src", "missing", "deep.ts"));
  });
  it("R108: absolute paths, .. segments and empty paths are null", async () => {
    const { root, outside } = env();
    expect(await resolveInCopy(root, join(outside, "secret.ts"))).toBeNull();
    expect(await resolveInCopy(root, "a/../b")).toBeNull();
    expect(await resolveInCopy(root, "../x")).toBeNull();
    expect(await resolveInCopy(root, "")).toBeNull();
    expect(await resolveInCopy(root, "./")).toBeNull();
  });
  it("R108: a path with a NUL character is null", async () => {
    const { root } = env();
    for (const path of ["src/a.ts\0", "src\0/a.ts", "\0"]) expect(await resolveInCopy(root, path)).toBeNull();
  });
  it("R108: a symlink pointing outside the copy is null", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    expect(await resolveInCopy(root, "link/secret.ts")).toBeNull();
  });
  it("R108: a symlink escape through a missing sub-folder is null", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    expect(await resolveInCopy(root, "link/nope/deep/x.ts")).toBeNull();
  });
  it("R108: a symlink that stays inside the copy is allowed", async () => {
    const { root } = env();
    symlinkSync(join(root, "src"), join(root, "alias"));
    expect(await resolveInCopy(root, "alias/a.ts")).toBe(join(root, "src", "a.ts"));
  });
  it("R108: a link that leads out of the copy through a path too long for realpath is null", async () => {
    const { root, outside } = env();
    linkThroughLongPath(root, join(root, "src", "dir"), outside);
    symlinkSync(join(root, "src", "dir", "secret.ts"), join(root, "src", "file.ts"));
    for (const path of ["src/dir/secret.ts", "src/file.ts"]) {
      expect(readFileSync(join(root, path), "utf8")).toBe("x"); // the system follows it
      await expect(realpath(join(root, path))).rejects.toMatchObject({ code: "ENAMETOOLONG" });
      expect([path, await resolveInCopy(root, path)]).toEqual([path, null]);
    }
    expect(await resolveInCopy(root, "src/dir")).toBeNull();
    expect(await resolveInCopy(root, "src/dir/missing.ts")).toBeNull();
  });
  it("R108: a link that leads out of the copy is null when only the given path has too many links for realpath", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    symlinkSync(".", join(root, "self"));
    // macOS follows about 32 links in a path and Linux 40. What is left after resolving the folders in front has fewer.
    const path = `${"self/".repeat(50)}link/secret.ts`;
    await expect(realpath(join(root, path))).rejects.toMatchObject({ code: "ELOOP" });
    expect(await resolveInCopy(root, path)).toBeNull();
  });

  // Only macOS asks for permission to read a link itself and has ACLs with readattr and resource forks. Root may read anything.
  const onMacOS = it.skipIf(process.platform !== "darwin" || process.getuid?.() === 0);
  /** Every path opens although realpath fails with the code, and is outside the copy. */
  const expectOutside = async (root: string, paths: string[], code: string): Promise<void> => {
    for (const path of paths) {
      closeSync(openSync(join(root, path), "r"));
      await expect(realpath(join(root, path))).rejects.toMatchObject({ code });
      expect([path, await resolveInCopy(root, path)]).toEqual([path, null]);
    }
  };
  onMacOS("R108: a link out of the copy that may not be read itself is null", async () => {
    const { root, outside } = env();
    symlinkSync(join(outside, "secret.ts"), join(root, "file.ts"));
    symlinkSync(outside, join(root, "dir"));
    execFileSync("chmod", ["-h", "000", join(root, "file.ts"), join(root, "dir")]);
    await expectOutside(root, ["file.ts", "dir", "dir/secret.ts"], "EACCES");
  });
  onMacOS("R108: a link that may not be read itself and leads to a FIFO does not keep it waiting for a writer", async () => {
    const { root, outside } = env();
    const fifo = join(outside, "fifo");
    execFileSync("mkfifo", [fifo]);
    symlinkSync(fifo, join(root, "file.ts"));
    execFileSync("chmod", ["-h", "000", join(root, "file.ts")]);
    const asked = resolveInCopy(root, "file.ts");
    const answer = await Promise.race([asked, setTimeout(5000, "waiting")]);
    if (answer === "waiting") closeSync(openSync(fifo, "r+")); // lets it go on, so that nothing is left behind
    await asked;
    expect(answer).toBeNull();
  });
  onMacOS("R108: a link to an outside file, or in a folder, whose attributes may not be read is null", async () => {
    const { root, outside } = env();
    writeFileSync(join(outside, "other.ts"), "x");
    symlinkSync(join(outside, "other.ts"), join(root, "file.ts"));
    mkdirSync(join(root, "dir"));
    symlinkSync(join(outside, "secret.ts"), join(root, "dir", "file.ts"));
    const denied = [join(outside, "other.ts"), join(root, "dir")];
    execFileSync("chmod", ["+a", "everyone deny readattr", ...denied]);
    try {
      await expectOutside(root, ["file.ts", "dir/file.ts"], "EACCES");
    } finally {
      execFileSync("chmod", ["-N", ...denied]);
    }
  });
  onMacOS("R108: a link to the resource fork of an outside file is null", async () => {
    const { root, outside } = env();
    execFileSync("xattr", ["-w", "com.apple.ResourceFork", "SECRET", join(outside, "secret.ts")]);
    symlinkSync(join(outside, "secret.ts/..namedfork/rsrc"), join(root, "fork.ts"));
    await expectOutside(root, ["fork.ts"], "ENOTDIR");
  });

  onMacOS("R108: a link that may not be read itself is null when opening fails for a reason that says nothing about the path", async () => {
    const { root, outside } = env();
    const server = createServer().listen(join(outside, "socket")); // a socket has a path but cannot be opened
    await once(server, "listening");
    try {
      symlinkSync(join(outside, "socket"), join(root, "file.ts"));
      execFileSync("chmod", ["-h", "000", join(root, "file.ts")]);
      expect(await resolveInCopy(root, "file.ts")).toBeNull();
    } finally {
      server.close();
    }
  });

  it("R108: a folder, and a path inside the copy that cannot be opened, resolve to their own place", async () => {
    const { root, outside } = env();
    symlinkSync(join(root, "src", "gone.ts"), join(root, "dangling.ts"));
    symlinkSync(join(outside, "gone.ts"), join(root, "dangling-out.ts"));
    symlinkSync(join(root, "loop.ts"), join(root, "loop.ts"));
    for (const path of ["src", "src/a.ts/below.ts", "dangling.ts", "dangling-out.ts", "loop.ts"]) {
      expect([path, await resolveInCopy(root, path)]).toEqual([path, join(root, path)]);
    }
  });
  it("R108: a name that is too long for any file resolves to its own place, and behind a link out of the copy it is null", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    const long = `${"n".repeat(300)}.ts`;
    for (const path of [long, `src/${long}`, `${long}/a.ts`]) expect([path, await resolveInCopy(root, path)]).toEqual([path, join(root, path)]);
    expect(await resolveInCopy(root, `link/${long}`)).toBeNull();
  });
  it("R108: a file or a folder without permission resolves to its own place", async () => {
    if (process.getuid?.() === 0) return; // root reads anything
    const { root } = env();
    mkdirSync(join(root, "locked"));
    writeFileSync(join(root, "locked", "b.ts"), "x");
    chmodSync(join(root, "src", "a.ts"), 0o000);
    chmodSync(join(root, "locked"), 0o000);
    try {
      for (const path of ["src/a.ts", "locked", "locked/b.ts"]) expect([path, await resolveInCopy(root, path)]).toEqual([path, join(root, path)]);
    } finally {
      chmodSync(join(root, "locked"), 0o700);
    }
  });
});

describe("sanitizeFlows R108", () => {
  it("R108: ./ prefixes are stripped from node paths, locator file slots, evidence and cause lines", async () => {
    const { root } = env();
    const f = flow({
      steps: [node("a", { path: "./src/a.ts", locator: "./src/a.ts#go" }), node("b")],
      links: [{ from: "a", to: "b", kind: "call", evidence: [{ repo: "app", path: "./src/a.ts", line: 1 }] }],
      entries: [{ step: "a", basis: "none" }],
      debug: {
        symptom: { source: "s", errorType: "e", message: "m" },
        errorStep: "a",
        causes: [{ step: "a", line: { repo: "app", path: "./src/a.ts", line: 1 }, name: "c", activitySeqs: [] }],
      },
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    const out = r.flows[0]!;
    expect(out.steps[0]!.node!.path).toBe("src/a.ts");
    expect(out.steps[0]!.node!.locator).toBe("src/a.ts#go");
    expect(out.links[0]!.evidence[0]!.path).toBe("src/a.ts");
    expect(out.debug!.causes[0]!.line.path).toBe("src/a.ts");
    expect(r.pathIssues.size).toBe(0);
    expect(f.steps[0]!.node!.path).toBe("./src/a.ts"); // input not mutated
  });

  it("R108: bad node, evidence and cause paths land in pathIssues and are kept; stack files are dropped", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    const abs = join(outside, "secret.ts");
    const f = flow({
      steps: [node("a", { path: abs }), node("b", { path: "x/../y.ts" }), node("c", { path: "link/nope/z.ts" })],
      links: [{ from: "a", to: "b", kind: "call", evidence: [{ repo: "app", path: "../e.ts", line: 1 }] }],
      entries: [{ step: "a", basis: "none" }],
      debug: {
        symptom: {
          source: "s",
          errorType: "e",
          message: "m",
          stackFiles: [
            { repo: "app", path: "src/a.ts" },
            { repo: "app", path: "link/secret.ts" },
          ],
        },
        errorStep: "a",
        causes: [{ step: "a", line: { repo: "app", path: "/etc/passwd", beforeLine: 3 }, name: "c", activitySeqs: [] }],
      },
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    const out = r.flows[0]!;
    expect(out.steps[0]!.node!.path).toBe(abs);
    expect(out.debug!.symptom.stackFiles).toEqual([{ repo: "app", path: "src/a.ts" }]);
    expect(r.pathIssues).toEqual(
      new Set([`app\0${abs}`, "app\0x/../y.ts", "app\0link/nope/z.ts", "app\0../e.ts", "app\0/etc/passwd"]),
    );
    expect(r.warnings.some((w) => /스택 파일/.test(w))).toBe(true);
  });

  it("R108: a path with a NUL character is a path issue in every place", async () => {
    const { root } = env();
    const f = flow({
      steps: [node("a"), node("b", { kind: "endpoint", locator: "GET /x", path: "src/b\0.ts" })],
      links: [{ from: "a", to: "b", kind: "call", evidence: [{ repo: "app", path: "src/ev\0.ts", line: 1 }] }],
      entries: [{ step: "a", basis: "none" }],
      debug: {
        symptom: { source: "s", errorType: "e", message: "m", stackFiles: [{ repo: "app", path: "src/st\0.ts" }] },
        errorStep: "a",
        causes: [{ step: "a", line: { repo: "app", path: "src/c\0.ts", line: 1 }, name: "c", activitySeqs: [] }],
      },
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.pathIssues).toEqual(new Set(["app\0src/b\0.ts", "app\0src/ev\0.ts", "app\0src/c\0.ts"]));
    expect(r.flows[0]!.debug!.symptom.stackFiles).toEqual([]);
  });

  it("R108: a locator file slot that escapes through a symlink is a path issue, even when node.path is fine", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    const f = flow({
      steps: [node("a", { path: "src/a.ts", locator: "link/secret.ts#go" }), node("b", { kind: "endpoint", locator: "GET /x" })],
      entries: [{ step: "a", basis: "none" }],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.pathIssues).toEqual(new Set(["app\0link/secret.ts"]));
  });

  it("R108: a send locator's file slot is checked and ./ stripped", async () => {
    const { root, outside } = env();
    symlinkSync(outside, join(root, "link"));
    const f = flow({
      steps: [
        node("a", { kind: "send", locator: "send:action:go@./src/a.ts#emit" }),
        node("b", { kind: "db_query", path: "link/secret.ts", locator: "link/secret.ts#q@db:users" }),
      ],
      entries: [{ step: "a", basis: "none" }],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.flows[0]!.steps[0]!.node!.locator).toBe("send:action:go@src/a.ts#emit");
    expect(r.pathIssues).toEqual(new Set(["app\0link/secret.ts"]));
  });

  it("R108: a repo without a copy root makes its paths issues", async () => {
    const { root } = env();
    const f = flow({ steps: [node("a")], entries: [{ step: "a", basis: "none" }] });
    const r = await sanitizeFlows([f], [], { ...ctxOf(root), copyRoots: new Map() });
    expect(r.pathIssues).toEqual(new Set(["app\0src/a.ts"]));
  });
});

describe("sanitizeFlows R109", () => {
  it("R109: unknown basisActivitySeq is removed and the entry is rejected; unknown activitySeqs elements are removed", async () => {
    const { root } = env();
    const f = flow({
      steps: [node("a"), node("b")],
      entries: [
        { step: "a", basis: "session_activity", basisActivitySeq: 99 },
        { step: "b", basis: "session_activity", basisActivitySeq: 2 },
      ],
      debug: {
        symptom: { source: "s", errorType: "e", message: "m", activitySeq: 77 },
        errorStep: "a",
        causes: [{ step: "a", line: { repo: "app", path: "src/a.ts", line: 1 }, name: "c", activitySeqs: [1, 50, 3, 60] }],
      },
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    const out = r.flows[0]!;
    expect(out.entries[0]).toEqual({ step: "a", basis: "session_activity" });
    expect(out.entries[1]!.basisActivitySeq).toBe(2);
    expect(r.rejectedEntries).toEqual(new Set(["0\0a"]));
    expect(out.debug!.symptom.activitySeq).toBeUndefined();
    expect(out.debug!.causes[0]!.activitySeqs).toEqual([1, 3]);
    expect(r.warnings).toContain("없는 작업 순번 참조 4개를 지웠습니다.");
    expect(f.entries[0]!.basisActivitySeq).toBe(99);
  });

  it("R109: rejection follows the surviving duplicate entry, not the step ref", async () => {
    const { root } = env();
    const mk = (entries: Flow["entries"]) => flow({ steps: [node("a")], entries });
    const good = { step: "a", basis: "session_activity" as const, basisActivitySeq: 1 };
    const bad = { step: "a", basis: "session_activity" as const, basisActivitySeq: 99 };
    const r1 = await sanitizeFlows([mk([good, bad])], [], ctxOf(root));
    expect(r1.rejectedEntries.size).toBe(0);
    const r2 = await sanitizeFlows([mk([bad, good])], [], ctxOf(root));
    expect(r2.rejectedEntries).toEqual(new Set(["0\0a"]));
  });

  it("R109: a rejected entry removed by R110 (incoming link) is not in rejectedEntries", async () => {
    const { root } = env();
    const f = flow({
      steps: [node("a"), node("b")],
      links: [{ from: "a", to: "b", kind: "call", evidence: [] }],
      entries: [
        { step: "b", basis: "session_activity", basisActivitySeq: 99 },
        { step: "a", basis: "none" },
      ],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.rejectedEntries.size).toBe(0);
  });

  it("R109: sessionTaskIndex not among instruction indexes becomes null", async () => {
    const { root } = env();
    const mk = (i: number) => flow({ sessionTaskIndex: i, steps: [node(`a${i}`)], entries: [{ step: `a${i}`, basis: "none" }] });
    const r = await sanitizeFlows([mk(1), mk(0), mk(9)], [], ctxOf(root));
    expect(r.flows.map((x) => x.sessionTaskIndex)).toEqual([1, null, null]);
    expect(r.warnings).toContain("맞지 않는 세션 지시 순번 2개를 비웠습니다.");
  });
});

describe("sanitizeFlows R110", () => {
  it("R110: duplicate (from, to, kind) links keep the first", async () => {
    const { root } = env();
    const f = flow({
      steps: [node("a"), node("b")],
      links: [
        { from: "a", to: "b", kind: "call", evidence: [{ repo: "app", path: "src/a.ts", line: 1 }] },
        { from: "a", to: "b", kind: "call", evidence: [{ repo: "app", path: "src/a.ts", line: 2 }] },
        { from: "a", to: "b", kind: "register", evidence: [] },
      ],
      entries: [{ step: "a", basis: "none" }],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.flows[0]!.links.map((l) => [l.kind, l.evidence[0]?.line])).toEqual([
      ["call", 1],
      ["register", undefined],
    ]);
    expect(r.warnings).toContain("중복된 연결 1개를 지웠습니다.");
  });

  it("R110: one mapping per (flow, activity), preferring the first with a step", async () => {
    const { root } = env();
    const f = flow({ steps: [node("a")], entries: [{ step: "a", basis: "none" }] });
    const acts = [
      {
        seq: 1,
        kind: "read" as const,
        targets: [],
        summary: "s",
        mapping: [
          { flow: 0, step: null },
          { flow: 0, step: "a" },
          { flow: 0, step: "a" },
        ],
      },
      { seq: 2, kind: "read" as const, targets: [], summary: "s", mapping: [{ flow: 0, step: null }, { flow: 0, step: null }] },
    ];
    const r = await sanitizeFlows([f], acts, ctxOf(root));
    expect(r.activities[0]!.mapping).toEqual([{ flow: 0, step: "a" }]);
    expect(r.activities[1]!.mapping).toEqual([{ flow: 0, step: null }]);
    expect(acts[0]!.mapping).toHaveLength(3);
    expect(r.warnings).toContain("중복된 작업 대응 3개를 지웠습니다.");
  });

  it("R110: links into a child step keep only the owner's register link", async () => {
    const { root } = env();
    const f = flow({
      steps: [
        node("owner"),
        { ref: "grp", group: { name: "g", ownerRef: "owner" } },
        node("c1", { child: { groupRef: "grp", order: 0 } }),
        node("c2", { child: { groupRef: "grp", order: 1 } }),
        node("other"),
      ],
      links: [
        { from: "other", to: "c1", kind: "call", evidence: [] },
        { from: "owner", to: "c1", kind: "call", evidence: [] },
        { from: "owner", to: "c1", kind: "register", evidence: [] },
        { from: "c1", to: "c2", kind: "call", evidence: [] },
        { from: "owner", to: "c2", kind: "register", evidence: [] },
        { from: "c1", to: "other", kind: "call", evidence: [] },
      ],
      entries: [{ step: "owner", basis: "none" }],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.flows[0]!.links.map((l) => `${l.from}>${l.to}:${l.kind}`)).toEqual([
      "owner>c1:register",
      "owner>c2:register",
      "c1>other:call",
    ]);
    expect(r.warnings).toContain("하위 단계로 들어오는 연결 3개를 지웠습니다.");
  });

  it("R110: entries on steps with incoming links are removed; duplicate entries keep the first", async () => {
    const { root } = env();
    const f = flow({
      steps: [node("a"), node("b"), node("c")],
      links: [{ from: "a", to: "b", kind: "call", evidence: [] }],
      entries: [
        { step: "b", basis: "message" },
        { step: "a", basis: "stack" },
        { step: "a", basis: "none" },
        { step: "c", basis: "none" },
      ],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.flows[0]!.entries).toEqual([
      { step: "a", basis: "stack" },
      { step: "c", basis: "none" },
    ]);
    expect(r.warnings).toContain("진입 경로 2개를 지웠습니다.");
  });

  it("R110: when no entries remain, a basis-none entry is made per node step without incoming links (child steps excluded)", async () => {
    const { root } = env();
    const f = flow({
      steps: [
        node("a"),
        node("b"),
        { ref: "grp", group: { name: "g", ownerRef: "b" } },
        node("c", { child: { groupRef: "grp", order: 0 } }),
        node("d"),
      ],
      links: [
        { from: "a", to: "b", kind: "call", evidence: [] },
        { from: "b", to: "c", kind: "register", evidence: [] },
      ],
      entries: [{ step: "b", basis: "error_request" }],
    });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.flows[0]!.entries).toEqual([
      { step: "a", basis: "none" },
      { step: "d", basis: "none" },
    ]);
    expect(r.warnings).toContain("진입 경로 2개를 만들었습니다.");
  });

  it("R110: the steps that no entry reaches are counted in a warning, without groups and children, and kept", async () => {
    const { root } = env();
    const f = flow({
      steps: [
        node("a"),
        node("b"),
        node("lost1"),
        node("lost2"),
        { ref: "grp", group: { name: "g", ownerRef: "a" } },
        node("c1", { child: { groupRef: "grp", order: 0 } }),
        { ref: "lostGrp", group: { name: "g", ownerRef: "lost1" } },
        node("c2", { child: { groupRef: "lostGrp", order: 0 } }),
      ],
      links: [
        { from: "a", to: "b", kind: "call", evidence: [] },
        { from: "lost1", to: "lost2", kind: "call", evidence: [] },
      ],
      entries: [{ step: "a", basis: "none" }],
    });
    const r = await sanitizeFlows([f, { ...f, entries: [{ step: "a", basis: "none" }, { step: "lost1", basis: "none" }] }], [], ctxOf(root));
    expect(r.warnings).toEqual(["어느 진입 경로에서도 도달하지 않는 단계가 2개 있습니다."]);
    expect(r.flows[0]!.steps).toHaveLength(8);
    // Entries that are made when none is left reach every step, so nothing is missed.
    const made = await sanitizeFlows([{ ...f, entries: [{ step: "b", basis: "none" }] }], [], ctxOf(root));
    expect(made.warnings).toEqual(["진입 경로 1개를 지웠습니다.", "진입 경로 2개를 만들었습니다."]);
  });

  it("R110: a clean flow gives no warnings", async () => {
    const { root } = env();
    const f = flow({ steps: [node("a")], entries: [{ step: "a", basis: "none" }] });
    const r = await sanitizeFlows([f], [], ctxOf(root));
    expect(r.warnings).toEqual([]);
    expect(r.flows).toEqual([f]);
  });
});

describe("sanitizeFlows, the analyzer's own words (2-9)", () => {
  const trigger = (over: object = {}) => ({ kind: "schedule" as const, name: "nightly", ...over });
  const entryOf = (step: string, over: object = {}) => ({ step, basis: "none" as const, ...over });
  const call = (from: string, to: string, why?: string) => ({ from, to, kind: "call" as const, evidence: [], ...(why === undefined ? {} : { why }) });

  it("R269: of duplicate links the one that stays has the first text there is", async () => {
    const { root } = env();
    const steps = [node("a"), node("b"), node("c")];
    const links = [call("a", "b"), call("a", "b", "first"), call("a", "b", "second"), call("a", "c", "own"), call("a", "c", "other")];
    const r = await sanitizeFlows([flow({ steps, links, entries: [entryOf("a")] })], [], ctxOf(root));
    expect(r.flows[0]!.links.map((l) => [l.to, l.why])).toEqual([["b", "first"], ["c", "own"]]);
  });

  it("R273: a trigger stays on an entry that nothing leads to; the others are dropped and counted", async () => {
    const { root } = env();
    const steps = [node("a"), node("b"), node("job", { kind: "cron", locator: "cron:job" }), node("page", { kind: "screen", locator: "screen:/x" }), node("n")];
    const entries = ["a", "b", "job", "page"].map((step) => entryOf(step, { trigger: trigger() }));
    const r = await sanitizeFlows([flow({ steps, links: [call("a", "b")], entries: [...entries, entryOf("n", { trigger: trigger({ name: "" }) })] })], [], ctxOf(root));
    expect(r.flows[0]!.entries).toEqual([entryOf("a", { trigger: trigger() }), entryOf("job"), entryOf("page"), entryOf("n")]);
    expect(r.warnings).toContain("외부 트리거 4개를 뺐습니다.");
  });

  it("R273: the second entry on a step gives its trigger to the first one when that has none", async () => {
    const { root } = env();
    const steps = [node("a"), node("b")];
    const second = trigger({ name: "second" });
    const r = await sanitizeFlows([flow({ steps, entries: [entryOf("a"), entryOf("a", { trigger: second }), entryOf("b", { trigger: trigger() }), entryOf("b", { trigger: second })] })], [], ctxOf(root));
    expect(r.flows[0]!.entries).toEqual([entryOf("a", { trigger: second }), entryOf("b", { trigger: trigger() })]);
    expect(r.warnings).toContain("외부 트리거 1개를 뺐습니다.");
  });

  it("R273: entries that the server makes have no trigger, and without one there is no warning", async () => {
    const { root } = env();
    const r = await sanitizeFlows([flow({ steps: [node("a"), node("b")], links: [call("a", "b")], entries: [entryOf("b")] })], [], ctxOf(root));
    expect(r.flows[0]!.entries).toEqual([entryOf("a")]);
    expect(r.warnings.join()).not.toContain("트리거");
  });

  it("R274: a line outside the copies or in an unknown repo is dropped alone, counted, and is no path issue of a step", async () => {
    const { root, outside } = env();
    const line = (path: string, repo = "app") => ({ repo, path, line: 1 });
    const steps = ["a", "b", "c", "d"].map((ref) => node(ref));
    const lines = [line("./src/a.ts"), line("../x.ts"), line(join(outside, "secret.ts")), line("src/a.ts", "nope")];
    const entries = steps.map((st, i) => entryOf(st.ref, { trigger: trigger({ line: lines[i] }) }));
    const r = await sanitizeFlows([flow({ steps, entries })], [], ctxOf(root));
    expect(r.flows[0]!.entries.map((e) => e.trigger)).toEqual([trigger({ line: line("src/a.ts") }), trigger(), trigger(), trigger()]);
    expect(r.triggerLinesOut).toBe(3); // the verifier warns, with the ones it drops itself
    expect([...r.pathIssues]).toEqual([]);
  });
});
