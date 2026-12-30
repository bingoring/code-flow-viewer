// Dev-only: bundles scripts/explain/main.ts (so the server code runs as TypeScript) and runs it (2-14 R491).
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = join(root, "node_modules", ".cache", "cfv-explain", "main.mjs");

await build({
  absWorkingDir: root,
  entryPoints: [join(root, "scripts/explain/main.ts")],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  banner: {
    js: "import { createRequire as __cfvCreateRequire } from 'node:module'; const require = __cfvCreateRequire(import.meta.url);",
  },
  logLevel: "warning",
});

const { main } = await import(pathToFileURL(outfile).href);
process.exitCode = await main(process.argv.slice(2));
