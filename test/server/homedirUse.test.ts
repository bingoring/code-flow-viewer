import { it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

it("only src/server/cli/main.ts reads the home directory (R1)", () => {
  const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
  expect(files.filter((f) => /\bhomedir\s*\(/.test(readFileSync(join("src", f), "utf8")))).toEqual([join("server", "cli", "main.ts")]);
});

it("R43: only cli/main.ts reads process.env under src/server", () => {
  const files = readdirSync(join("src", "server"), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
  expect(files.filter((f) => /process\.env/.test(readFileSync(join("src", "server", f), "utf8")))).toEqual([join("cli", "main.ts")]);
});
