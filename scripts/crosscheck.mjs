// Dev-only: bundles scripts/crosscheck/main.ts (so the server code runs as TypeScript) and runs it (R81, W6).
// The bundle sits under the repo's node_modules, so the external SDK resolves from the repo's node_modules.
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = join(root, "node_modules", ".cache", "cfv-crosscheck", "main.mjs");

await build({
  absWorkingDir: root,
  entryPoints: [join(root, "scripts/crosscheck/main.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["@anthropic-ai/claude-agent-sdk"],
  banner: {
    js: "import { createRequire as __cfvCreateRequire } from 'node:module'; const require = __cfvCreateRequire(import.meta.url);",
  },
  logLevel: "warning",
});

const { main } = await import(pathToFileURL(outfile).href);
process.exitCode = await main(process.argv.slice(2));
