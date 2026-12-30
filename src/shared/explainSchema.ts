import { z } from "zod";
import { cliJsonSchema, describeIssues, isBlank } from "./analyzerSchema";

// What the explaining call answers (2-14 domain-entities §1): how a step works, notes on its lines, other code to read with
// it, and what was looked for and not found.

/** R456. Characters are code points. None of these is in the schema: an answer is not thrown away over one long text. */
export const EXPLAIN_LIMITS = { how: 240, notes: 12, noteText: 120, sources: 6, sourceText: 120, missing: 4, missingText: 60 } as const;

/** R456: a name is as long as the code has it, so the analyzer is told no limit; what looks for its words takes longer the longer it is. */
export const SOURCE_NAME_MAX = 200;

const posInt = z.number().int().min(1);
const atMost = (max: number): string => `At most ${max} characters.`;

const NoteSchema = z.object({ line: posInt, text: z.string().describe(atMost(EXPLAIN_LIMITS.noteText)) });
const SourceSchema = z.object({
  name: z.string().describe("The name as it is written on that line."),
  repo: z.string(),
  path: z.string(),
  line: posInt,
  text: z.string().describe(atMost(EXPLAIN_LIMITS.sourceText)),
});
const MissingSchema = z.string().describe(atMost(EXPLAIN_LIMITS.missingText));

const ExplainOutputSchema = z.object({
  steps: z.array(
    z.object({
      id: posInt,
      how: z.string().describe(atMost(EXPLAIN_LIMITS.how)).optional(),
      notes: z.array(NoteSchema).describe(`At most ${EXPLAIN_LIMITS.notes}.`).optional(),
      sources: z.array(SourceSchema).describe(`At most ${EXPLAIN_LIMITS.sources}.`).optional(),
      missing: z.array(MissingSchema).describe(`At most ${EXPLAIN_LIMITS.missing}.`).optional(),
    }),
  ),
});
export const EXPLAIN_JSON_SCHEMA: Record<string, unknown> = cliJsonSchema(ExplainOutputSchema);

export type SourceAnswer = z.infer<typeof SourceSchema>;

/** The answer on one step, each text on one line. */
export interface StepAnswer {
  id: number;
  how: string | null;
  notes: z.infer<typeof NoteSchema>[];
  sources: SourceAnswer[];
  missing: string[];
  /** Items that had a wrong shape. */
  leftOut: number;
}

/** R463: line breaks, control characters and marks that turn the direction of a text become one space. */
const cleanText = (text: string): string => text.replace(/[\s\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, " ").trim();

export const lengthOf = (text: string): number => Array.from(text).length;

/** R467: "x" or "placeholder": what an analyzer sends to try the shape of an answer. A script without spaces is no such word. */
const isOneAsciiWord = (text: string): boolean => /^[!-~]+$/.test(text);

/**
 * The answer without the items that have a wrong shape: one of them does not cost the call. A blank text says nothing and
 * does not count. Only an answer that is no list of steps is an error.
 */
export function parseExplainOutput(raw: unknown): { ok: true; steps: StepAnswer[] } | { ok: false; error: string } {
  const outer = z.object({ steps: z.array(z.unknown()) }).safeParse(raw);
  if (!outer.success) return { ok: false, error: describeIssues(outer.error) };
  const steps = outer.data.steps.flatMap((value): StepAnswer[] => {
    const own = z.looseObject({ id: posInt }).safeParse(value);
    if (!own.success) return [];
    let leftOut = 0;
    /** The items of a field that have the shape and say something. */
    const items = <T>(schema: z.ZodType<T>, field: string, clean: (item: T) => T, says: (item: T) => boolean): T[] => {
      const list = own.data[field];
      if (list === undefined || list === null) return [];
      if (!Array.isArray(list)) {
        leftOut++;
        return [];
      }
      return list.flatMap((item) => {
        const parsed = schema.safeParse(item);
        if (!parsed.success) leftOut++;
        const cleaned = parsed.success ? clean(parsed.data) : null;
        return cleaned !== null && says(cleaned) ? [cleaned] : [];
      });
    };
    const { how: written } = own.data;
    if (written !== undefined && written !== null && typeof written !== "string") leftOut++;
    const text = typeof written === "string" ? cleanText(written) : "";
    const how = isBlank(text) ? null : text;
    const notes = items(NoteSchema, "notes", (n) => ({ ...n, text: cleanText(n.text) }), (n) => !isBlank(n.text));
    const sources = items(SourceSchema, "sources", (s) => ({ ...s, name: cleanText(s.name), text: cleanText(s.text) }), (s) => !isBlank(s.name) && !isBlank(s.text));
    const missing = items(MissingSchema, "missing", cleanText, (m) => !isBlank(m));
    if (how !== null && isOneAsciiWord(how) && notes.length + sources.length + missing.length === 0) return [];
    return [{ id: own.data.id, how, notes, sources, missing, leftOut }];
  });
  return { ok: true, steps };
}
