import { afterAll, describe, expect, it } from "vitest";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEPT_LOG_BYTES, MAX_LOG_BYTES, trimLog } from "../../src/server/lifecycle/serverLog";

const base = mkdtempSync(join(tmpdir(), "cfv-log-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** A file of `size` bytes in numbered lines of 100 bytes, trimmed as the output of a server whose log is `log`, then written to. */
function trimmed(size: number, log?: string): { text: string; before: string } {
  const file = join(base, "server.log");
  const before = Array.from({ length: Math.ceil(size / 100) }, (_, i) => `${String(i).padStart(99, "0")}\n`).join("").slice(0, size);
  writeFileSync(file, before);
  const fd = openSync(file, "a");
  try {
    trimLog(fd, log ?? file);
    writeSync(fd, "next\n");
  } finally {
    closeSync(fd);
  }
  return { text: readFileSync(file, "utf8"), before };
}

describe("trimLog (R412)", () => {
  it("leaves a log alone up to its limit", () => {
    const { text, before } = trimmed(MAX_LOG_BYTES);
    expect(text === `${before}next\n`).toBe(true);
  });
  it("keeps the last whole lines of one that is over it, and what is written next comes after them", () => {
    const { text, before } = trimmed(MAX_LOG_BYTES + 1);
    expect(text.length).toBeGreaterThan(KEPT_LOG_BYTES - 200);
    expect(text.length).toBeLessThan(KEPT_LOG_BYTES + 200);
    expect(text.slice(0, 100)).toMatch(/^\d{99}\n$/);
    expect(`${before}next\n`.endsWith(text)).toBe(true);
  });
  it("leaves the output alone when it is not the log", () => {
    const other = join(base, "other.log");
    writeFileSync(other, "");
    expect(trimmed(MAX_LOG_BYTES + 1, other).text.length).toBe(MAX_LOG_BYTES + 6);
    expect(statSync(other).size).toBe(0);
  });
});
