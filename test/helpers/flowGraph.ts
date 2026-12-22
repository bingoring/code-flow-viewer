// Hand-built flow graphs for the screen's pure functions (2-5). One factory per part, so that a new field of the API
// types is added in one place.
import type { LinkKind, NodeKind } from "../../src/shared/analyzerSchema";
import type { CauseLine, FlowGraph, FlowGraphEntry, FlowGraphLink, FlowGraphStep, LineText, Trigger } from "../../src/shared/api";
import type { ReasonCode, Verdict } from "../../src/shared/verdicts";

type Cause = NonNullable<FlowGraph["debug"]>["causes"][number];
type Activity = FlowGraph["activities"][number];

/** Confirmed without a reason, unconfirmed with one. */
const verdict = (reason?: ReasonCode | null): Verdict => (reason ? { confirmed: false, reason } : { confirmed: true });

export interface StepOptions {
  kind?: NodeKind;
  name?: string;
  path?: string;
  lines?: [start: number, end: number];
  /** Why the step's place is unconfirmed. Left out: confirmed. */
  reason?: ReasonCode | null;
  error?: boolean;
  seen?: boolean;
  inputs?: string[];
  outputs?: string[];
  role?: string;
  notes?: LineText[];
}

/** A node step. Without options it is a confirmed function `f<id>` at `src/f<id>.ts:1-5`. */
export function step(id: number, repoKey = "r", o: StepOptions = {}): FlowGraphStep {
  const name = o.name ?? `f${id}`;
  const path = o.path ?? `src/f${id}.ts`;
  const [lineStart, lineEnd] = o.lines ?? [1, 5];
  return {
    id,
    ref: `s${id}`,
    node: {
      key: `k${id}`, repoKey, kind: o.kind ?? "function", locator: `${path}#${name}`, name, path, lineStart, lineEnd,
      registrationEnd: null, inputs: o.inputs ?? [], outputs: o.outputs ?? [], role: o.role ?? null, notes: o.notes ?? [], verdict: verdict(o.reason),
    },
    group: null,
    child: null,
    isError: o.error ?? false,
    sessionSeen: o.seen ?? false,
  };
}

/** A group step owned by `ownerStepId`. */
export function group(id: number, ownerStepId: number, name = `g${id}`): FlowGraphStep {
  return { id, ref: `s${id}`, node: null, group: { name, ownerStepId }, child: null, isError: false, sessionSeen: false };
}

/** A node step inside a group. */
export function child(id: number, groupStepId: number, order: number, repoKey = "r", o: StepOptions = {}): FlowGraphStep {
  return { ...step(id, repoKey, o), child: { groupStepId, order } };
}

/** A link: confirmed without a reason. `claimed` is the place the analyzer gave as evidence, `why` its words on the call. */
export function link(fromStepId: number, toStepId: number, reason?: ReasonCode | null, kind: LinkKind = "call", claimed: FlowGraphLink["claimed"] = null, why: string | null = null): FlowGraphLink {
  return { fromStepId, toStepId, kind, evidence: null, claimed, linkKey: null, why, verdict: verdict(reason) };
}

export function entry(stepId: number, role: FlowGraphEntry["role"], trigger: Trigger | null = null): FlowGraphEntry {
  return { stepId, role, basis: "none", basisActivitySeq: null, basisVerdict: null, trigger };
}

/** A session activity mapped to the flow: to a step (a match unless told otherwise) or to no step. */
export function activity(seq: number, stepId: number | null = null, match: "match" | "guess" = "match", o: Partial<Pick<Activity, "kind" | "summary">> = {}): Activity {
  return { seq, kind: o.kind ?? "read", summary: o.summary ?? `activity ${seq}`, stepId, verdict: stepId === null ? null : match };
}

/** A cause on a step: confirmed without a reason. */
export function cause(stepId: number, line: CauseLine, reason?: ReasonCode | null): Cause {
  return { stepId, line, name: `cause ${stepId}`, activitySeqs: [], verdict: verdict(reason) };
}

export interface FlowParts {
  steps?: FlowGraphStep[];
  links?: FlowGraphLink[];
  entries?: FlowGraphEntry[];
  activities?: Activity[];
  causes?: Cause[];
}

/** The flow of the given parts. It has a debug path when one of its steps is the error step. */
export function flowGraph(parts: FlowParts): FlowGraph {
  const steps = parts.steps ?? [];
  const causes = parts.causes ?? [];
  const errorStep = steps.find((s) => s.isError);
  if (!errorStep && causes.length > 0) throw new Error("causes need an error step");
  return {
    id: 1,
    runId: "run",
    sessionId: "session",
    title: "flow",
    sessionTaskIndex: null,
    status: "latest",
    codeBasis: "session_copy",
    steps,
    links: parts.links ?? [],
    entries: parts.entries ?? [],
    debug: errorStep
      ? { symptom: { source: "errtrack", errorType: "ParseError", message: "gateway status was not recognized", count: 12 }, errorStepId: errorStep.id, causes }
      : null,
    activities: parts.activities ?? [],
  };
}

/**
 * The flow of examples/shop (domain-model §12): the payment path 1..13 with the filter group 4 (5, 6, 7) of endpoint
 * 3, and the subscription path 14..16 that joins at the worker action 10. Only requireAdmin (7) is unconfirmed.
 * `extra` parts come after the shop's own.
 */
export function shopGraph(extra: FlowParts = {}): FlowGraph {
  return flowGraph({
    steps: [
      step(1, "web", { kind: "screen", name: "/checkout", path: "src/pages/checkout.tsx" }),
      step(2, "web", { kind: "send", name: "POST /orders/:id/pay", path: "src/pages/checkout.tsx" }),
      step(3, "api", { kind: "endpoint", name: "POST /orders/:id/pay", path: "src/routes/orders.ts" }),
      group(4, 3, "필터"),
      child(5, 4, 0, "api", { kind: "filter", name: "requireUser", path: "src/middleware/auth.ts" }),
      child(6, 4, 1, "api", { kind: "filter", name: "rateLimit", path: "src/middleware/rateLimit.ts" }),
      child(7, 4, 2, "api", { kind: "filter", name: "requireAdmin", path: "src/middleware/auth.ts" }),
      step(8, "api", { name: "OrderService.pay", path: "src/orders/service.ts" }),
      step(9, "api", { kind: "send", name: "paymentRequested", path: "src/orders/service.ts" }),
      step(10, "worker", { kind: "queue_action", name: "paymentRequested", path: "src/actions/index.ts" }),
      step(11, "worker", { name: "handlePaymentRequested", path: "src/actions/payment.ts" }),
      step(12, "worker", { kind: "external_call", name: "PaymentGateway.charge", path: "src/gateway.ts" }),
      step(13, "worker", { name: "parseGatewayResponse", path: "src/gateway-response.ts", error: true, seen: true }),
      step(14, "api", { kind: "endpoint", name: "POST /subscriptions/renew", path: "src/routes/subscriptions.ts" }),
      step(15, "api", { name: "SubscriptionService.renew", path: "src/subscriptions/service.ts" }),
      step(16, "api", { kind: "send", name: "paymentRequested", path: "src/subscriptions/service.ts" }),
      ...(extra.steps ?? []),
    ],
    links: [
      link(1, 2),
      link(2, 3, null, "boundary"),
      link(3, 5, null, "register"),
      link(3, 6, null, "register"),
      link(3, 7, "string_missing", "register"),
      link(3, 8),
      link(8, 9, null, "contain"),
      link(9, 10, null, "boundary"),
      link(10, 11, null, "register"),
      link(11, 12),
      link(12, 13),
      link(14, 15),
      link(15, 16, null, "contain"),
      link(16, 10, null, "boundary"),
      ...(extra.links ?? []),
    ],
    entries: [entry(1, "main"), entry(14, "other"), ...(extra.entries ?? [])],
    activities: [
      activity(1, null, "match", { kind: "external" }),
      activity(2, 13),
      activity(3, 13, "match", { kind: "edit" }),
      ...(extra.activities ?? []),
    ],
    causes: [cause(13, { kind: "edit", fileEditIndex: 0, beforeLine: 3 }), ...(extra.causes ?? [])],
  });
}
