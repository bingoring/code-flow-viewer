import { appendFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { SessionBuilder } from "../../helpers/sessionBuilder";
import { makeTestHome } from "../../helpers/testHome";
import { readSession } from "../../../src/server/sessions/readSession";

let grow: () => void = () => {};
// The subagent files are listed between the two reads of the session file.
vi.mock("../../../src/server/sessions/projects", async (original) => {
  const projects = await original<typeof import("../../../src/server/sessions/projects")>();
  return { ...projects, subagentFilesOf: (file: string) => (grow(), projects.subagentFilesOf(file)) };
});

const homes: { cleanup(): void }[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) h.cleanup();
});

it("W4: what a running session adds between the two reads of its file is left out of both", async () => {
  const t = makeTestHome();
  homes.push(t);
  const session = (text: string): SessionBuilder => {
    const s = new SessionBuilder({ home: t.home, cwd: "/w" }).user(text);
    s.toolUse("Bash", { command: text });
    return s;
  };
  const { file } = session("one").write();
  let grown = 0;
  grow = () => {
    grown++;
    appendFileSync(file, session("two").content());
  };
  const r = await readSession({ home: t.home, file });
  expect(grown).toBe(1);
  expect([r.summary.instructionCount, r.instructions.length, r.activities.length]).toEqual([1, 1, 1]);
  grow = () => {};
  expect((await readSession({ home: t.home, file })).instructions).toHaveLength(2);
});
