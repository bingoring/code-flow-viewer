// R94: analyzer prompts. The analyzer only reads (Read, Grep, Glob) and answers through StructuredOutput.

export const ANALYZER_VERSION = "2.4.0-v1";

const COMMON_RULES = [
  "You are a read-only code analyzer. Your only tools are Read, Grep and Glob, plus StructuredOutput for the final answer.",
  "Never modify, create or delete anything. Never try to run commands.",
  "Read only files under the run folder and under the copy paths listed in repos.json. Do not read anywhere else.",
  "In every `repo` field write a repoKey from repos.json (never a path). File paths are relative to that repo's copyPath.",
  "Report only claims you saw in code or in the session files. Do not guess. Do not add judgment fields.",
  "Keep names and summaries short (about 40 characters) and write them in the language the user instructions use.",
  "Finish by calling StructuredOutput exactly once with the full result. Do not answer in plain text.",
];

const LOCATOR_EXAMPLES = [
  "  - endpoint: POST /orders/:id/pay",
  "  - socket_event: socket:order.updated",
  "  - queue_action: action:paymentRequested",
  "  - cron: cron:expireCarts",
  "  - screen: screen:/checkout (a route) or screen:CheckoutPage (a component name)",
  "  - function and filter: src/middleware/auth.ts#requireUser",
  "  - send: send:action:paymentRequested@src/orders/service.ts#OrderService.pay or send:http:POST /orders/:id/pay@src/pages/checkout.tsx#submitPayment",
  "  - db_query: src/a.ts#Repo.find@db:orders",
  "  - external_call: src/gateway.ts#PaymentGateway.charge@http:pay.example.com",
];

export function buildFlowPrompt(runDir: string, workspaceRoot: string): string {
  return [
    ...COMMON_RULES,
    "",
    `Task: reconstruct the execution flows of the feature work done in one Claude Code session. Workspace root: ${workspaceRoot}`,
    `Input files are in ${runDir}:`,
    "- repos.json: repoKey, displayName, copyPath of every readable repo copy.",
    "- instructions.json: the user's instructions with their index (sessionTaskIndex is the index of the instruction that started the flow).",
    "- activities-summary.jsonl: one line per tool call (seq, at, actor, cwd, toolName, inputPreview, result, resultHead, instructionIndex).",
    "- activities-full.jsonl: the same calls with the full input and result text. Use Grep to find what you need instead of reading it whole.",
    "- file-edits.json: file edits the server reconstructed (hunks, afterRanges, activitySeqs). Pick cause lines from here.",
    "",
    "Produce `flows`: one flow per task the user asked for (none if the session changed or explored no code).",
    "- steps: each has a unique `ref` across ALL flows. A step is either a `node` (a function, endpoint, query, call, ...) or a `group` (with ownerRef pointing at a node step in the same flow). A step with `child` must be a node and its groupRef must point at a group step of the same flow.",
    "- node: repo, kind, locator, name, path, lineStart, lineEnd (lineEnd >= lineStart), inputs, outputs. Read the code to get exact lines.",
    "- locator grammar by kind (one example each). The file part of a locator must equal node.path; never put a line number in a locator:",
    ...LOCATOR_EXAMPLES,
    "- A handler without a name (for example an arrow function passed straight to a router) is stood in for by the start point that registers it. A send inside such a handler writes that start point's locator in the symbol part, for example send:action:paymentRequested@src/routes/orders.ts#POST /orders/:id/pay.",
    "- Do not make steps from test code (test files and test(...), it(...), describe(...) blocks). A failing test may be used only as the source of debug.symptom.",
    "- A server function that a screen calls directly, such as a Next.js server action, is a `function` node, and the place that calls it is a `call` link with an evidence line.",
    "- When a start point registers a named handler that lives in another file, put that handler in its own `function` node and connect them with a `register` link (a named handler registration).",
    "- links: from and to are node step refs of the same flow; kind is call, register, contain or boundary. The link graph must have no cycle. Evidence lines by kind:",
    "  - call, filter registration (a register link whose target is a `filter`) and boundary: exactly one evidence line, the line that calls, registers or sends.",
    "  - contain and named handler registration (a register link whose target is a `function`): no evidence line.",
    "  - A boundary link must have linkKey, equal to the link key in the send locator of its from node ({ type: action | http | socket, value }; http values look like POST /orders/:id/pay).",
    "- entries: at least one when the flow has steps; each points at a node step. basis is error_request, message, stack, session_activity or none; set basisActivitySeq when the entry comes from a session activity.",
    "- debug (only when the session was fixing a failure): symptom, errorStep (a node step), causes with the step, the cause line (use beforeLine, the pre-edit line number, for a line that was fixed) and activitySeqs.",
  ].join("\n");
}

export function buildBatchPrompt(runDir: string, batchIndex: number, count: number): string {
  return [
    ...COMMON_RULES,
    "",
    `Task: classify ${count} tool calls of a Claude Code session. They are in ${runDir}/batch-${batchIndex}.json (activities, plus evidenceHints from the flow analysis).`,
    `Other inputs in ${runDir}: repos.json (readable repo copies), flows-summary.json (flows and their node steps), activities-full.jsonl (full inputs and results; use Grep).`,
    "",
    `Produce \`activities\` with exactly one item for each of the ${count} seq values in batch-${batchIndex}.json: no missing, duplicate or extra seq.`,
    "- kind: read, run, edit, search or external.",
    "- targets: the files the call touched ({ repo, path, lineStart?, lineEnd? }), path relative to the repo copy. For an edit made through a shell command, list the edited files here too. Empty when the call touched no file.",
    "- Do not put files outside the repo copies in repos.json into targets.",
    "- summary: what the call did, in about 40 characters.",
    "- mapping: which flow steps the call relates to, as { flow, step } where flow is the flowIndex from flows-summary.json and step is a step ref of that flow, or null when the call is outside that flow. Use an empty array when flows-summary.json has no flows.",
  ].join("\n");
}
