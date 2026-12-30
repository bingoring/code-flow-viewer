// node build.mjs <out folder>: bundles the mockup and serves it on 127.0.0.1:4213 with the headers of the real server.
// The screen is the real one of src/web. patches.mjs changes a few places of it in the bundle only; src/ is not touched.
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PATCHES } from "./patches.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
mkdirSync(out, { recursive: true });
const patched = {
  name: "patched",
  setup(b) {
    b.onLoad({ filter: /src\/web\/flow\/\w+\.tsx?$/ }, ({ path }) => {
      let contents = readFileSync(path, "utf8");
      for (const [from, to] of PATCHES[path.slice(path.lastIndexOf("/") + 1)] ?? []) {
        if (contents.split(from).length !== 2) throw new Error(`patch does not fit ${path}: ${from}`);
        contents = contents.replace(from, () => to.replaceAll("@mock", here));
      }
      return { contents, loader: path.endsWith("x") ? "tsx" : "ts" };
    });
  },
};
await build({ entryPoints: [join(here, "app.jsx")], bundle: true, outdir: out, jsx: "automatic", format: "esm", minify: true, define: { "process.env.NODE_ENV": '"production"' }, plugins: [patched] });
writeFileSync(join(out, "index.html"), '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>2-13 화면 목업</title><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
const TYPES = { "index.html": "text/html", "app.js": "text/javascript", "app.css": "text/css" };
http.createServer((q, s) => {
  const file = q.url.split("?")[0].slice(1) || "index.html";
  if (!(file in TYPES)) return s.writeHead(404).end();
  s.writeHead(200, { "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'", "Cache-Control": "no-store", "Content-Type": `${TYPES[file]}; charset=utf-8` }).end(readFileSync(join(out, file)));
}).listen(4213, "127.0.0.1", () => console.log("http://127.0.0.1:4213"));
