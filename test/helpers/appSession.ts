import type { App } from "../../src/server/http/app";

export type ScreenHeaders = { cookie: string; "x-cfv-page": string };

/** What the browser of a signed-in screen sends with every request: the cookie, and the key in the page that /open gave (R373). */
export function screenHeaders(setCookie: unknown, page: string): ScreenHeaders {
  return { cookie: String(setCookie).split(";")[0]!, "x-cfv-page": /<meta name="cfv-page-key" content="([^"]*)">/.exec(page)?.[1] ?? "" };
}

/** The same for an answer of `fetch` to the link of the open command. */
export const screenHeadersOf = async (opened: Response): Promise<ScreenHeaders> => screenHeaders(opened.headers.get("set-cookie"), await opened.text());

export const PORT = 47310;
export const KEY = "k".repeat(43);
export const HOST = { host: `127.0.0.1:${PORT}` };
export const ORIGIN = `http://127.0.0.1:${PORT}`;

/** Issues an open token with the CLI key and exchanges it for a web session: `screen` holds its headers. */
export async function login(app: App) {
  const url = new URL((await app.inject({ method: "POST", url: "/cli/open-token", headers: { ...HOST, "x-cfv-key": KEY } })).json().url);
  const res = await app.inject({ method: "GET", url: `/open${url.search}`, headers: HOST });
  return { res, token: url.searchParams.get("token")!, screen: screenHeaders(res.headers["set-cookie"], res.body) };
}
