import { randomBytes, randomInt, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { allowlistedEnv } from "./env";
import { dataDirPaths, ensureDataDir } from "./dataDir";
import { ANALYZER_VERSION } from "./analysis/prompts";
import { JobSlot } from "./analysis/jobSlot";
import { AnalysisRunner } from "./analysis/runner";
import { Explainer } from "./explain/explainer";
import { LoginReader } from "./analyzer/authStatus";
import { ProbeRunner } from "./analyzer/probe";
import { buildApp, type App } from "./http/app";
import { createEventHub } from "./http/events";
import { OpenTokens, WebSessions } from "./http/openTokens";
import { loadWebAssets } from "./http/webAssets";
import { ingestInbox } from "./inbox";
import { fileId, holdInstance } from "./lifecycle/instanceLock";
import { clearLeftovers, recoverOnStart } from "./lifecycle/recovery";
import { health } from "./lifecycle/serverHealth";
import { logTrimmer } from "./lifecycle/serverLog";
import { readServerInfo, removeServerInfoIfOwned, writeServerInfo, type ServerInfo } from "./lifecycle/serverInfo";
import { currentSchemaVersion, migrate, openDatabase } from "./store/db";
import { deletePartialsOfOtherVersions } from "./store/partialStore";
import { countSessionStartEvents } from "./store/sessionStartEvents";
import { getModelSetting } from "./store/settingsStore";
import { errorCode } from "./cli/errors";
import { WorkspaceRegistry } from "./workspaces/registry";
import { sessionsLister } from "./sessions/listSessions";
import { SessionIndex } from "./sessions/sessionIndex";

export interface ServeOptions {
  home: string;
  version: string;
  env: NodeJS.ProcessEnv; // R43: passed in by the entry point
  webDir: string;
  pickPort?: () => number;
  inboxIntervalMs?: number;
  serverInfoIntervalMs?: number;
  log?: (line: string) => void;
  /** Gets the stop of the server just before a command can find it. */
  onReady?: (stop: RunningServer["stop"]) => void;
}

export interface RunningServer {
  info: ServerInfo;
  stop(reason: string): Promise<void>;
  done: Promise<void>;
}

/**
 * R395: a port that nobody knows beforehand. A browser keeps what a page stored (a service worker, cached files) for whoever
 * serves that port next, and the system gives free ports out in order.
 */
const randomPort = (): number => randomInt(49152, 65536);
const PORT_TRIES = 50;
const DEFAULT_INBOX_INTERVAL_MS = 5000;
const DEFAULT_SERVER_INFO_INTERVAL_MS = 2000;
const STOP_WAIT_MS = 3000;

/** R386: what goes wrong with the log must not end the server. */
function stdoutLog(file: string): (line: string) => void {
  let trim = (): void => {};
  try {
    trim = logTrimmer(process.stdout.fd, file);
  } catch { /* see above */ }
  return (line) => {
    process.stdout.write(`${new Date().toISOString()} ${line}\n`);
    try {
      trim();
    } catch { /* see above */ }
  };
}

/** W2: assembles and starts the server. Never calls process.exit. */
export async function startServer(opts: ServeOptions): Promise<RunningServer> {
  const d = dataDirPaths(opts.home);
  const log = opts.log ?? stdoutLog(d.serverLog);
  ensureDataDir(d);
  // R382: before anything is read or recovered: what looks left behind may be the work of a server that runs.
  const release = holdInstance(d.instanceLock);
  if (!release) throw new Error("another server already runs with this data folder");
  const heldFile = fileId(d.instanceLock);
  let db: DatabaseSync;
  try {
    db = openDatabase(d.db);
  } catch (err) {
    release();
    throw err;
  }
  let app: App | null = null;
  const timers: NodeJS.Timeout[] = [];
  const clearing = new AbortController();
  let cleared: Promise<void> = Promise.resolve();
  try {
    migrate(db);
    const reported = new Set<string>(); // R42: unprocessable inbox files are logged once per name
    const { leftovers } = await recoverOnStart(d, db, log, reported, opts.env);
    cleared = clearLeftovers(leftovers, d, log, opts.env, clearing.signal); // R387: runs beside the rest of the start
    deletePartialsOfOtherVersions(db, ANALYZER_VERSION); // R306
    const assets = loadWebAssets(opts.webDir);

    // R178-R182: the screens' event streams. publish is synchronous and never throws.
    const events = createEventHub();
    // R47: the workspaces file is a copy of the table; a failed rewrite is logged and the server goes on.
    const registry = new WorkspaceRegistry({ db, dataDir: d, env: opts.env, log, notify: events.publish });
    try {
      registry.writeWorkspacesFile();
    } catch (err) {
      log(`workspaces file rewrite failed ${errorCode(err)}`);
    }

    const key = randomBytes(32).toString("base64url");
    const instanceId = randomUUID();
    const startedAt = new Date().toISOString();
    const sessionIndex = new SessionIndex(db); // one shared index: the lister and the runner must not nest SQLite transactions
    const slot = new JobSlot(); // R466
    const settings = { model: () => getModelSetting(db) };
    const explainer = new Explainer({ db, dataDir: d, env: opts.env, slot, cleared, settings, notify: events.publish, log });
    // R200: a start without a model uses the stored setting. R181: run, phase, progress and end events.
    const analysisRunner = new AnalysisRunner({
      home: opts.home,
      sessionIndex,
      db,
      dataDir: d,
      registry,
      env: opts.env,
      cleared,
      log,
      slot,
      explainAfter: (runId) => explainer.startAfter(runId),
      settings,
      notify: events.publish,
    });
    const login = new LoginReader({ env: opts.env });
    const probe = new ProbeRunner({ runsDir: d.runs, env: allowlistedEnv(opts.env), notify: events.publish, login: () => login.read() });
    let port = 0;
    let stopping: Promise<void> | null = null;
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));

    // R11: idempotent; every step is isolated so one failure cannot skip the rest.
    const stop = (reason: string): Promise<void> => {
      stopping ??= (async () => {
        log(`stopping: ${reason}`);
        const step = async (name: string, fn: () => unknown): Promise<void> => {
          try {
            await fn();
          } catch (err) {
            log(`stop step ${name} failed: ${(err as Error).message}`);
          }
        };
        clearing.abort(); // R387
        // R182: probe -> workspaces (refuse and abort now) -> analysis -> workspaces (wait) -> events -> http -> db.
        await step("probe", () => probe.shutdown()); // cancel the running probe and refuse later ones
        await step("login", () => login.shutdown());
        // R225: the registry refuses new work and aborts its git at once, before the analysis step, so a start
        // waiting on the outside-copy refresh ends now; the wait for its scans and refreshes comes after.
        let workspacesDone: Promise<void> = Promise.resolve();
        try {
          workspacesDone = registry.shutdown();
          workspacesDone.catch(() => {}); // awaited in the workspaces step; handled meanwhile
        } catch (err) {
          log(`stop step workspaces failed: ${(err as Error).message}`);
        }
        await step("analysis", () => analysisRunner.shutdown()); // R103, R471: ends the job in the slot; its cleanup must finish before db.close()
        await step("explaining", () => explainer.shutdown());
        await step("workspaces", () => workspacesDone);
        await step("leftovers", () => cleared);
        // R182: ends every open stream and refuses new ones; an open stream would keep a request in flight for all of R11's 3 s.
        await step("events", () => events.close());
        await step("http", async () => {
          if (!app) return;
          // R11: wait up to 3s for requests in the handler pipeline, then drop every remaining socket
          // (half-sent and idle keep-alive connections never reach the pipeline, so they close at once).
          let closed = false;
          const closing = app.close().finally(() => (closed = true));
          closing.catch(() => {}); // the await below reports it; this keeps it handled while the loop runs
          const deadline = Date.now() + STOP_WAIT_MS;
          while (!closed && app.inFlight() > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
          app.server.closeAllConnections();
          await closing;
        });
        await step("timer", () => timers.forEach((t) => clearInterval(t)));
        await step("db", () => db.close());
        await step("server.json", () => removeServerInfoIfOwned(d.serverJson, instanceId));
        await step("server.lock", release);
        finish();
      })();
      return stopping;
    };

    app = buildApp({
      key,
      port: () => port,
      health: () => ({ app: "code-flow-viewer", version: opts.version, instanceId, pid: process.pid, port, startedAt, busy: probe.running || slot.busy }),
      status: () => ({
        app: "code-flow-viewer",
        version: opts.version,
        instanceId,
        startedAt,
        dataDir: d.root,
        schemaVersion: currentSchemaVersion(db),
        sessionStartEvents: countSessionStartEvents(db),
        probeRunning: probe.running,
        lastProbe: probe.last,
        activeRun: slot.activeRun(),
      }),
      tokens: new OpenTokens(),
      sessions: new WebSessions(),
      assets,
      probe,
      onStopRequested: () => void stop("stop request"),
      stopping: () => stopping !== null,
      log,
      workspaces: { registry, log, slot, sessions: sessionsLister({ home: opts.home, db, registry, index: sessionIndex }) },
      analyses: { db, runner: analysisRunner, registry, log, settings, login: () => login.read() },
      settings: { db, log, notify: events.publish },
      flows: { db, log, env: opts.env },
      explanations: { db, explainer, login: () => login.read(), log },
      events,
    });

    // R8: a port in use is passed over for another one.
    for (let tries = 1; port === 0; tries++) {
      try {
        await app.listen({ host: "127.0.0.1", port: (opts.pickPort ?? randomPort)() });
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE" || tries === PORT_TRIES) throw err;
      }
    }
    port = (app.server.address() as AddressInfo).port;

    const info: ServerInfo = { app: "code-flow-viewer", version: opts.version, instanceId, pid: process.pid, port, key, startedAt };
    opts.onReady?.(stop);
    writeServerInfo(d.serverJson, info);

    const every = (ms: number, fn: () => void): void => void timers.push(setInterval(fn, ms).unref());
    // R35: periodic inbox read; a failure must never crash the server.
    every(opts.inboxIntervalMs ?? DEFAULT_INBOX_INTERVAL_MS, () => {
      try {
        ingestInbox(d, db, { log, reported });
      } catch (err) {
        log(`inbox read failed: ${(err as Error).message}`);
      }
    });
    // R396: no command finds a server that server.json does not name, and none can start another beside it (R382).
    let infoFailed = false;
    const keepInfo = async (): Promise<void> => {
      let lockFile: string | null;
      try {
        lockFile = fileId(d.instanceLock);
      } catch {
        return; // not known now
      }
      // R382: the folder was put away, or the file. Another server can hold the data folder now, and this one's database is gone from it.
      if (lockFile !== heldFile) return stop("server.lock is another file now");
      const named = readServerInfo(d.serverJson);
      // Whether it runs is asked of the server itself: the number of one that ended is given to other programs.
      if (named !== null && (named.instanceId === instanceId || (await health(named)) !== null) || stopping !== null) return;
      try {
        writeServerInfo(d.serverJson, info);
        infoFailed = false;
      } catch (err) {
        if (!infoFailed) log(`server.json rewrite failed ${errorCode(err)}`);
        infoFailed = true;
      }
    };
    every(opts.serverInfoIntervalMs ?? DEFAULT_SERVER_INFO_INTERVAL_MS, () => void keepInfo());

    log(`listening on 127.0.0.1:${port} version ${opts.version}`);
    return { info, stop, done };
  } catch (err) {
    try { await app?.close(); } catch { /* best effort */ }
    clearing.abort();
    await cleared;
    try { db.close(); } catch { /* best effort */ }
    release();
    throw err;
  }
}
