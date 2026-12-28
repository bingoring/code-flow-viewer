import { afterAll, describe, expect, it } from "vitest";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R417 (R-1): a piece of a route that is not read fits no piece of an endpoint, and one that may be left out fits with and without it.

const s = scratch();
afterAll(() => s.cleanup());

const OK = "confirmed";
const NO = "not_in_registration";

const endpoint = (locator: string, line: string, path = "src/a.ts"): Promise<string> => codeRepo(s, { [path]: [line, "", ""] }).step("endpoint", locator, `${path}:1`);

describe("a route with a piece that is not read (R417)", () => {
  it.each([
    ["app.get('/orders{/:id}', show);", "GET /admin/users/:id"],
    ["app.get('/orders{/:id}', show);", "GET /users"],
    ["app.get('/orders{/:id}{/:part}', show);", "GET /users/:id/:part"],
    ["app.get('/(login|signin)', show);", "GET /orders"],
    ["app.get(`/${name}`, list);", "GET /orders/:id"],
    ["app.get('/' + name, show);", "GET /orders/:id"],
    ["app.post('/v1/orders:cancel', cancel);", "POST /v1/orders"],
    ["app.post('/v1/orders:cancel', cancel);", "POST /v1/users"],
    ["app.get('/ab?cd', show);", "GET /orders"],
    ["app.get('/my orders', show);", "GET /users"],
    ["app.get('/orders/(\\\\d+)-x', show);", "GET /orders/new"],
  ])("%s is not %s", async (line, locator) => {
    expect(await endpoint(locator, line)).not.toBe(OK);
  });

  it("nor is the one of an annotation", async () => {
    expect(await endpoint("POST /orders/:id", '@PostMapping("/{id}:cancel") public void cancel() {}', "src/A.java")).toBe(NO);
  });

  it.each([
    ["app.get('/orders{/:id}', show);", "GET /orders/:id"],
    ["app.get('/orders{/:id}', show);", "GET /orders"],
    ["app.get('/orders{/:id}', show);", "GET /api/orders/:id"],
    ["app.get('/orders{/:id}{/:part}', show);", "GET /orders/:id/:part"],
    ["app.get(`/${name}`, list);", "GET /:name"],
    ["app.get(`/orders/${name}`, list);", "GET /api/orders/:name"],
    ["app.get(`${BASE}/orders`, list);", "GET /api/orders"],
    ["router.get('/:id', show);", "GET /orders/:id"],
    ["app.get('/orders/:id(\\\\d+)', show);", "GET /orders/:id"],
  ])("%s is %s", async (line, locator) => {
    expect(await endpoint(locator, line)).toBe(OK);
  });
});
