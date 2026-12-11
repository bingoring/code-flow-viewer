import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { candidateProjectDirs, enc, projectsRoot, sessionFilesIn } from "../../../src/server/sessions/projects";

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
});
