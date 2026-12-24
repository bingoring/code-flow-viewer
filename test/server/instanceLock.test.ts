import { afterEach, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { holdInstance, instanceHeld } from "../../src/server/lifecycle/instanceLock";
import { scratch } from "../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

it("R382: one holder at a time, and asking changes nothing", () => {
  const file = join(s.dir("cfv-hold-"), "server.lock");
  expect(instanceHeld(file)).toBe(false);
  expect(existsSync(file)).toBe(false);
  const release = holdInstance(file, 0);
  expect(release).not.toBeNull();
  expect([instanceHeld(file), instanceHeld(file), holdInstance(file, 0)]).toEqual([true, true, null]);
  release!();
  expect(instanceHeld(file)).toBe(false);
  holdInstance(file, 0)!();
});

it("R382: a holder that is killed leaves nothing held", async () => {
  const file = join(s.dir("cfv-hold-"), "server.lock");
  const child = spawn(process.execPath, ["-e", `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(${JSON.stringify(file)});
db.exec("BEGIN EXCLUSIVE");
console.log("held");
setInterval(() => db, 1000);
`], { stdio: ["ignore", "pipe", "ignore"] });
  await once(child.stdout, "data");
  expect(instanceHeld(file)).toBe(true);
  child.kill("SIGKILL");
  await once(child, "exit");
  expect(instanceHeld(file)).toBe(false);
});
