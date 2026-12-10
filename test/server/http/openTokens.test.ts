// test/server/http/openTokens.test.ts
import { it, expect } from "vitest";
import { OpenTokens } from "../../../src/server/http/openTokens";

it("issues single-use tokens that expire and are capped (R17)", () => {
  let now = 0; const tokens = new OpenTokens({ now: () => now });
  const a = tokens.issue();
  expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(tokens.consume(a)).toBe(true);
  expect(tokens.consume(a)).toBe(false);
  const b = tokens.issue(); now += 600_001;
  expect(tokens.consume(b)).toBe(false);
  const first = tokens.issue();
  for (let i = 0; i < 20; i++) tokens.issue();
  expect(tokens.consume(first)).toBe(false);
  expect(tokens.consume(undefined)).toBe(false);
});
