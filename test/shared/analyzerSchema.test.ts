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
