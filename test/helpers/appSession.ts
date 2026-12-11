import type { App } from "../../src/server/http/app";

export const PORT = 47310;
export const KEY = "k".repeat(43);
export const HOST = { host: `127.0.0.1:${PORT}` };
export const ORIGIN = `http://127.0.0.1:${PORT}`;

/** Issues an open token with the CLI key and exchanges it for a web session cookie. */
export async function login(app: App) {
  const url = new URL((await app.inject({ method: "POST", url: "/cli/open-token", headers: { ...HOST, "x-cfv-key": KEY } })).json().url);
  const res = await app.inject({ method: "GET", url: `/open${url.search}`, headers: HOST });
  return { res, token: url.searchParams.get("token")!, cookie: String(res.headers["set-cookie"]).split(";")[0]! };
}
