import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ServerEvent, SettingsResponse } from "../../shared/api";
import { MODEL_PATTERN } from "../../shared/labels";
import { getModelSetting, setModelSetting } from "../store/settingsStore";
import { bodyErrors, guardedBy } from "./routeHelpers";

export interface SettingsRouteDeps {
  db: DatabaseSync;
  log: (line: string) => void;
  /** R178: synchronous, never throws. */
  notify: (e: ServerEvent) => void;
}

const SettingsBody = z.object({ model: z.string().regex(MODEL_PATTERN).nullable() }).strict();

/** R213. */
export function registerSettingsRoutes(app: FastifyInstance, deps: SettingsRouteDeps): void {
  const { db, log, notify } = deps;

  const guarded = guardedBy(log);
  const settings = (): SettingsResponse => ({ model: getModelSetting(db) });

  app.get("/api/settings", guarded(() => settings()));

  app.post("/api/settings", bodyErrors, guarded((request, reply) => {
    const body = SettingsBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    setModelSetting(db, body.data.model);
    notify({ kind: "settings", data: {} });
    return settings();
  }));
}
