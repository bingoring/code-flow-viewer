import { build } from "esbuild";
import { build as viteBuild } from "vite";
import { dirname, join } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** UTC build time as YYYYMMDDHHmmss (R12). */
export function makeBuildId(date) {
  return date.toISOString().slice(0, 19).replace(/[-:T]/g, "");
}

/** Bundles the server entry into one ESM file; esbuild is run with cwd = repo root. */
export async function buildServer({ outfile, buildId }) {
  await build({
    entryPoints: [join(root, "src/server/cli/main.ts")],
    outfile,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    define: { __CFV_BUILD_ID__: JSON.stringify(buildId) },
    banner: {
      js: "import { createRequire as __cfvCreateRequire } from 'node:module'; const require = __cfvCreateRequire(import.meta.url);",
    },
    logLevel: "warning",
  });
}

/** Builds the web screen with Vite into outDir (same-origin files only, no inline scripts). */
export async function buildWeb({ outDir }) {
  await viteBuild({
    configFile: join(root, "vite.config.ts"),
    build: { outDir, emptyOutDir: true },
    logLevel: "warning",
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const buildId = makeBuildId(new Date());
  await buildServer({ outfile: join(root, "plugin/dist/server.mjs"), buildId });
  console.log(`built plugin/dist/server.mjs (build ${buildId})`);
  await buildWeb({ outDir: join(root, "plugin/dist/web") });
  console.log("built plugin/dist/web");
}
