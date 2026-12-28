import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { candidateProjectDirs, enc, projectsRoot, sessionFilesIn, subagentFilesOf } from "../../../src/server/sessions/projects";

let t: TestHome;
afterEach(() => t?.cleanup());

const mk = (name: string) => {
  const d = join(projectsRoot(t.home), name);
  mkdirSync(d, { recursive: true });
  return d;
};

describe("projects", () => {
  it("R57: enc replaces every non-alphanumeric character with '-'", () => expect(enc("/a/b.c_d/한")).toBe("-a-b-c-d--"));

  it("R57: candidates are the exact name, the name plus '-', and names longer than 200, for the root and each outside copy", async () => {
    t = makeTestHome();
    const long = "x".repeat(201);
    const names = [enc("/w/root"), `${enc("/w/root")}-api`, enc("/w/rootx"), enc("/o/copy"), `${enc("/o/copy")}-sub`, "other", long];
    const dirs = Object.fromEntries(names.map((n) => [n, mk(n)]));
    writeFileSync(join(projectsRoot(t.home), `${enc("/w/root")}-file`), "not a folder");
    const got = await candidateProjectDirs(t.home, ["/w/root", "/o/copy"]);
    expect(got.sort()).toEqual([dirs[enc("/w/root")], dirs[`${enc("/w/root")}-api`], dirs[enc("/o/copy")], dirs[`${enc("/o/copy")}-sub`], dirs[long]].sort());
  });

  it("R57: no projects folder gives an empty list", async () => {
    t = makeTestHome();
    expect(await candidateProjectDirs(t.home, ["/w/root"])).toEqual([]);
  });

  it("R57: only UUID-named .jsonl files are sessions; a subagents folder sets hasSubagents", async () => {
    t = makeTestHome();
    const a = new SessionBuilder({ home: t.home, cwd: "/w/root" });
    a.user("one");
    a.subagent("a1").user("sub");
    const w = a.write();
    const b = new SessionBuilder({ home: t.home, cwd: "/w/root" });
    b.user("two");
    b.write();
    writeFileSync(join(w.projectDir, "notes.jsonl"), "{}\n");
    writeFileSync(join(w.projectDir, `${a.sessionId}.json`), "{}\n");
    const r = await sessionFilesIn(w.projectDir);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.files.map((f) => [f.id, f.hasSubagents]).sort()).toEqual([[a.sessionId, true], [b.sessionId, false]].sort());
    expect(r.files.every((f) => f.file === join(w.projectDir, `${f.id}.jsonl`))).toBe(true);
  });

  it("R57: a folder that cannot be listed is ok: false", async () => {
    t = makeTestHome();
    expect(await sessionFilesIn(join(t.home, "missing"))).toEqual({ ok: false });
  });

  it("R57: a session whose only subagent is in a nested folder has hasSubagents true", async () => {
    t = makeTestHome();
    const a = new SessionBuilder({ home: t.home, cwd: "/w/root" });
    a.user("one");
    a.subagent("wf1", {}, { folder: "workflows/run-1" }).user("sub");
    const w = a.write();
    const r = await sessionFilesIn(w.projectDir);
    expect(r.ok && r.files.map((f) => f.hasSubagents)).toEqual([true]);
  });
});

describe("subagentFilesOf", () => {
  // Writes files under <session>/subagents/ and returns that folder.
  function layout(files: string[]): { sessionFile: string; sub: string } {
    t = makeTestHome();
    const dir = mk(enc("/w/root"));
    const id = "0b3f6f1e-1111-4222-8333-944455556666";
    const sessionFile = join(dir, `${id}.jsonl`);
    writeFileSync(sessionFile, "");
    const sub = join(dir, id, "subagents");
    for (const f of files) {
      mkdirSync(dirname(join(sub, f)), { recursive: true });
      writeFileSync(join(sub, f), "");
    }
    return { sessionFile, sub };
  }

  it("R57: agent files up to 3 folders below subagents/ are read; meta and journal files are not agents; symlinks are not followed", async () => {
    const { sessionFile, sub } = layout([
      "agent-top.jsonl",
      "agent-top.meta.json",
      "journal.jsonl",
      "journal.meta.json",
      "workflows/run-1/agent-wf.jsonl",
      "workflows/run-1/agent-wf.meta.json",
      "workflows/run-1/journal.jsonl",
      "a/b/c/agent-deep3.jsonl",
      "a/b/c/d/agent-deep4.jsonl",
    ]);
    symlinkSync(join(sub, "workflows", "run-1"), join(sub, "link")); // followed, it would give a shallower "wf"
    symlinkSync(join(sub, "agent-top.jsonl"), join(sub, "agent-sym.jsonl"));
    expect(await subagentFilesOf(sessionFile)).toEqual([
      { agentId: "deep3", file: join(sub, "a/b/c/agent-deep3.jsonl"), metaFile: join(sub, "a/b/c/agent-deep3.meta.json") },
      { agentId: "top", file: join(sub, "agent-top.jsonl"), metaFile: join(sub, "agent-top.meta.json") },
      { agentId: "wf", file: join(sub, "workflows/run-1/agent-wf.jsonl"), metaFile: join(sub, "workflows/run-1/agent-wf.meta.json") },
    ]);
  });

  it.each(["the session's folder", "its subagents folder"])("R381: %s is not read when it is a link to another place", async (which) => {
    const { sessionFile, sub } = layout(["agent-top.jsonl"]);
    expect(await subagentFilesOf(sessionFile)).toHaveLength(1);
    const moved = which === "its subagents folder" ? sub : dirname(sub);
    renameSync(moved, join(t.home, "elsewhere"));
    symlinkSync(join(t.home, "elsewhere"), moved);
    expect(await subagentFilesOf(sessionFile)).toEqual([]);
    const r = await sessionFilesIn(dirname(sessionFile));
    expect(r.ok && r.files.map((f) => f.hasSubagents)).toEqual([false]);
  });

  it("R57: a duplicate id keeps the shallower file, then the lexicographically first relative path", async () => {
    const { sessionFile, sub } = layout([
      "x/agent-d1.jsonl",
      "agent-d1.jsonl",
      // same depth: "a-b/…" sorts before "a/…" ('-' < '/'), though the folder "a" sorts before "a-b"
      "a/agent-d2.jsonl",
      "a-b/agent-d2.jsonl",
    ]);
    expect((await subagentFilesOf(sessionFile)).map((s) => [s.agentId, s.file])).toEqual([
      ["d1", join(sub, "agent-d1.jsonl")],
      ["d2", join(sub, "a-b/agent-d2.jsonl")],
    ]);
  });

  it("R57: collecting stops at the per-session cap of subagent files (10,000; 2 here)", async () => {
    const { sessionFile } = layout(["agent-a.jsonl", "agent-b.jsonl", "agent-c.jsonl", "n/agent-d.jsonl"]);
    expect((await subagentFilesOf(sessionFile, { maxFiles: 2 })).map((s) => s.agentId)).toEqual(["a", "b"]);
    expect((await subagentFilesOf(sessionFile)).map((s) => s.agentId)).toEqual(["a", "b", "c", "d"]);
  });
});
