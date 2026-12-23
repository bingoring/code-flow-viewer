import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { errorCode } from "../cli/errors";

// R322: what the API route files share.

type Handler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown> | unknown;

/** An id as SQLite hands it out: a positive integer of at most 16 digits. */
export const ROW_ID = /^[1-9][0-9]{0,15}$/;
/** Session and run ids; stored lowercase. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BODY_PARSE_ERRORS = new Set(["FST_ERR_CTP_INVALID_JSON_BODY", "FST_ERR_CTP_EMPTY_JSON_BODY"]);

/**
 * R77: a JSON body that cannot be parsed, or is empty, is a wrong body too. Only these two parser errors are answered
 * here; every other error goes on to the app's error handler, so the 2-1 routes that share it keep their responses.
 */
export const bodyErrors = {
  errorHandler: (error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
    if (BODY_PARSE_ERRORS.has(error.code)) return reply.code(400).send({ error: "invalid_body" });
    throw error;
  },
};

/**
 * R78, R104: an unexpected error is a fixed 500; the log has only the path and the error code. `known` answers the
 * errors a route file expects from everything it calls (null: not one of them).
 */
export function guardedBy(
  log: (line: string) => void,
  known: (err: unknown) => { status: number; error: string } | null = () => null,
): (fn: Handler) => (request: FastifyRequest, reply: FastifyReply) => Promise<unknown> {
  return (fn) => async (request, reply) => {
    try {
      return await fn(request, reply);
    } catch (err) {
      const answer = known(err);
      if (answer !== null) return reply.code(answer.status).send({ error: answer.error });
      log(`api error ${request.url.split("?")[0]} ${errorCode(err)}`);
      return reply.code(500).send({ error: "internal_error" });
    }
  };
}

const paramOf = (request: FastifyRequest, name: string): string => (request.params as Record<string, string>)[name]!;

/** The workspace id in :id; sends the 400 itself when it is malformed. */
export function workspaceIdOf(request: FastifyRequest, reply: FastifyReply): number | null {
  const raw = paramOf(request, "id");
  if (ROW_ID.test(raw)) return Number(raw);
  void reply.code(400).send({ error: "invalid_id" });
  return null;
}

/** The UUID in a param, lowercased; sends the 400 itself when it is malformed. */
export function uuidOf(request: FastifyRequest, reply: FastifyReply, name = "id"): string | null {
  const raw = paramOf(request, name);
  if (UUID_RE.test(raw)) return raw.toLowerCase();
  void reply.code(400).send({ error: "invalid_id" });
  return null;
}
