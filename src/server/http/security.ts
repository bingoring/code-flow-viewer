import { timingSafeEqual } from "node:crypto";

export const SECURITY_HEADERS: Record<string, string> = {
  // R372: default-src does not cover the last three. A page of another local port must not put the screen in a frame.
  "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

// R14: Host must be exactly 127.0.0.1:<port> or localhost:<port>.
export function isAllowedHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

// R20: Origin must be exactly the server's own http origin.
export function isAllowedOrigin(origin: string | undefined, port: number): boolean {
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

// R15: constant-time comparison; lengths are checked first because timingSafeEqual requires equal lengths.
export function keysEqual(given: string | undefined, key: string): boolean {
  if (given === undefined) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

// R16: the Cookie header is split on ";" and read directly. R372: every value of the name, because a page of another
// local port can set one of its own in front of ours.
export function readCookies(header: string | undefined, name: string): string[] {
  if (!header) return [];
  const out: string[] = [];
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    if (value !== "") out.push(value);
  }
  return out;
}
