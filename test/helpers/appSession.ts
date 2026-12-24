import type { App } from "../../src/server/http/app";

/** What the browser of a signed-in screen sends with every request: the cookie, and the key that /open put in the page's address (R373). */
export function screenHeaders(setCookie: unknown, location: unknown): { cookie: string; "x-cfv-page": string } {
  return { cookie: String(setCookie).split(";")[0]!, "x-cfv-page": new URL(String(location), "http://127.0.0.1").searchParams.get("k") ?? "" };
}

/** The same for an answer of `fetch` to the link of the open command. */
export const screenHeadersOf = (opened: Response) => screenHeaders(opened.headers.get("set-cookie"), opened.headers.get("location"));

export const PORT = 47310;
export const KEY = "k".repeat(43);
export const HOST = { host: `127.0.0.1:${PORT}` };
export const ORIGIN = `http://127.0.0.1:${PORT}`;

/** Issues an open token with the CLI key and exchanges it for a web session: `screen` holds its headers. */
export async function login(app: App) {
  const url = new URL((await app.inject({ method: "POST", url: "/cli/open-token", headers: { ...HOST, "x-cfv-key": KEY } })).json().url);
  const res = await app.inject({ method: "GET", url: `/open${url.search}`, headers: HOST });
  return { res, token: url.searchParams.get("token")!, screen: screenHeaders(res.headers["set-cookie"], res.headers.location) };
}
