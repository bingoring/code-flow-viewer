// test/server/http/security.test.ts
import { it, expect } from "vitest";
import { isAllowedHost, isAllowedOrigin, keysEqual, readCookies } from "../../../src/server/http/security";

it("allows only loopback Host on the real port (R14)", () => {
  expect(isAllowedHost("127.0.0.1:47310", 47310)).toBe(true);
  expect(isAllowedHost("localhost:47310", 47310)).toBe(true);
  for (const h of ["127.0.0.1", "127.0.0.1:47311", "evil.test:47310", undefined]) expect(isAllowedHost(h, 47310)).toBe(false);
});

it("allows only the server's own Origin (R20)", () => {
  expect(isAllowedOrigin("http://127.0.0.1:47310", 47310)).toBe(true);
  expect(isAllowedOrigin("http://localhost:47310", 47310)).toBe(true);
  for (const o of ["https://127.0.0.1:47310", "http://127.0.0.1:9999", "null", undefined]) expect(isAllowedOrigin(o, 47310)).toBe(false);
});

it("compares keys and reads the session cookie (R15, R16)", () => {
  expect(keysEqual("abc", "abc")).toBe(true);
  expect(keysEqual("abd", "abc")).toBe(false);
  expect(keysEqual("ab", "abc")).toBe(false);
  expect(keysEqual(undefined, "abc")).toBe(false);
  expect(readCookies("a=1; cfv_session=xyz; b=2", "cfv_session")).toEqual(["xyz"]);
  expect(readCookies("cfv_session=x; cfv_session=y", "cfv_session")).toEqual(["x", "y"]);
  expect(readCookies("a=1", "cfv_session")).toEqual([]);
  expect(readCookies(undefined, "cfv_session")).toEqual([]);
  expect(readCookies("cfv_session=", "cfv_session")).toEqual([]);
});
