import { describe, it, expect, afterEach } from "vitest";
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { scratch } from "../helpers/scratch";
import { dataDirPaths, ensureDataDir } from "../../src/server/dataDir";

const mode = (p: string) => statSync(p).mode & 0o777;
const s = scratch();
afterEach(() => s.cleanup());

describe("dataDir", () => {
  it("lays out paths under <home>/.code-flow-viewer (R1)", () => {
    const d = dataDirPaths("/h");
    expect(d.root).toBe("/h/.code-flow-viewer");
    expect(d.serverJson).toBe("/h/.code-flow-viewer/server.json");
    expect(d.inboxRejected).toBe("/h/.code-flow-viewer/inbox/rejected");
    expect(d.serverLog).toBe("/h/.code-flow-viewer/logs/server.log");
  });

  it("creates folders 0700 and workspaces 0600, and repairs root mode (R2)", () => {
    const d = dataDirPaths(s.dir("cfv-dd-"));
    ensureDataDir(d);
    for (const p of [d.root, d.inbox, d.inboxRejected, d.runs, d.worktrees, d.logs]) expect(mode(p)).toBe(0o700);
    expect(mode(d.workspaces)).toBe(0o600);
    expect(readFileSync(d.workspaces, "utf8")).toBe("");
    chmodSync(d.root, 0o755);
    ensureDataDir(d);
    expect(mode(d.root)).toBe(0o700);
  });

  it("2-1 follow-up: ensureDataDir keeps existing workspaces content", () => {
    const d = dataDirPaths(s.dir("cfv-dd-"));
    ensureDataDir(d);
    writeFileSync(d.workspaces, "/a\n/b\n");
    ensureDataDir(d);
    expect(readFileSync(d.workspaces, "utf8")).toBe("/a\n/b\n");
  });
});
