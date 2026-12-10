import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildServer } from "../../scripts/build.mjs";

/** Builds the server bundle into <dir>/server.mjs (and a fixture screen when web is set); returns its path. */
export async function buildServerBundle(dir: string, buildId: string, opts: { web?: boolean } = {}): Promise<string> {
  const outfile = join(dir, "server.mjs");
  await buildServer({ outfile, buildId });
  if (opts.web) {
    mkdirSync(join(dir, "web"), { recursive: true });
    writeFileSync(join(dir, "web", "index.html"), "<!doctype html><title>fixture</title>");
  }
  return outfile;
}
