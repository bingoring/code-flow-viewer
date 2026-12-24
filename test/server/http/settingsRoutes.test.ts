import { describe, it, expect, afterEach } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { makeTestHome, type TestHome } from "../../helpers/testHome";
import { scratch } from "../../helpers/scratch";
import { HOST, KEY, login, ORIGIN, PORT } from "../../helpers/appSession";
import { buildApp } from "../../../src/server/http/app";
import { OpenTokens, WebSessions } from "../../../src/server/http/openTokens";
import { dataDirPaths, ensureDataDir } from "../../../src/server/dataDir";
import { migrate, openDatabase } from "../../../src/server/store/db";
import { getModelSetting } from "../../../src/server/store/settingsStore";
import type { ServerEvent } from "../../../src/shared/api";

const s = scratch();
let t: TestHome;
afterEach(() => { t?.cleanup(); s.cleanup(); });

async function setup() {
  t = makeTestHome();
  const d = dataDirPaths(t.home);
  ensureDataDir(d);
  const db: DatabaseSync = s.db(openDatabase(d.db));
  migrate(db);
  const events: ServerEvent[] = [];
  const app = buildApp({
    key: KEY, port: () => PORT, tokens: new OpenTokens(), sessions: new WebSessions(), stopping: () => false,
    health: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", pid: 1, port: PORT, startedAt: "s", busy: false }),
    status: () => ({ app: "code-flow-viewer", version: "v", instanceId: "i", startedAt: "s", dataDir: "/d", schemaVersion: 6, sessionStartEvents: 0, probeRunning: false, lastProbe: null, activeRun: null }),
    assets: new Map(), probe: { run: async () => { throw new Error("unused"); } }, onStopRequested: () => {}, log: () => {},
    settings: { db, log: () => {}, notify: (e) => events.push(e) },
  });
  const { screen } = await login(app);
  const post = (payload?: unknown, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url: "/api/settings", payload: payload as object, headers: { ...HOST, ...screen, origin: ORIGIN, ...headers } });
  const get = () => app.inject({ url: "/api/settings", headers: { ...HOST, ...screen } });
  return { app, post, get, db, events };
}

describe("settings routes", () => {
  it("R213: GET is {model:null} at first, POST stores a model and GET returns it", async () => {
    const x = await setup();
    expect((await x.get()).json()).toEqual({ model: null });
    const r = await x.post({ model: "claude-sonnet-4-5" });
    expect([r.statusCode, r.json()]).toEqual([200, { model: "claude-sonnet-4-5" }]);
    expect((await x.get()).json()).toEqual({ model: "claude-sonnet-4-5" });
    expect(getModelSetting(x.db)).toBe("claude-sonnet-4-5");
  });

  it("R213: POST null deletes the row", async () => {
    const x = await setup();
    await x.post({ model: "opus" });
    const r = await x.post({ model: null });
    expect([r.statusCode, r.json()]).toEqual([200, { model: null }]);
    expect(x.db.prepare("SELECT COUNT(*) AS n FROM settings WHERE key = 'model'").get()).toEqual({ n: 0 });
  });

  it("R213: values that do not match MODEL (including opus[1m]), unknown keys and bad bodies are 400 invalid_body and store nothing", async () => {
    const x = await setup();
    for (const body of [{ model: "opus[1m]" }, { model: "" }, { model: "-x" }, { model: "a b" }, { model: "a".repeat(129) }, { model: 1 }, {}, { model: null, extra: 1 }, undefined]) {
      const r = await x.post(body);
      expect([JSON.stringify(body), r.statusCode, r.json()]).toEqual([JSON.stringify(body), 400, { error: "invalid_body" }]);
    }
    const json = { "content-type": "application/json" };
    for (const payload of ["{bad", ""]) {
      const r = await x.post(payload, json);
      expect([payload, r.statusCode, r.json()]).toEqual([payload, 400, { error: "invalid_body" }]);
    }
    expect(getModelSetting(x.db)).toBeNull();
    expect(x.events).toEqual([]);
  });

  it("R213: a stored model publishes one settings event; a wrong Origin is 403", async () => {
    const x = await setup();
    await x.post({ model: "opus" });
    expect(x.events).toEqual([{ kind: "settings", data: {} }]);
    const bad = await x.post({ model: "sonnet" }, { origin: "http://evil.example" });
    expect([bad.statusCode, bad.json()]).toEqual([403, { error: "origin_not_allowed" }]);
    expect(getModelSetting(x.db)).toBe("opus");
  });
});
