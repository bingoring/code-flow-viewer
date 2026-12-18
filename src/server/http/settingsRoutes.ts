import type { DatabaseSync } from "node:sqlite";
import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { ServerEvent, SettingsResponse } from "../../shared/api";
import { errorCode } from "../cli/errors";
import { getModelSetting, setModelSetting } from "../store/settingsStore";

export interface SettingsRouteDeps {
  db: DatabaseSync;
  log: (line: string) => void;
  /** R178: synchronous, never throws. */
  notify: (e: ServerEvent) => void;
}

// R104: the same plain flag-safe model name as the start request; opus[1m] does not match.
const MODEL = /^[A-Za-z0-9._:/][A-Za-z0-9._:/-]{0,127}$/;
const SettingsBody = z.object({ model: z.string().regex(MODEL).nullable() }).strict();

// Same two parser errors as the workspace routes; others go to the app's error handler.
const BODY_PARSE_ERRORS = new Set(["FST_ERR_CTP_INVALID_JSON_BODY", "FST_ERR_CTP_EMPTY_JSON_BODY"]);
const bodyErrors = {
  errorHandler: (error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
    if (BODY_PARSE_ERRORS.has(error.code)) return reply.code(400).send({ error: "invalid_body" });
    throw error;
  },
};

/** R213. */
export function registerSettingsRoutes(app: FastifyInstance, deps: SettingsRouteDeps): void {
  const { db, log, notify } = deps;

  app.get("/api/settings", async (request, reply) => {
    try {
      const res: SettingsResponse = { model: getModelSetting(db) };
      return res;
    } catch (err) {
      log(`api error ${request.url.split("?")[0]} ${errorCode(err)}`);
      return reply.code(500).send({ error: "internal_error" });
    }
  });

  app.post("/api/settings", bodyErrors, async (request, reply) => {
    const body = SettingsBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid_body" });
    try {
      setModelSetting(db, body.data.model);
      notify({ kind: "settings", data: {} });
      const res: SettingsResponse = { model: getModelSetting(db) };
      return res;
    } catch (err) {
      log(`api error ${request.url.split("?")[0]} ${errorCode(err)}`);
      return reply.code(500).send({ error: "internal_error" });
    }
  });
}
