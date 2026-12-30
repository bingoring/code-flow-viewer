// R94: analyzer prompts. The analyzer only reads (Read, Grep, Glob) and answers through StructuredOutput.

export const ANALYZER_VERSION = "2.11.0-v1";

/** What every call is told, the explaining one too (2-14 R457). */
export const READING_RULES = [
  "You are a read-only code analyzer. Your only tools are Read, Grep and Glob, plus StructuredOutput for the final answer.",
  "Never modify, create or delete anything. Never try to run commands.",
  "Read only files under the run folder and under the copy paths listed in repos.json. Do not read anywhere else.",
  "In every `repo` field write a repoKey from repos.json (never a path). File paths are relative to that repo's copyPath.",
];
export const ANSWER_RULE = "Finish by calling StructuredOutput exactly once with the full result. Do not answer in plain text.";

const COMMON_RULES = [
  ...READING_RULES,
  "Report only claims you saw in code or in the session files. Do not guess. Do not add judgment fields.",
  "Keep names and summaries short (about 40 characters) and write them in the language the user instructions use.",
  ANSWER_RULE,
];

const LOCATOR_EXAMPLES = [
  "  - endpoint: POST /orders/:id/pay",
  "  - socket_event: socket:order.updated",
  "  - queue_action: action:paymentRequested",
  "  - cron: cron:expireCarts",
  "  - screen: screen:/checkout (a route) or screen:CheckoutPage (a component name)",
  "  - function and filter: src/middleware/auth.ts#requireUser, and src/routes/index.ts#router.use#2 for a filter without a name (counted as the rule for filters says)",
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
    "- lineStart is, for a function, the line with its name, for a component screen, the line with the component name (its function name or its `name:` option) and, for a start point, the line that registers it (in NestJS the route decorator, for example @Post(...)). A line that sends, a type definition or a link is not a start point; when no readable repo has the registering code, do not make a start point node (a file-name registration, below, counts as registering code).",
    "- Some workers register queue actions by file name: a loader imports every file of a folder and uses the file name as the action name. There the start point of an action is the default export of the file named like the action: path is that file, lineStart is the line with `export default` (or `module.exports =`), and the locator is action:<file name without extension>. An unnamed default export is the handler itself, so connect the calls inside it from this start point with `call` links.",
    "- When a worker takes every queue message at one shared place (an HTTP endpoint that a queue daemon posts to, or a loop that polls the queue) and then calls the handler found by the action name, make no node for that shared place: the flow starts at the queue_action of that action. For a failure in such an action use the basis message with symptom.messageAction, not error_request with the path of the shared place.",
    "- locator grammar by kind (one example each). The file part of a locator must equal node.path; never put a line number in a locator:",
    ...LOCATOR_EXAMPLES,
    "- A handler without a name (for example an arrow function passed straight to a router) is stood in for by the start point that registers it. An unnamed filter written into `.use(` has its own node, as the rule for filters says. A send inside such a handler writes that start point's locator in the symbol part, for example send:action:paymentRequested@src/routes/orders.ts#POST /orders/:id/pay.",
    "- Do not make steps from test code (test files and test(...), it(...), describe(...) blocks). A failing test may be used only as the source of debug.symptom.",
    "- A server function that a screen calls directly, such as a Next.js server action, is a `function` node, and the place that calls it is a `call` link with an evidence line.",
    "- When a start point registers a named handler, in the same file or in another one, put that handler in its own node and connect them with a `register` link. The handler is a `function` node, or a `db_query` or `external_call` node when it runs the query or the call itself.",
    "- A db_query or external_call node is the whole function that runs the query or the call, with the line range of that function: make no second `function` node for it, and connect the step that calls it with a `call` link. When it uses several tables, write the one that matters most to the flow. A query or an outside call written directly in an unnamed handler or filter is no db_query or external_call node.",
    "- Write names letter for letter as the code has them: db:orderItems for an ORM identifier, not the SQL table name; action:PaymentRequested when the registration says QueueAction.PaymentRequested.",
    "- Write an endpoint path, also in http link keys, as a client requests it: leave out regular-expression marks that a router allows, such as a `$` at the end, so the link key is the same on both sides.",
    "- links: from and to are node step refs of the same flow; kind is call, register, contain or boundary. The link graph must have no cycle. Evidence lines by kind:",
    "  - call, filter registration (a register link whose target is a `filter`) and boundary: exactly one evidence line, the line that calls, registers or sends.",
    "  - contain and named handler registration (a register link whose target is a `function`, `db_query` or `external_call`): no evidence line.",
    "  - A boundary link must have linkKey, equal to the link key in the send locator of its from node ({ type: action | http | socket, value }; http values look like POST /orders/:id/pay), with the same value as in the locator of the start point it reaches.",
    "  - The link from a function, a filter or a start point to a send inside it is `contain`.",
    "  - Give every child step of a group one `register` link from the group's owner step, and never link child steps to each other.",
    "- Trace each flow back to where it really starts, also through repos the session never opened. When the first start point of a flow is reached from somewhere else (a queue_action, a socket_event, or an endpoint that a screen or another service calls), Grep the repo copies in repos.json for the line that sends its link key (the action name, the event name or the path). When you find it, add the send node and the step that holds it (a function, a screen or a start point), a `contain` link to the send and a `boundary` link from the send to the start point. Repeat from that step until you reach a step that a user or a schedule triggers (a screen, a cron job, or an endpoint that no readable repo calls).",
    "  - Follow one sender per start point, the one that fits the user's instruction and the symptom. Go back at most three times. Skip senders in test code and in type definitions.",
    "- Add the filters (middleware, guards) that run before the handler of every endpoint in the flow, each as a `filter` node with a `register` link from the endpoint: those its registration line names, those its router takes with `.use(` above that line, and those the app or a parent router takes with `.use(` above the line that mounts the endpoint's router, or in that line. Open the file that creates the app and follow the mounts down to the endpoint's file to find the last kind; for them the evidence line is the `.use(` line in that file.",
    "  - Take only filters whose code is in a readable repo. Leave out middleware of a library (body parsers, sessions, request loggers), error handlers, and everything registered below the line that mounts the router.",
    "  - A function without a name that is the first argument of `.use(`, such as `router.use(async (req, res, next) => { ... })`, is a filter of its own. Never leave it out: it may turn requests away. Its path is the file with that `.use(` line, lineStart is the `.use(` line, lineEnd the line that closes that call, and the evidence line of its `register` link is the `.use(` line too. Its name says in your own words what it does: the one exception to writing names as the code has them.",
    "  - The symbol of such a filter is `<variable>.use#<n>`: `router.use#2` is the second `router.use(` call of that file, from the top, whose first argument is a function without a name. Count each variable on its own (the app of a class is `this.app.use#1`). Count every such call, also one that handles errors and one below the mount. Do not count a `.use(` that takes a name, a path or a call first (`router.use(requireUser)`, `router.use('/admin', ...)`, `router.use(cors())`), a function with a name of its own (`router.use(function audit(...) { ... })`, whose symbol is `audit`), a function in brackets or with a type cast, or a `.use(` chained to another call. A `.bind(this)` after the function changes nothing. The number is a count, not a line number.",
    "  - Make no node for an unnamed function in any other place: after a name, a path or a call, or wrapped in a call. Make none either for one with four parameters (it handles errors), for one with no parameter or a single one that is neither `next` nor `...args` (it cannot pass a request on), for one below the line of that file that mounts the endpoint's router or a router above it, or for one in that very statement.",
    "  - A send inside an unnamed filter writes the symbol of that filter, for example send:http:POST /audit@src/routes/index.ts#router.use#2, and is linked from that filter with `contain`. A function that the filter calls is linked from it with `call`.",
    "  - When an endpoint has two or more filters, put them all in one `group` step whose ownerRef is the endpoint step, as child steps in the order they run.",
    "- Four optional fields hold your own words, for a reader who does not know this code: role and notes of a node, why of a link, trigger of an entry. They are the exception to the rule against judgment: here you explain what you understood. They are shown as unchecked, so write only what the code you read supports.",
    "  - Say why or what for, never what the code already says, and never copy code or names from it. Leave a field out when you have nothing to add. About 30 characters each, 40 at most, in the language the user instructions use.",
    "  - Good: skips a file that was imported before (이미 가져온 파일은 건너뛴다). Bad: declares the variable file (file 변수를 선언한다).",
    "  - role: what the step does for this flow. why: what the `from` step calls the `to` step for.",
    "  - notes: at most two lines of the node that a reader would stop at, each { line, text } with a line between lineStart and lineEnd.",
    "  - When the same node or link comes again, also in another flow, write its texts only the first time.",
    "- entries: at least one when the flow has steps; each points at a node step. basis is error_request, message, stack, session_activity or none; set basisActivitySeq when the entry comes from a session activity.",
    "  - Point entries only at steps without an incoming link. When a screen or a send leads to the endpoint that failed, the first step is the entry and has the basis.",
    "  - Use a basis only when it holds for the steps of that entry. error_request: symptom.requestPath fits its endpoint. message: symptom.messageAction is a queue action it sends or starts from. stack: a file of symptom.stackFiles is the file of one of its steps. session_activity: the call basisActivitySeq is about one of its steps. otherwise none.",
    "  - trigger: when you Grepped every readable repo copy and found nothing that calls, sends or schedules the entry step, but a line you read hints at what starts it (a comment, a name, a default value), write { kind, name, line }. kind is schedule, event, external_call or unknown; name says what starts it, for example the carrier reports a delivery (배송사의 배송 완료 알림); line is the line with the hint. Without a hint leave trigger out. For an endpoint the hint has to say who calls it: that it is public is no hint. An entry that is a screen or a cron step has none.",
    "  - Never add a step or a link for a caller you did not find in code: that is what trigger is for.",
    "- debug (only when the session was fixing a failure): symptom, errorStep (a node step), causes with the step, the cause line (use beforeLine, the pre-edit line number, for a line that was fixed) and activitySeqs. symptom.requestPath is the path alone, for example /orders/42/pay.",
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
