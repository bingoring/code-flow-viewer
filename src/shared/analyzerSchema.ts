import { z } from "zod";

// Analyzer output schemas (domain-entities §2.3, R95).
// The schemas below carry no length/count limits: the CLI JSON Schemas are generated from them,
// and the server truncates over-long values after parsing instead of rejecting them.

export const NODE_KINDS = [
  "endpoint",
  "socket_event",
  "cron",
  "queue_action",
  "screen",
  "send",
  "function",
  "filter",
  "db_query",
  "external_call",
] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

const LinkKindSchema = z.enum(["call", "register", "contain", "boundary"]);
export type LinkKind = z.infer<typeof LinkKindSchema>;
const LinkKeySchema = z.object({
  type: z.enum(["action", "http", "socket"]),
  value: z.string(),
});
export type LinkKey = z.infer<typeof LinkKeySchema>;
const EntryBasisSchema = z.enum(["error_request", "message", "stack", "session_activity", "none"]);
export type EntryBasis = z.infer<typeof EntryBasisSchema>;
/** What starts a flow from outside the readable code (2-9 R273). */
export const TRIGGER_KINDS = ["schedule", "event", "external_call", "unknown"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];
const ActivityKindSchema = z.enum(["read", "run", "edit", "search", "external"]);
export type ActivityKind = z.infer<typeof ActivityKindSchema>;

export interface TruncatedField {
  path: string; // e.g. "flows[0].steps[2].node.name"
  originalLength: number; // code points (strings) or elements (arrays)
}

export const NAME_MAX = 40;
export const MESSAGE_MAX = 80;
export const STACK_FILES_MAX = 10;
/** Notes on the lines of one node (2-9 R268). */
export const NOTES_MAX = 2;

const posInt = z.number().int().min(1);
const nonNegInt = z.number().int().min(0);

const NoteSchema = z.object({ line: posInt, text: z.string().describe("At most 40 characters.") });

const NodeSchema = z
  .object({
    repo: z.string(),
    kind: z.enum(NODE_KINDS),
    locator: z.string(),
    name: z.string().describe("At most 40 characters."),
    path: z.string(),
    lineStart: posInt,
    lineEnd: posInt,
    inputs: z.array(z.string().describe("At most 40 characters.")),
    outputs: z.array(z.string().describe("At most 40 characters.")),
    role: z.string().describe("What the step does for the flow. At most 40 characters.").optional(),
    notes: z
      .array(NoteSchema)
      .describe("At most 2 lines of the node that need an explanation.")
      .optional(),
  })
  .refine((n) => n.lineEnd >= n.lineStart, { message: "lineEnd must be >= lineStart" });

const GroupSchema = z.object({
  name: z.string().describe("At most 40 characters."),
  ownerRef: z.string(),
});

const ChildSchema = z.object({ groupRef: z.string(), order: nonNegInt });

const StepSchema = z
  .object({
    ref: z.string().min(1),
    node: NodeSchema.optional(),
    group: GroupSchema.optional(),
    child: ChildSchema.optional(),
    isError: z.boolean().optional(),
  })
  .superRefine((s, ctx) => {
    if ((s.node === undefined) === (s.group === undefined)) {
      ctx.addIssue({ code: "custom", message: "exactly one of node and group is required" });
    }
    if (s.group !== undefined && s.child !== undefined) {
      ctx.addIssue({ code: "custom", message: "group step cannot have child" });
    }
    if (s.child !== undefined && s.node === undefined) {
      ctx.addIssue({ code: "custom", message: "child requires node" });
    }
  });

const EvidenceSchema = z.object({ repo: z.string(), path: z.string(), line: posInt });

const LinkSchema = z.object({
  from: z.string(),
  to: z.string(),
  kind: LinkKindSchema,
  evidence: z.array(EvidenceSchema),
  linkKey: LinkKeySchema.optional(),
  why: z.string().describe("What the step it leads to is called for. At most 40 characters.").optional(),
});

const EntrySchema = z.object({
  step: z.string(),
  basis: EntryBasisSchema,
  basisActivitySeq: posInt.optional(),
  trigger: z
    .object({
      kind: z.enum(TRIGGER_KINDS),
      name: z.string().describe("At most 40 characters."),
      line: EvidenceSchema.optional(),
    })
    .describe("What starts the flow from outside the readable code.")
    .optional(),
});

const SymptomSchema = z.object({
  source: z.string().describe("At most 40 characters."),
  errorType: z.string().describe("At most 40 characters."),
  message: z.string().describe("At most 80 characters."),
  count: posInt.optional(),
  requestPath: z.string().optional(),
  messageAction: z.string().optional(),
  stackFiles: z
    .array(z.object({ repo: z.string(), path: z.string() }))
    .describe("At most 10 files.")
    .optional(),
  activitySeq: posInt.optional(),
});

const CauseSchema = z.object({
  step: z.string(),
  line: z.union([
    z.object({ repo: z.string(), path: z.string(), line: posInt }),
    z.object({ repo: z.string(), path: z.string(), beforeLine: posInt }),
  ]),
  name: z.string().describe("At most 40 characters."),
  activitySeqs: z.array(z.number().int()),
});

const DebugSchema = z.object({
  symptom: SymptomSchema,
  errorStep: z.string(),
  causes: z.array(CauseSchema),
});

const FlowSchema = z
  .object({
    title: z.string().describe("At most 40 characters."),
    sessionTaskIndex: nonNegInt,
    steps: z.array(StepSchema),
    links: z.array(LinkSchema),
    entries: z.array(EntrySchema),
    debug: DebugSchema.optional(),
  })
  .superRefine((f, ctx) => {
    if (f.steps.length > 0 && f.entries.length === 0) {
      ctx.addIssue({ code: "custom", message: "entries must not be empty when steps exist" });
    }
  });

export const FlowCallOutputSchema = z
  .object({ flows: z.array(FlowSchema) })
  .superRefine((o, ctx) => {
    const seen = new Set<string>();
    for (const flow of o.flows) {
      for (const step of flow.steps) {
        if (seen.has(step.ref)) {
          ctx.addIssue({ code: "custom", message: `duplicate step ref: ${step.ref}` });
        }
        seen.add(step.ref);
      }
    }
  });
export type FlowCallOutput = z.infer<typeof FlowCallOutputSchema>;

const ActivityAnalysisSchema = z.object({
  seq: posInt,
  kind: ActivityKindSchema,
  targets: z.array(
    z.object({ repo: z.string(), path: z.string(), lineStart: posInt.optional(), lineEnd: posInt.optional() }),
  ),
  summary: z.string().describe("At most 40 characters."),
  mapping: z.array(z.object({ flow: nonNegInt, step: z.string().nullable() })),
});

export const ActivityBatchOutputSchema = z.object({ activities: z.array(ActivityAnalysisSchema) });
export type ActivityBatchOutput = z.infer<typeof ActivityBatchOutputSchema>;

// CLI --json-schema variants: z.toJSONSchema omits server-only limits because none are declared.
// The CLI's validator has no draft 2020-12 meta-schema registered, so the `$schema` key is dropped (measured on 2.1.330).
export function cliJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>;
  return rest;
}
export const FLOW_CALL_JSON_SCHEMA: Record<string, unknown> = cliJsonSchema(FlowCallOutputSchema);
export const ACTIVITY_BATCH_JSON_SCHEMA: Record<string, unknown> = cliJsonSchema(ActivityBatchOutputSchema);

// --- Truncation (R95) ---

// Returns the string cut to max code points, recording the original length when it was cut.
function cutString(value: string, max: number, path: string, out: TruncatedField[]): string {
  const cps = Array.from(value);
  if (cps.length <= max) return value;
  out.push({ path, originalLength: cps.length });
  return cps.slice(0, max).join("");
}

/** Nothing to see: whitespace, and marks such as a zero width space. */
export const isBlank = (text: string): boolean => text.replace(/\p{Cf}/gu, "").trim() === "";

/**
 * R268: a text in the analyzer's own words, on one line. A blank one is no text. One that is too long ends in "…", because
 * a sentence that stops anywhere would read as if it were whole; a name (cutString) does not.
 */
function cutText(value: string | undefined, path: string, out: TruncatedField[]): string | undefined {
  if (value === undefined || isBlank(value)) return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  const cps = Array.from(text);
  if (cps.length <= NAME_MAX) return text;
  out.push({ path, originalLength: cps.length });
  return `${cps.slice(0, NAME_MAX - 1).join("").trimEnd()}…`;
}

type ParsedNode = z.infer<typeof NodeSchema>;

function cutNotes(notes: ParsedNode["notes"], path: string, out: TruncatedField[]): ParsedNode["notes"] {
  const written = (notes ?? []).map((n, i) => ({ ...n, path: `${path}[${i}].text` })).filter((n) => !isBlank(n.text));
  if (written.length === 0) return undefined;
  if (written.length > NOTES_MAX) out.push({ path, originalLength: written.length });
  return written.slice(0, NOTES_MAX).map(({ line, text, path: at }) => ({ line, text: cutText(text, at, out)! }));
}

function cutStrings(values: string[], path: string, out: TruncatedField[]): string[] {
  return values.map((v, i) => cutString(v, NAME_MAX, `${path}[${i}]`, out));
}

function truncateFlows(flows: FlowCallOutput["flows"], out: TruncatedField[]): FlowCallOutput["flows"] {
  return flows.map((flow, fi) => {
    const fp = `flows[${fi}]`;
    const next = { ...flow, title: cutString(flow.title, NAME_MAX, `${fp}.title`, out) };
    next.steps = flow.steps.map((step, si) => {
      const sp = `${fp}.steps[${si}]`;
      const s = { ...step };
      if (step.node) {
        s.node = {
          ...step.node,
          name: cutString(step.node.name, NAME_MAX, `${sp}.node.name`, out),
          inputs: cutStrings(step.node.inputs, `${sp}.node.inputs`, out),
          outputs: cutStrings(step.node.outputs, `${sp}.node.outputs`, out),
          role: cutText(step.node.role, `${sp}.node.role`, out),
          notes: cutNotes(step.node.notes, `${sp}.node.notes`, out),
        };
      }
      if (step.group) {
        s.group = { ...step.group, name: cutString(step.group.name, NAME_MAX, `${sp}.group.name`, out) };
      }
      return s;
    });
    next.links = flow.links.map((l, li) => ({ ...l, why: cutText(l.why, `${fp}.links[${li}].why`, out) }));
    // A trigger that is left without a name goes in sanitizeFlows, which counts it (R273).
    next.entries = flow.entries.map((e, ei) => (e.trigger ? { ...e, trigger: { ...e.trigger, name: cutText(e.trigger.name, `${fp}.entries[${ei}].trigger.name`, out) ?? "" } } : e));
    if (flow.debug) {
      const dp = `${fp}.debug`;
      const sym = flow.debug.symptom;
      const symptom = {
        ...sym,
        source: cutString(sym.source, NAME_MAX, `${dp}.symptom.source`, out),
        errorType: cutString(sym.errorType, NAME_MAX, `${dp}.symptom.errorType`, out),
        message: cutString(sym.message, MESSAGE_MAX, `${dp}.symptom.message`, out),
      };
      if (sym.stackFiles && sym.stackFiles.length > STACK_FILES_MAX) {
        out.push({ path: `${dp}.symptom.stackFiles`, originalLength: sym.stackFiles.length });
        symptom.stackFiles = sym.stackFiles.slice(0, STACK_FILES_MAX);
      }
      next.debug = {
        ...flow.debug,
        symptom,
        causes: flow.debug.causes.map((c, ci) => ({
          ...c,
          name: cutString(c.name, NAME_MAX, `${dp}.causes[${ci}].name`, out),
        })),
      };
    }
    return next;
  });
}

export type ParseResult<T, More = unknown> =
  | ({ ok: true; data: T; truncatedFields: TruncatedField[] } & More)
  | { ok: false; error: string };

export function describeIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((i) => `${i.path.map(String).join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}

/** The part of an issue's path that ends at a field in the analyzer's own words, or at the line of a trigger. */
function ownWordsAt(path: readonly PropertyKey[]): PropertyKey[] | null {
  const [, , list, , field, inner] = path;
  if (list === "steps" && field === "node" && (inner === "role" || inner === "notes")) return path.slice(0, 6);
  if (list === "links" && field === "why") return path.slice(0, 5);
  if (list === "entries" && field === "trigger") return path.slice(0, inner === "line" ? 6 : 5);
  return null;
}

/**
 * R267: the answer without the fields in the analyzer's own words that have a wrong shape, and how many those were. No
 * verdict rests on them, so they must not cost the whole analysis. null says that there is no text, so it does not count.
 */
function leaveOutBadWords(raw: unknown, error: z.ZodError): { rest: unknown; leftOut: number } {
  const rest = structuredClone(raw);
  const places = new Map(error.issues.flatMap(({ path }) => {
    const at = ownWordsAt(path);
    return at ? [[at.join("."), at] as const] : [];
  }));
  let leftOut = 0;
  // A trigger comes before its line, which is gone with it.
  for (const at of [...places.values()].sort((a, b) => a.length - b.length)) {
    const field = at.at(-1)!;
    const owner = at.slice(0, -1).reduce<unknown>((value, key) => (value as Record<PropertyKey, unknown> | undefined)?.[key], rest) as Record<PropertyKey, unknown> | undefined;
    if (owner === undefined) continue;
    const value = owner[field];
    const notes = field === "notes" && Array.isArray(value) ? value.filter((n) => NoteSchema.safeParse(n).success) : undefined;
    if (value !== null) leftOut += notes ? (value as unknown[]).length - notes.length : 1;
    owner[field] = notes;
  }
  return { rest, leftOut };
}

/** `leftOut`: how many texts had a wrong shape (R267). */
export function parseFlowCallOutput(raw: unknown): ParseResult<FlowCallOutput, { leftOut: number }> {
  let parsed = FlowCallOutputSchema.safeParse(raw);
  let leftOut = 0;
  if (!parsed.success) {
    const without = leaveOutBadWords(raw, parsed.error);
    leftOut = without.leftOut;
    parsed = FlowCallOutputSchema.safeParse(without.rest);
  }
  if (!parsed.success) return { ok: false, error: describeIssues(parsed.error) };
  const truncatedFields: TruncatedField[] = [];
  return { ok: true, data: { flows: truncateFlows(parsed.data.flows, truncatedFields) }, truncatedFields, leftOut };
}

export function parseActivityBatchOutput(raw: unknown): ParseResult<ActivityBatchOutput> {
  const parsed = ActivityBatchOutputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: describeIssues(parsed.error) };
  const truncatedFields: TruncatedField[] = [];
  const activities = parsed.data.activities.map((a, i) => ({
    ...a,
    summary: cutString(a.summary, NAME_MAX, `activities[${i}].summary`, truncatedFields),
  }));
  return { ok: true, data: { activities }, truncatedFields };
}
