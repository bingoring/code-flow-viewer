import pkg from "../../package.json" with { type: "json" };

export const APP_NAME = "code-flow-viewer";

// Replaced at bundle time by esbuild --define; undefined when running from source.
declare const __CFV_BUILD_ID__: string;

export function appVersion(): string {
  const buildId = typeof __CFV_BUILD_ID__ === "undefined" ? "dev" : __CFV_BUILD_ID__;
  return `${pkg.version}+${buildId}`;
}
