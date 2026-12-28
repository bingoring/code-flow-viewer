import { describe, it, expect, afterEach } from "vitest";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../helpers/scratch";
import { readServerInfo, writeServerInfo, removeServerInfoIfOwned, type ServerInfo } from "../../src/server/lifecycle/serverInfo";

const info: ServerInfo = { app: "code-flow-viewer", version: "0.1.0+1", instanceId: "i-1", pid: 123, port: 47310, key: "k".repeat(43), startedAt: "2026-12-10T00:00:00.000Z" };
const s = scratch();
afterEach(() => s.cleanup());
const dir = () => s.dir("cfv-si-");

describe("serverInfo (R9)", () => {
  it("writes atomically with mode 0600 and reads back", () => {
    const d = dir(); const f = join(d, "server.json");
    writeServerInfo(f, info);
    expect(readServerInfo(f)).toEqual(info);
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readdirSync(d)).toEqual(["server.json"]);
  });

  it("leaves no file with the key behind when it cannot be put in its place", () => {
    const d = dir(); const f = join(d, "server.json");
    mkdirSync(join(f, "in-the-way"), { recursive: true });
    expect(() => writeServerInfo(f, info)).toThrow();
    expect(readdirSync(d)).toEqual(["server.json"]);
  });

  it("reads missing, broken or foreign files as null", () => {
    const d = dir(); const f = join(d, "server.json");
    expect(readServerInfo(f)).toBeNull();
    writeFileSync(f, "{not json");
    expect(readServerInfo(f)).toBeNull();
    writeFileSync(f, JSON.stringify({ ...info, app: "other" }));
    expect(readServerInfo(f)).toBeNull();
  });

  it("removes the file only for its own instance (R11)", () => {
    const f = join(dir(), "server.json");
    writeServerInfo(f, info);
    expect(removeServerInfoIfOwned(f, "i-2")).toBe(false);
    expect(existsSync(f)).toBe(true);
    expect(removeServerInfoIfOwned(f, "i-1")).toBe(true);
    expect(existsSync(f)).toBe(false);
  });
});
