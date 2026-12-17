// Dev-only: bundles scripts/demo/main.ts (so the server code and the test helpers run as TypeScript), builds the screen
// and runs the demo (R171). The bundle sits in a folder right under test/, because the helpers look for the example repos
// and the fake claude from their own place.
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildWeb } from "./build.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "test", ".demo");
const outfile = join(outDir, "main.mjs");
const webDir = join(outDir, "web");

await build({
  absWorkingDir: root,
  entryPoints: [join(root, "scripts/demo/main.ts")],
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
await buildWeb({ outDir: webDir });

const { main } = await import(pathToFileURL(outfile).href);
// Everything is stopped by now. Only the timer that would kill a stubborn claude is left when an analysis was cut short,
// and it would keep the process alive for 3 seconds.
process.exit(await main(process.argv.slice(2), webDir));
