import { describe, it, expect } from "vitest";
import {
  FLOW_CALL_JSON_SCHEMA,
  ACTIVITY_BATCH_JSON_SCHEMA,
  parseFlowCallOutput,
  parseActivityBatchOutput,
} from "../../src/shared/analyzerSchema";

const node = (over: Record<string, unknown> = {}) => ({
  repo: "shop",
  kind: "function",
  locator: "a.ts:f",
  name: "f",
  path: "a.ts",
  lineStart: 1,
  lineEnd: 2,
  inputs: [],
  outputs: [],
  ...over,
});

const flow = (over: Record<string, unknown> = {}) => ({
  title: "t",
  sessionTaskIndex: 0,
  steps: [{ ref: "s1", node: node() }],
  links: [],
  entries: [{ step: "s1", basis: "none" }],
  ...over,
});

describe("analyzerSchema", () => {
  it("R95: JSON schemas generated for CLI omit maxLength and maxItems constraints", () => {
    for (const schema of [FLOW_CALL_JSON_SCHEMA, ACTIVITY_BATCH_JSON_SCHEMA]) {
      const text = JSON.stringify(schema);
      expect(text).not.toContain("maxLength");
      expect(text).not.toContain("maxItems");
      expect(text).toContain("properties");
    }
  });

  it("R95: JSON schemas generated for CLI carry no $schema key (Claude Code 2.1.330 rejects draft 2020-12)", () => {
    for (const schema of [FLOW_CALL_JSON_SCHEMA, ACTIVITY_BATCH_JSON_SCHEMA]) {
      expect(schema).not.toHaveProperty("$schema");
      expect(schema).toHaveProperty("type", "object");
    }
  });

  it("R95: server validator truncates >40 code-point names/titles/inputs/outputs/summaries, >80 code-point symptom messages, and >10 stackFiles instead of rejecting, and records truncatedFields with code-point originalLength", () => {
    const emoji = "😀".repeat(50); // 50 code points, 100 UTF-16 units
    const long = (n: number) => "a".repeat(n);
    const stackFiles = Array.from({ length: 12 }, (_, i) => ({ repo: "shop", path: `f${i}.ts` }));
    const raw = {
      flows: [
        flow({
          title: emoji,
          steps: [
            { ref: "s1", node: node({ name: long(41), inputs: ["ok", long(45)], outputs: [long(60)] }) },
            { ref: "g1", group: { name: long(43), ownerRef: "s1" } },
          ],
          debug: {
            symptom: {
              source: long(41),
              errorType: long(42),
              message: "😀".repeat(90),
              stackFiles,
            },
            errorStep: "s1",
            causes: [{ step: "s1", line: { repo: "shop", path: "a.ts", line: 1 }, name: long(50), activitySeqs: [1] }],
          },
        }),
      ],
    };
    const r = parseFlowCallOutput(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const f = r.data.flows[0]!;
    expect(Array.from(f.title)).toHaveLength(40);
    expect(f.steps[0]!.node!.name).toHaveLength(40);
    expect(f.steps[0]!.node!.inputs[0]).toBe("ok");
    expect(f.steps[0]!.node!.inputs[1]).toHaveLength(40);
    expect(f.steps[0]!.node!.outputs[0]).toHaveLength(40);
    expect(f.steps[1]!.group!.name).toHaveLength(40);
    expect(f.debug!.symptom.source).toHaveLength(40);
    expect(f.debug!.symptom.errorType).toHaveLength(40);
    expect(Array.from(f.debug!.symptom.message)).toHaveLength(80);
    expect(f.debug!.symptom.stackFiles).toHaveLength(10);
    expect(f.debug!.causes[0]!.name).toHaveLength(40);
    expect(r.truncatedFields).toEqual(
      expect.arrayContaining([
        { path: "flows[0].title", originalLength: 50 },
        { path: "flows[0].steps[0].node.name", originalLength: 41 },
        { path: "flows[0].steps[0].node.inputs[1]", originalLength: 45 },
        { path: "flows[0].steps[0].node.outputs[0]", originalLength: 60 },
        { path: "flows[0].steps[1].group.name", originalLength: 43 },
        { path: "flows[0].debug.symptom.source", originalLength: 41 },
        { path: "flows[0].debug.symptom.errorType", originalLength: 42 },
        { path: "flows[0].debug.symptom.message", originalLength: 90 },
        { path: "flows[0].debug.symptom.stackFiles", originalLength: 12 },
        { path: "flows[0].debug.causes[0].name", originalLength: 50 },
      ]),
    );
    expect(r.truncatedFields).toHaveLength(10);

    const a = parseActivityBatchOutput({
      activities: [{ seq: 1, kind: "read", targets: [], summary: emoji, mapping: [] }],
    });
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(Array.from(a.data.activities[0]!.summary)).toHaveLength(40);
    expect(a.truncatedFields).toEqual([{ path: "activities[0].summary", originalLength: 50 }]);

    const clean = parseFlowCallOutput({ flows: [flow()] });
    expect(clean.ok && clean.truncatedFields).toEqual([]);
  });

  it("R95: rejects structurally invalid flow or activity output", () => {
    const bad: unknown[] = [
      null,
      { flows: "x" },
      { flows: [flow({ sessionTaskIndex: -1 })] },
      { flows: [flow({ steps: [{ ref: "s1" }] })] }, // neither node nor group
      { flows: [flow({ steps: [{ ref: "s1", node: node(), group: { name: "g", ownerRef: "s1" } }] })] },
      { flows: [flow({ steps: [{ ref: "g", group: { name: "g", ownerRef: "x" }, child: { groupRef: "g", order: 0 } }] })] },
      { flows: [flow({ steps: [{ ref: "s1", node: node({ lineStart: 5, lineEnd: 2 }) }] })] },
      { flows: [flow({ entries: [] })] }, // steps exist but no entries
      { flows: [flow(), flow()] }, // duplicate ref across flows
      { flows: [flow({ steps: [{ ref: "", node: node() }] })] },
      { flows: [flow({ steps: [{ ref: "s1", node: node({ kind: "bogus" }) }] })] },
    ];
    for (const raw of bad) {
      const r = parseFlowCallOutput(raw);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
    }
    for (const raw of [
      {},
      { activities: [{ seq: 0, kind: "read", targets: [], summary: "s", mapping: [] }] },
      { activities: [{ seq: 1, kind: "nope", targets: [], summary: "s", mapping: [] }] },
      { activities: [{ seq: 1, kind: "read", targets: [], summary: "s", mapping: [{ flow: 0 }] }] },
    ]) {
      expect(parseActivityBatchOutput(raw).ok).toBe(false);
    }
    expect(
      parseActivityBatchOutput({
        activities: [{ seq: 1, kind: "edit", targets: [], summary: "s", mapping: [{ flow: 0, step: null }] }],
      }).ok,
    ).toBe(true);
  });
});

describe("the analyzer's own words (2-9)", () => {
  const parse = (over: Record<string, unknown>) => {
    const r = parseFlowCallOutput({ flows: [flow(over)] });
    if (!r.ok) throw new Error(r.error);
    return { flow: r.data.flows[0]!, cut: r.truncatedFields };
  };
  const withNode = (over: Record<string, unknown>) => {
    const { flow: f, cut } = parse({ steps: [{ ref: "s1", node: node(over) }] });
    return { node: f.steps[0]!.node!, cut };
  };

  it("R267: an answer without them is accepted as before, and they are optional in the CLI's schema", () => {
    const { flow: f, cut } = parse({});
    expect([f.steps[0]!.node!.role, f.steps[0]!.node!.notes, f.entries[0]!.trigger, cut]).toEqual([undefined, undefined, undefined, []]);
    const required = [...JSON.stringify(FLOW_CALL_JSON_SCHEMA).matchAll(/"required":(\[[^\]]*\])/g)].flatMap((m) => JSON.parse(m[1]!) as string[]);
    for (const field of ["role", "notes", "why", "trigger"]) {
      expect(JSON.stringify(FLOW_CALL_JSON_SCHEMA)).toContain(`"${field}":`);
      expect(required).not.toContain(field);
    }
  });

  it("R267: a field of theirs with a wrong shape is left out alone and counted; null is no text and does not count", () => {
    const left = (over: Record<string, unknown>) => {
      const r = parseFlowCallOutput({ flows: [flow(over)] });
      if (!r.ok) throw new Error(r.error);
      const f = r.data.flows[0]!;
      return [f.steps[0]!.node!.role, f.steps[0]!.node!.notes, f.links[0]?.why, f.entries[0]!.trigger, r.leftOut];
    };
    const steps = (over: Record<string, unknown>) => ({ steps: [{ ref: "s1", node: node({ role: "kept", ...over }) }] });
    const good = { line: 1, text: "good" };
    expect(left(steps({ role: 3 }))).toEqual([undefined, undefined, undefined, undefined, 1]);
    expect(left(steps({ role: null, notes: null }))).toEqual([undefined, undefined, undefined, undefined, 0]);
    expect(left(steps({ notes: "text" }))).toEqual(["kept", undefined, undefined, undefined, 1]);
    // Of the notes, only the wrong ones go.
    expect(left(steps({ notes: [{ line: 0, text: "a" }, good, { line: 1 }, null] }))).toEqual(["kept", [good], undefined, undefined, 3]);

    const two = [{ ref: "s1", node: node() }, { ref: "s2", node: node() }];
    expect(left({ steps: two, links: [{ from: "s1", to: "s2", kind: "call", evidence: [], why: ["x"] }] })).toEqual([undefined, undefined, undefined, undefined, 1]);

    const entry = (trigger: unknown) => ({ entries: [{ step: "s1", basis: "none", trigger }] });
    const line = { repo: "shop", path: "a.ts", line: 1 };
    const bare = { kind: "schedule", name: "t" };
    for (const trigger of [{ kind: "cron", name: "t", line }, { kind: "schedule", line }, { kind: "cron", line: 3 }, "t"]) expect([trigger, ...left(entry(trigger))]).toEqual([trigger, undefined, undefined, undefined, undefined, 1]);
    expect(left(entry(null))).toEqual([undefined, undefined, undefined, undefined, 0]);
    // A wrong line leaves the trigger.
    for (const bad of [{ ...line, line: 0 }, "a.ts:1"]) expect(left(entry({ ...bare, line: bad }))).toEqual([undefined, undefined, undefined, bare, 1]);
    expect(left(entry({ ...bare, line: null }))).toEqual([undefined, undefined, undefined, bare, 0]);
  });

  it("R267: any other wrong field still fails the answer, also next to a wrong one of theirs, and the given answer stays as it is", () => {
    const raw = { flows: [flow({ steps: [{ ref: "s1", node: node({ role: 3, lineStart: 0 }) }] })] };
    const before = structuredClone(raw);
    const r = parseFlowCallOutput(raw);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("lineStart") });
    expect(r).not.toMatchObject({ error: expect.stringContaining("role") });
    expect(raw).toEqual(before);
  });

  it("R268: a text is one line, and a blank one is none", () => {
    expect(withNode({ role: "  settles\n  the day\t" }).node.role).toBe("settles the day");
    // Characters that nobody sees are blank too, but inside a text they stay: an emoji can be made with them.
    for (const blank of [" \n ", "\u200b", " \ufeff\u200d "]) expect(withNode({ role: blank, notes: [{ line: 1, text: blank }] }).node).not.toMatchObject({ role: expect.anything() });
    expect(withNode({ notes: [{ line: 1, text: "\u200b" }] }).node.notes).toBeUndefined();
    expect(withNode({ role: "👩\u200d💻" }).node.role).toBe("👩\u200d💻");
    expect(withNode({ notes: [{ line: 1, text: " " }] }).node.notes).toBeUndefined();
  });

  it("R268: 40 code points stay whole; more end in an ellipsis within the 40, and the cut is recorded", () => {
    const whole = "가".repeat(40);
    expect(withNode({ role: whole })).toMatchObject({ node: { role: whole }, cut: [] });
    const long = withNode({ role: `${"😀".repeat(40)}!` });
    expect(long.node.role).toBe(`${"😀".repeat(39)}…`);
    expect(long.cut).toEqual([{ path: "flows[0].steps[0].node.role", originalLength: 41 }]);
    // No space is left in front of the ellipsis.
    expect(withNode({ role: `${"a".repeat(38)} bcd` }).node.role).toBe(`${"a".repeat(38)}…`);
    // A name is cut as before, without one.
    expect(withNode({ name: "n".repeat(41) }).node.name).toBe("n".repeat(40));
  });

  it("R268: the first two notes that say something are kept, and each is cut", () => {
    const { node: n, cut } = withNode({ notes: [{ line: 1, text: "" }, { line: 2, text: "b".repeat(50) }, { line: 1, text: "c" }, { line: 2, text: "d" }] });
    expect(n.notes).toEqual([{ line: 2, text: `${"b".repeat(39)}…` }, { line: 1, text: "c" }]);
    expect(cut).toEqual([{ path: "flows[0].steps[0].node.notes", originalLength: 3 }, { path: "flows[0].steps[0].node.notes[1].text", originalLength: 50 }]);
  });

  it("R268: why and the name of a trigger are cut too; a trigger keeps its kind and its line", () => {
    const line = { repo: "shop", path: "a.ts", line: 1 };
    const { flow: f, cut } = parse({
      steps: [{ ref: "s1", node: node() }, { ref: "s2", node: node() }],
      links: [{ from: "s1", to: "s2", kind: "call", evidence: [], why: "w".repeat(41) }, { from: "s1", to: "s2", kind: "contain", evidence: [], why: "" }],
      entries: [{ step: "s1", basis: "none", trigger: { kind: "schedule", name: "t".repeat(42), line } }],
    });
    expect(f.links.map((l) => l.why)).toEqual([`${"w".repeat(39)}…`, undefined]);
    expect(f.entries[0]!.trigger).toEqual({ kind: "schedule", name: `${"t".repeat(39)}…`, line });
    expect(cut.map((c) => c.path)).toEqual(["flows[0].links[0].why", "flows[0].entries[0].trigger.name"]);
  });
});
