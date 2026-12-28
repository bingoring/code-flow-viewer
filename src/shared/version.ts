import pkg from "../../package.json" with { type: "json" };

export const APP_NAME = "code-flow-viewer";

// Replaced at bundle time by esbuild --define; undefined when running from source.
declare const __CFV_BUILD_ID__: string;

const PARTS = /^(\d+)\.(\d+)\.(\d+)(?:\+(\d{14})|-v(\d+))$/;

/** R383: whether app or analyzer version `a` is later than `b`; false when one of them has no order (a development build). */
export function isLaterVersion(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => PARTS.exec(v)?.slice(1).map((n) => Number(n ?? 0)));
  if (!x || !y) return false;
  const i = x.findIndex((n, k) => n !== y[k]);
  return i !== -1 && x[i]! > y[i]!;
}

export function appVersion(): string {
  const buildId = typeof __CFV_BUILD_ID__ === "undefined" ? "dev" : __CFV_BUILD_ID__;
  return `${pkg.version}+${buildId}`;
}
