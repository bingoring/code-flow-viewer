// Worker for the multi-process start lock test: argv = lockDir, holderDir, durationMs.
import { mkdirSync, rmdirSync } from "node:fs";
import { registerHooks } from "node:module";

// src uses extensionless relative imports (bundler resolution); let Node's type stripping find the .ts file.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (e) {
      if (e?.code === "ERR_MODULE_NOT_FOUND" && /^\.{1,2}\//.test(specifier)) return next(`${specifier}.ts`, context);
      throw e;
    }
  },
});
// Imported after the hook is registered: a static import would resolve before it.
const { withStartLock } = await import("../../src/server/lifecycle/startLock.ts");

const [lockDir, holderDir, durationMs] = process.argv.slice(2);
const end = Date.now() + Number(durationMs);
let count = 0;
while (Date.now() < end) {
  await withStartLock(
    lockDir,
    async () => {
      mkdirSync(holderDir); // EEXIST means another process holds the lock at the same time
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 3)));
      rmdirSync(holderDir);
    },
    { pollMs: 1, waitMs: 10000 },
  );
  count++;
}
console.log(count);
