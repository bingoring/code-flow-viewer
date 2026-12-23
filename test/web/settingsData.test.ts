// R185, R215, R219-R221: what the settings read, and how a read changes what they show. The reader is a fake; no network.
import { describe, it, expect } from "vitest";
import type { JsonOutcome } from "../../src/web/api";
import type { SettingsScope } from "../../src/web/reload";
import { applySettingsRead, fullScope, INITIAL_SETTINGS, readSettings, retryPart, type SettingsRead, type SettingsState } from "../../src/web/settings/data";
import { NOTES, SHOP } from "./sessionFixtures";
import { API, DOCS, STATUS, WEB } from "./settingsFixtures";
import { FAILED_AT } from "./readFailure";

const ok = <T,>(value: T): JsonOutcome<T> => ({ kind: "ok", value });
const ERROR = { kind: "error", at: FAILED_AT } as const;

function reader(answers: Record<string, JsonOutcome<unknown>>) {
  const paths: string[] = [];
  const get = async <T,>(path: string): Promise<JsonOutcome<T>> => {
    paths.push(path);
    return (answers[path] ?? ERROR) as JsonOutcome<T>;
  };
  return { get, paths };
}

const ALL_ANSWERS = {
  "/api/workspaces": ok({ workspaces: [SHOP, NOTES] }),
  "/api/workspaces/1/repos": ok({ repos: [WEB, API, DOCS] }),
  "/api/workspaces/2/repos": ok({ repos: [] }),
  "/api/status": ok(STATUS),
  "/api/settings": ok({ model: "opus" }),
};
const scope = (over: Partial<SettingsScope>): SettingsScope => ({ workspaces: false, reposOf: new Set(), server: false, model: false, ...over });

/** The screen once everything was read. */
const LOADED: SettingsState = {
  noSession: false,
  workspaces: { value: [SHOP, NOTES], failedAt: null },
  repos: new Map([
    [1, { value: [WEB, API, DOCS], failedAt: null }],
    [2, { value: [], failedAt: null }],
  ]),
  status: { value: STATUS, failedAt: null },
  model: { value: { model: "opus" }, failedAt: null },
};

describe("R185: what the settings read", () => {
  it("R185: the first read: the list, the status and the model, then the repos of every workspace listed", async () => {
    const { get, paths } = reader(ALL_ANSWERS);
    const read = await readSettings(get, fullScope(INITIAL_SETTINGS), new Set());
    expect(paths.slice(0, 3).sort()).toEqual(["/api/settings", "/api/status", "/api/workspaces"]);
    expect(paths.slice(3).sort()).toEqual(["/api/workspaces/1/repos", "/api/workspaces/2/repos"]);
    expect(applySettingsRead(INITIAL_SETTINGS, read)).toEqual(LOADED);
  });

  it("R185: a full read again (an open of the stream) covers the repos of every workspace shown", () => {
    expect(fullScope(LOADED)).toEqual({ workspaces: true, reposOf: new Set([1, 2]), server: true, model: true });
  });

  it("R185: a status event reads the list (its counts) and the repos only of a workspace not read yet", async () => {
    const { get, paths } = reader({ ...ALL_ANSWERS, "/api/workspaces": ok({ workspaces: [SHOP, NOTES, { ...NOTES, id: 3, name: "blog" }] }), "/api/workspaces/3/repos": ok({ repos: [] }) });
    await readSettings(get, scope({ workspaces: true, server: true }), new Set([1, 2]));
    expect(paths.sort()).toEqual(["/api/status", "/api/workspaces", "/api/workspaces/3/repos"]);
  });

  it("R185: a workspace event reads the list and that workspace's repos; a model event the model alone", async () => {
    const one = reader(ALL_ANSWERS);
    await readSettings(one.get, scope({ workspaces: true, reposOf: new Set([1]) }), new Set([1, 2]));
    expect(one.paths.sort()).toEqual(["/api/workspaces", "/api/workspaces/1/repos"]);
    const model = reader(ALL_ANSWERS);
    await readSettings(model.get, scope({ model: true }), new Set([1, 2]));
    expect(model.paths).toEqual(["/api/settings"]);
  });

  it("R185: the repos of a workspace no longer listed are not read, and are dropped", async () => {
    const { get, paths } = reader({ ...ALL_ANSWERS, "/api/workspaces": ok({ workspaces: [NOTES] }) });
    const read = await readSettings(get, scope({ workspaces: true, reposOf: new Set([1]) }), new Set([1, 2]));
    expect(paths).toEqual(["/api/workspaces"]);
    const after = applySettingsRead(LOADED, read);
    expect(after.workspaces.value).toEqual([NOTES]);
    expect([...after.repos.keys()]).toEqual([2]);
  });

  it("R185: without the list read, the repos asked for are read as they are", async () => {
    const { get, paths } = reader(ALL_ANSWERS);
    await readSettings(get, scope({ reposOf: new Set([2]) }), new Set([1, 2]));
    expect(paths).toEqual(["/api/workspaces/2/repos"]);
  });
});

describe("R185, R215, R221: a read that fails keeps what is shown and says so", () => {
  it("R185: every part that fails keeps its value and is marked failed; the others change", () => {
    const read: SettingsRead = {
      workspaces: ERROR,
      repos: new Map([
        [1, ERROR],
        [2, ok({ repos: [DOCS] })],
      ]),
      status: ERROR,
      model: { kind: "not_found" },
    };
    const after = applySettingsRead(LOADED, read);
    expect(after.workspaces).toEqual({ value: [SHOP, NOTES], failedAt: FAILED_AT });
    expect(after.repos.get(1)).toEqual({ value: [WEB, API, DOCS], failedAt: FAILED_AT });
    expect(after.repos.get(2)).toEqual({ value: [DOCS], failedAt: null });
    expect(after.status).toEqual({ value: STATUS, failedAt: FAILED_AT });
    expect(after.model).toEqual({ value: { model: "opus" }, failedAt: expect.any(Number) });
    expect(after.noSession).toBe(false);
  });

  it("R185: a first read that fails has nothing to keep", () => {
    const after = applySettingsRead(INITIAL_SETTINGS, { workspaces: ERROR, repos: new Map(), status: ERROR, model: ERROR });
    expect(after.workspaces).toEqual({ value: null, failedAt: FAILED_AT });
    expect(after.status).toEqual({ value: null, failedAt: FAILED_AT });
  });

  it("R185: a part read and read again with success is no longer failed; a part not read stays as it is", () => {
    const failed = applySettingsRead(LOADED, { status: ERROR, repos: new Map() });
    expect(applySettingsRead(failed, { status: ok(STATUS), repos: new Map() }).status).toEqual({ value: STATUS, failedAt: null });
    expect(applySettingsRead(failed, { model: ok({ model: null }), repos: new Map() }).status).toEqual({ value: STATUS, failedAt: FAILED_AT });
  });

  it("R185: pressing a retry clears its failure at once (its button goes; the read is on its way)", () => {
    const failed = applySettingsRead(LOADED, { workspaces: ERROR, status: ERROR, repos: new Map([[1, ERROR]]) });
    expect(retryPart(failed, { part: "workspaces" }).workspaces).toEqual({ value: [SHOP, NOTES], failedAt: null });
    expect(retryPart(failed, { part: "status" }).status.failedAt).toBeNull();
    expect(retryPart(failed, { part: "repos", id: 1 }).repos.get(1)).toEqual({ value: [WEB, API, DOCS], failedAt: null });
    expect(retryPart(LOADED, { part: "model" })).toBe(LOADED);
  });

  it("R176: 401 on any part is the lost session", () => {
    expect(applySettingsRead(LOADED, { model: { kind: "no_session" }, repos: new Map() }).noSession).toBe(true);
    expect(applySettingsRead(LOADED, { repos: new Map([[1, { kind: "no_session" }]]) }).noSession).toBe(true);
  });

  it("R176, R185: a read answered without a 401 ends the lost session (the open command was run again); one that failed does not", () => {
    const lost = { ...LOADED, noSession: true };
    expect(applySettingsRead(lost, { workspaces: ok({ workspaces: [SHOP] }), repos: new Map() }).noSession).toBe(false);
    expect(applySettingsRead(lost, { workspaces: ERROR, repos: new Map() }).noSession).toBe(true);
    expect(applySettingsRead(lost, { status: ok(STATUS), model: { kind: "no_session" }, repos: new Map() }).noSession).toBe(true);
  });
});
