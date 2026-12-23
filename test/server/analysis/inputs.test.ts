import { describe, it, expect, afterEach } from "vitest";
import { readFileSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import {
  deriveEvidenceHints,
  writeBatchInput,
  writeFlowsSummary,
  writeRunInputs,
} from "../../../src/server/analysis/inputs";
import { ANALYZER_VERSION, buildBatchPrompt, buildFlowPrompt } from "../../../src/server/analysis/prompts";
import type { SessionRead } from "../../../src/shared/api";
import type { FlowCallOutput } from "../../../src/shared/analyzerSchema";

const s = scratch();
afterEach(() => s.cleanup());

const session = {
  summary: { id: "s1" },
  instructions: [{ index: 1, at: "2026-01-01T00:00:00Z", source: "user", text: "fix the cart total", preview: "fix" }],
  activities: [
    { seq: 1, at: "2026-01-01T00:00:01Z", actor: { kind: "main" }, toolUseId: "t1", toolName: "Read", input: { file_path: "/r/a.ts" }, inputPreview: "/r/a.ts", result: "ok", resultAt: null, instructionIndex: 1 },
    { seq: 2, at: "2026-01-01T00:00:02Z", actor: { kind: "main" }, toolUseId: "t2", toolName: "Bash", input: { command: "sed -i x a.ts" }, inputPreview: "sed", result: "error", resultAt: null, instructionIndex: 1 },
  ],
  fileEdits: [
    { path: "/r/a.ts", activitySeqs: [1], before: { state: "unknown", reason: "no_base" }, after: { state: "unknown", reason: "no_base" }, source: "edit_input", hunks: [], afterRanges: [], shellMentionAfterLastEdit: false, diffTimedOut: false },
    { path: "/elsewhere/z.ts", activitySeqs: [2], before: { state: "unknown", reason: "no_base" }, after: { state: "unknown", reason: "no_base" }, source: "none", hunks: null, afterRanges: null, shellMentionAfterLastEdit: true, diffTimedOut: false },
  ],
  info: {},
} as unknown as SessionRead;

const flows = [
  {
    title: "cart",
    sessionTaskIndex: 1,
    steps: [
      { ref: "a", node: { repo: "shop", kind: "function", locator: "f", name: "total", path: "a.ts", lineStart: 1, lineEnd: 5, inputs: [], outputs: [] } },
      { ref: "g", group: { name: "grp", ownerRef: "a" } },
    ],
    links: [],
    entries: [{ step: "a", basis: "session_activity", basisActivitySeq: 1 }],
    debug: { symptom: { source: "s", errorType: "e", message: "m", activitySeq: 2 }, errorStep: "a", causes: [{ step: "a", line: { repo: "shop", path: "a.ts", line: 2 }, name: "c", activitySeqs: [1, 2] }] },
  },
] as unknown as FlowCallOutput["flows"];

describe("analysis inputs", () => {
  it("R92/R93: writes 0700 runDir with repos, instructions, summary(cwd+resultHead)/full(resultText) jsonl, file-edits, flows-summary(node steps only), and batch files", async () => {
    const runDir = join(s.realDir("cfv-in-"), "run1");
    const long = "x".repeat(500);
    const { summaryRows } = await writeRunInputs(runDir, {
      repos: [{ repoKey: "shop", displayName: "shop", copyPath: "/r" }],
      session,
      resultTexts: new Map([["t1", long], ["t2", "boom"]]),
      cwdByToolUseId: new Map([["t1", "/r/sub"]]),
    });
    expect(statSync(runDir).mode & 0o777).toBe(0o700);
    const rd = (f: string): string => readFileSync(join(runDir, f), "utf8");
    expect(JSON.parse(rd("repos.json"))).toEqual([{ repoKey: "shop", displayName: "shop", copyPath: "/r" }]);
    expect(JSON.parse(rd("instructions.json"))).toEqual([{ index: 1, at: "2026-01-01T00:00:00Z", source: "user", text: "fix the cart total" }]);

    const sum = rd("activities-summary.jsonl").trim().split("\n").map((l) => JSON.parse(l));
    expect(sum[0]).toMatchObject({ seq: 1, cwd: "/r/sub", toolName: "Read", result: "ok", instructionIndex: 1 });
    expect(sum[0].resultHead).toBe("x".repeat(200));
    expect(sum[0]).not.toHaveProperty("resultText");
    expect(sum[1]).toMatchObject({ cwd: null, resultHead: "boom" });
    expect(summaryRows).toHaveLength(2);

    const full = rd("activities-full.jsonl").trim().split("\n").map((l) => JSON.parse(l));
    expect(full[0]).toEqual({ seq: 1, toolName: "Read", cwd: "/r/sub", input: { file_path: "/r/a.ts" }, result: "ok", resultText: long });

    const edits = JSON.parse(rd("file-edits.json"));
    expect(edits[0]).toMatchObject({ path: "/r/a.ts", repoKey: "shop", repoPath: "a.ts", activitySeqs: [1], source: "edit_input" });
    expect(edits[1]).toMatchObject({ repoKey: null, repoPath: null, shellMentionAfterLastEdit: true });

    expect(existsSync(join(runDir, "flows-summary.json"))).toBe(false);
    await writeFlowsSummary(runDir, flows);
    expect(JSON.parse(rd("flows-summary.json"))).toEqual([
      { flowIndex: 0, title: "cart", steps: [{ ref: "a", kind: "function", name: "total", repo: "shop", path: "a.ts", lineStart: 1, lineEnd: 5 }] },
    ]);

    const hints = deriveEvidenceHints(flows);
    expect(hints.map((h) => [h.seq, h.reason])).toEqual([[1, "entry:session_activity"], [2, "symptom"], [1, "cause"], [2, "cause"]]);
    await writeBatchInput(runDir, { batchIndex: 3, activities: summaryRows, evidenceHints: hints.filter((h) => h.seq === 1) });
    const batch = JSON.parse(rd("batch-3.json"));
    expect(batch.activities).toHaveLength(2);
    expect(batch.evidenceHints).toHaveLength(2);
    expect(batch.evidenceHints[0]).toMatchObject({ seq: 1, flowIndex: 0, stepRef: "a" });
  });

  it("R93: file-edits.json maps an edit under a temp worktree's baseCopyPath to that repo (repoPath relative to the matched root)", async () => {
    const runDir = join(s.realDir("cfv-in-"), "run2");
    await writeRunInputs(runDir, {
      repos: [{ repoKey: "shop", displayName: "shop", copyPath: "/data/worktrees/run-0", baseCopyPath: "/r" }],
      session,
      resultTexts: new Map(),
    });
    expect(JSON.parse(readFileSync(join(runDir, "repos.json"), "utf8"))).toEqual([{ repoKey: "shop", displayName: "shop", copyPath: "/data/worktrees/run-0" }]);
    const edits = JSON.parse(readFileSync(join(runDir, "file-edits.json"), "utf8"));
    expect(edits[0]).toMatchObject({ path: "/r/a.ts", repoKey: "shop", repoPath: "a.ts" });
    expect(edits[1]).toMatchObject({ repoKey: null, repoPath: null });
  });

  it("R121: file-edits.json gives an edit in a Claude Code worktree the repo's own path", async () => {
    const runDir = join(s.realDir("cfv-in-"), "run3");
    const edited = { ...session, fileEdits: [{ ...session.fileEdits[0]!, path: "/r/.claude/worktrees/w1/src/cart.ts" }] };
    await writeRunInputs(runDir, { repos: [{ repoKey: "shop", displayName: "shop", copyPath: "/r", baseCopyPath: "/r" }], session: edited, resultTexts: new Map() });
    expect(JSON.parse(readFileSync(join(runDir, "file-edits.json"), "utf8"))).toMatchObject([{ path: "/r/.claude/worktrees/w1/src/cart.ts", repoKey: "shop", repoPath: "src/cart.ts" }]);
  });

  it("R94/R97: prompts restrict the analyzer to reading, name the input files, and keep out-of-copy files out of batch targets", () => {
    expect(ANALYZER_VERSION).toBe("2.11.0-v1");
    const p = buildFlowPrompt("/run/x", "/work");
    for (const w of ["Read", "Grep", "Glob", "StructuredOutput", "repos.json", "activities-summary.jsonl", "/run/x"]) expect(p).toContain(w);
    const b = buildBatchPrompt("/run/x", 2, 7);
    expect(b).toContain("/run/x/batch-2.json");
    expect(b).toContain("flows-summary.json");
    expect(b).toContain("7");
    expect(b).toContain("Do not put files outside the repo copies in repos.json into targets.");
  });

  it("R271: the flow prompt asks for the four texts as the exception to its rule against judgment, with their limits and when to leave them out", () => {
    const p = buildFlowPrompt("/run/x", "/work");
    for (const part of [
      "role and notes of a node, why of a link, trigger of an entry",
      "the exception to the rule against judgment",
      "never copy code or names from it",
      "Leave a field out when you have nothing to add",
      "in the language the user instructions use",
      "이미 가져온 파일은 건너뛴다",
      "at most two lines of the node",
      "write its texts only the first time",
      "found nothing that calls, sends or schedules the entry step",
      "Without a hint leave trigger out",
      "that it is public is no hint",
      "Never add a step or a link for a caller you did not find in code",
    ]) expect(p).toContain(part);
    // Its examples are not about examples/shop: an analysis of that would only copy them.
    for (const word of ["정산", "새벽", "settle", "night", "403", "404", "503", "origin", "x-request-id", "paused"]) expect(p).not.toContain(word);
    const batch = buildBatchPrompt("/run/x", 1, 1);
    for (const field of ["trigger", "why of a link", "role and notes"]) expect(batch).not.toContain(field);
  });

  it("R106: the flow prompt teaches locators, evidence counts, test exclusion, server actions and named handlers", () => {
    const p = buildFlowPrompt("/run/x", "/work");
    for (const ex of [
      "POST /orders/:id/pay",
      "socket:order.updated",
      "action:paymentRequested",
      "cron:expireCarts",
      "screen:/checkout",
      "send:action:paymentRequested@src/orders/service.ts#OrderService.pay",
      "send:http:POST /orders/:id/pay@src/pages/checkout.tsx#submitPayment",
      "src/middleware/auth.ts#requireUser",
      "src/gateway.ts#PaymentGateway.charge@http:pay.example.com",
      "src/a.ts#Repo.find@db:orders",
    ]) expect(p).toContain(ex);
    expect(p).toContain("The file part of a locator must equal node.path");
    expect(p).toContain("exactly one evidence line");
    expect(p).toContain("no evidence line");
    expect(p).toContain("A boundary link must have linkKey, equal to the link key in the send locator");
    expect(p).toContain("Do not make steps from test code");
    expect(p).toContain("only as the source of debug.symptom");
    expect(p).toContain("server action");
    expect(p).toContain("named handler");
  });

  it("R106: the flow prompt states what the verifier asks for (5 to 13)", () => {
    const p = buildFlowPrompt("/run/x", "/work");
    const line = (part: string): string => p.split("\n").find((l) => l.includes(part)) ?? `no line with: ${part}`;
    // 5: a named handler of the same file too, and the kinds it may have
    expect(line("registers a named handler")).toContain("in the same file or in another one");
    expect(line("registers a named handler")).toContain("a `function` node, or a `db_query` or `external_call` node");
    expect(line("registers a named handler")).toContain("`register` link");
    expect(line("named handler registration (")).toContain("whose target is a `function`, `db_query` or `external_call`");
    // 6: the node is the whole function, once
    const query = line("node is the whole function that runs the query or the call");
    for (const part of ["line range of that function", "no second `function` node", "`call` link", "several tables", "written directly in an unnamed handler"]) expect(query).toContain(part);
    // 7: what each basis means
    const basis = line("Use a basis only when it holds");
    for (const part of ["error_request: symptom.requestPath", "message: symptom.messageAction", "stack: a file of symptom.stackFiles", "session_activity: the call basisActivitySeq", "otherwise none"]) expect(basis).toContain(part);
    expect(line("symptom.requestPath is the path alone")).toContain("/orders/42/pay");
    // 8: the first line of a range, and what is no start point
    const first = line("lineStart is");
    for (const part of ["the line with its name", "the line that registers it", "@Post(...)", "a type definition", "do not make a start point"]) expect(first).toContain(part);
    // 9, 10, 11
    expect(line("every child step of a group")).toContain("`register` link from the group's owner");
    expect(line("every child step of a group")).toContain("never link child steps to each other");
    expect(line("to a send inside it")).toContain("`contain`");
    expect(line("without an incoming link")).toContain("the first step is the entry and has the basis");
    // 12, 13
    expect(line("A boundary link must have linkKey")).toContain("the same value as in the locator of the start point it reaches");
    expect(line("letter for letter")).toContain("db:orderItems");
    expect(line("letter for letter")).toContain("action:PaymentRequested");
  });

  it("2-7: the flow prompt teaches file-name actions, shared queue entries, tracing back across repos, component first lines and plain paths", () => {
    const p = buildFlowPrompt("/run/x", "/work");
    const line = (part: string): string => p.split("\n").find((l) => l.includes(part)) ?? `no line with: ${part}`;
    const file = line("uses the file name as the action name");
    for (const part of ["default export of the file named like the action", "`export default`", "`module.exports =`", "action:<file name without extension>", "`call` links"]) expect(file).toContain(part);
    const shared = line("one shared place");
    for (const part of ["make no node for that shared place", "starts at the queue_action", "the basis message with symptom.messageAction"]) expect(shared).toContain(part);
    const back = line("Trace each flow back");
    for (const part of ["repos the session never opened", "Grep the repo copies in repos.json", "`contain` link", "`boundary` link", "a screen, a cron job, or an endpoint that no readable repo calls"]) expect(back).toContain(part);
    expect(line("Follow one sender per start point")).toContain("at most three times");
    expect(line("Follow one sender per start point")).toContain("test code and in type definitions");
    expect(line("lineStart is")).toContain("for a component screen, the line with the component name");
    expect(line("lineStart is")).toContain("a file-name registration, below, counts as registering code");
    expect(line("as a client requests it")).toContain("a `$` at the end");
  });

  it("R339: the flow prompt asks for the filters without a name too, and says how to count, place and name them", () => {
    const p = buildFlowPrompt("/run/x", "/work");
    const line = (part: string): string => p.split("\n").find((l) => l.includes(part)) ?? `no line with: ${part}`;
    expect(line("function and filter:")).toContain("src/routes/index.ts#router.use#2");
    const unnamed = line("is a filter of its own");
    for (const part of ["A function without a name that is the first argument of `.use(`", "Never leave it out", "may turn requests away", "lineStart is the `.use(` line", "lineEnd the line that closes that call", "evidence line", "in your own words", "the one exception to writing names"]) expect(unnamed).toContain(part);
    const count = line("The symbol of such a filter");
    for (const part of ["`router.use#2` is the second", "from the top", "first argument is a function without a name", "each variable on its own", "`this.app.use#1`", "handles errors", "below the mount", "a name, a path or a call first", "whose symbol is `audit`", "in brackets or with a type cast", "chained to another call", "`.bind(this)`", "not a line number"]) expect(count).toContain(part);
    const none = line("Make no node for an unnamed function");
    for (const part of ["after a name, a path or a call", "wrapped in a call", "four parameters", "no parameter or a single one that is neither `next` nor `...args`", "mounts the endpoint's router or a router above it", "in that very statement"]) expect(none).toContain(part);
    const inside = line("A send inside an unnamed filter");
    for (const part of ["send:http:POST /audit@src/routes/index.ts#router.use#2", "linked from that filter with `contain`", "linked from it with `call`"]) expect(inside).toContain(part);
    expect(line("to a send inside it is `contain`")).toContain("a filter");
    expect(line("A handler without a name")).toContain("An unnamed filter written into `.use(` has its own node");
    expect(line("written directly in an unnamed handler or filter")).toContain("A query or an outside call");
    expect(buildBatchPrompt("/run/x", 1, 1)).not.toContain(".use#");
  });

  it("2-7: the flow prompt asks for the filters of the route, its router, its parents and the app, as one group", () => {
    const p = buildFlowPrompt("/run/x", "/work");
    const line = (part: string): string => p.split("\n").find((l) => l.includes(part)) ?? `no line with: ${part}`;
    const filters = line("filters (middleware, guards)");
    for (const part of ["run before the handler of every endpoint", "`filter` node with a `register` link", "its registration line names", "above that line", "above the line that mounts", "Open the file that creates the app", "the evidence line is the `.use(` line in that file"]) expect(filters).toContain(part);
    const leaveOut = line("Leave out");
    for (const part of ["a library", "error handlers", "below the line that mounts"]) expect(leaveOut).toContain(part);
    const group = line("two or more filters");
    for (const part of ["one `group` step", "ownerRef is the endpoint step", "in the order they run"]) expect(group).toContain(part);
  });
});
