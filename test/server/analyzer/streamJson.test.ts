import { it, expect } from "vitest";
import { parseStreamLine, checkInit } from "../../../src/server/analyzer/streamJson";

it("skips non-JSON lines and keeps unknown types (R29)", () => {
  expect(parseStreamLine("not json")).toBeNull();
  expect(parseStreamLine('{"type":"rate_limit_event"}')).toEqual({ type: "rate_limit_event" });
});

it("compares tools as a set and requires no MCP servers (R28)", () => {
  const init = (tools: string[], mcp: unknown[] = []) => ({ type: "system", subtype: "init", tools, mcp_servers: mcp });
  expect(checkInit(init(["Glob", "StructuredOutput", "Read", "Grep"]))).toEqual({ ok: true });
  const missing = checkInit(init(["Read", "Grep", "Glob"]));
  expect(missing.ok).toBe(false);
  expect(!missing.ok && missing.detail).toContain("StructuredOutput");
  const extra = checkInit(init(["Read", "Grep", "Glob", "StructuredOutput", "Bash"], [{ name: "x" }]));
  expect(!extra.ok && extra.detail).toContain("Bash");
  expect(!extra.ok && extra.detail).toContain("MCP 1");
});

it("one tool too many, or one MCP server, is enough to refuse the start (R28)", () => {
  const start = { type: "system", subtype: "init", tools: ["Read", "Grep", "Glob", "StructuredOutput"], mcp_servers: [] as unknown[] };
  expect(checkInit(start)).toEqual({ ok: true });
  expect(checkInit({ ...start, tools: [...start.tools, "Bash"] })).toEqual({ ok: false, detail: "남는 도구: Bash" });
  expect(checkInit({ ...start, mcp_servers: [{ name: "x" }] })).toEqual({ ok: false, detail: "MCP 1개" });
});

it("fails closed when mcp_servers is missing or not an array (R28)", () => {
  const base = { type: "system", subtype: "init", tools: ["Read", "Grep", "Glob", "StructuredOutput"] };
  expect(checkInit(base).ok).toBe(false);
  expect(checkInit({ ...base, mcp_servers: "none" }).ok).toBe(false);
});
