// node build.mjs <out folder>: bundles the mockup and serves it on 127.0.0.1:4181 with the headers of the real server.
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
mkdirSync(out, { recursive: true });
// The dots of the timeline and of a file in another repo go (decision 8). The real files are not touched.
const noDots = { name: "no-dots", setup: (b) => b.onLoad({ filter: /flow\/Timeline\.tsx$/ }, ({ path }) => ({ contents: readFileSync(path, "utf8").replaceAll(" ·</span>", "</span>").replaceAll("회 ·", "회"), loader: "tsx" })) };
await build({ entryPoints: [join(here, "app.jsx")], bundle: true, outdir: out, jsx: "automatic", format: "esm", minify: true, define: { "process.env.NODE_ENV": '"production"' }, plugins: [noDots] });
writeFileSync(join(out, "index.html"), '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>2-8 화면 목업</title><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
const TYPES = { "index.html": "text/html", "app.js": "text/javascript", "app.css": "text/css" };
http.createServer((q, s) => {
  const file = q.url.split("?")[0].slice(1) || "index.html";
  if (!(file in TYPES)) return s.writeHead(404).end();
  s.writeHead(200, { "Content-Security-Policy": "default-src 'self'", "Cache-Control": "no-store", "Content-Type": `${TYPES[file]}; charset=utf-8` }).end(readFileSync(join(out, file)));
}).listen(4181, "127.0.0.1", () => console.log("http://127.0.0.1:4181"));
