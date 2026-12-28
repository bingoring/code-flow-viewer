import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ANALYZER_VERSION, buildBatchPrompt, buildFlowPrompt } from "../../../src/server/analysis/prompts";
import { buildExplainPrompt } from "../../../src/server/explain/prompt";
import { EXPLAIN_LIMITS } from "../../../src/shared/explainSchema";

const hashOf = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

describe("the prompts", () => {
  // The version is stored with every run and says what it was asked. Another text needs another version, and its hash here.
  it("R94: the analyzer's are those of its version, letter for letter", () => {
    expect([ANALYZER_VERSION, hashOf(buildFlowPrompt("/runs/r", "/work")), hashOf(buildBatchPrompt("/runs/r", 1, 20))]).toEqual(["2.11.0-v1", "60a42465a19ae24d", "42d20bf9307d94a9"]);
  });

  it("R456, R457: the explaining one begins and ends with the analyzer's reading rules, and says the limits that the check has", () => {
    const text = buildExplainPrompt("/runs/r", 3, 6);
    const lines = text.split("\n");
    const analyzer = buildFlowPrompt("/runs/r", "/work").split("\n");
    expect(lines.slice(0, 4)).toEqual(analyzer.slice(0, 4));
    expect(analyzer).toContain(lines.at(-1));
    expect(text).toContain("/runs/r/steps-3.json");
    // The one change of the prompt between the real calls (R491) is to say the limit of a name as well.
    const { sourceName: _untold, ...told } = EXPLAIN_LIMITS;
    for (const limit of Object.values(told)) expect(text).toContain(String(limit));
  });
});
