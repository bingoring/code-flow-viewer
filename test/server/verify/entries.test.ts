import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Flows } from "../../../src/server/analysis/merge";
import { sanitizeFlows, type SanitizedFlow } from "../../../src/server/verify/sanitize";
import { verifyEntries } from "../../../src/server/verify/entries";
import type { VerifiedActivity } from "../../../src/server/verify/types";
import type { EntryBasis, NodeKind } from "../../../src/shared/analyzerSchema";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

type Step = SanitizedFlow["steps"][number];
type Link = SanitizedFlow["links"][number];

function step(ref: string, kind: NodeKind, locator: string, path = `src/${ref}.ts`, repo = "app"): Step {
  return { ref, node: { repo, kind, locator, name: ref, path, lineStart: 1, lineEnd: 5, inputs: [], outputs: [] } };
}
const fn = (ref: string, path?: string, repo?: string): Step => step(ref, "function", `${path ?? `src/${ref}.ts`}#${ref}`, path, repo);
const ep = (ref: string, locator: string): Step => step(ref, "endpoint", locator);
const call = (from: string, to: string): Link => ({ from, to, kind: "call", evidence: [] });
const entry = (stepRef: string, basis: EntryBasis, basisActivitySeq?: number) => ({
  step: stepRef,
  basis,
  ...(basisActivitySeq === undefined ? {} : { basisActivitySeq }),
});

function flowOf(
  steps: Step[],
  links: Link[],
  entries: SanitizedFlow["entries"],
  symptom?: Partial<NonNullable<SanitizedFlow["debug"]>["symptom"]>,
): SanitizedFlow {
  return {
    title: "t",
    sessionTaskIndex: 1,
    steps,
    links,
    entries,
    ...(symptom === undefined
      ? {}
      : { debug: { symptom: { source: "s", errorType: "e", message: "m", ...symptom }, errorStep: steps[0]!.ref, causes: [] } }),
  };
}

const matchActivity = (seq: number, flowIndex: number, stepRef: string | null, verdict: "match" | "guess" | null = "match"): VerifiedActivity => ({
  seq,
  kind: "read",
  summary: "x",
  targets: [],
  mappings: [{ flowIndex, stepRef, verdict }],
});

function run(flow: SanitizedFlow, over: { activities?: VerifiedActivity[]; rejected?: string[]; flowIndex?: number } = {}) {
  const flowIndex = over.flowIndex ?? 0;
  return verifyEntries({
    flow,
    flowIndex,
    activities: over.activities ?? [],
    rejectedEntries: new Set((over.rejected ?? []).map((r) => `${flowIndex}\0${r}`)),
  });
}
const byStep = (out: ReturnType<typeof run>, ref: string) => out.find((e) => e.stepRef === ref)!;

describe("verifyEntries error_request (R119)", () => {
  const flow = (requestPath: string, locator = "GET /orders/:id") =>
    flowOf([ep("a", locator), fn("f1")], [call("a", "f1")], [entry("a", "error_request")], { requestPath });

  it("R119: the request path matches the endpoint pattern of a step in the set (parameter segments match)", () => {
    expect(byStep(run(flow("/orders/42")), "a")).toMatchObject({ basisVerdict: "accepted", role: "main", basis: "error_request", basisActivitySeq: null });
  });
  it("R119: a query string is cut off before comparing", () => {
    expect(byStep(run(flow("/orders/42?x=1&y=/pay")), "a").basisVerdict).toBe("accepted");
    expect(byStep(run(flow("/orders/42?")), "a").basisVerdict).toBe("accepted");
    expect(byStep(run(flow("/orders?id=42")), "a").basisVerdict).toBe("rejected");
  });
  it("R119: a method, scheme and host in front, a fragment and a slash at the end are cut off as well", () => {
    for (const path of ["GET /orders/42", "post  /orders/42", "https://shop.example.com/orders/42", "HTTP://localhost:3000/orders/42?x=1", "PUT https://shop.example.com/orders/42/#pay", "/orders/42#top", "/orders/42/", " /orders/42/?next=/pay/ ", "/orders/42#a?b"]) {
      expect([path, byStep(run(flow(path)), "a").basisVerdict]).toEqual([path, "accepted"]);
    }
    // A slash at the end of the endpoint's own path is no difference either.
    expect(byStep(run(flow("/orders/42/", "GET /orders/:id/")), "a").basisVerdict).toBe("accepted");
    for (const path of ["https://shop.example.com", "https://shop.example.com/invoices/42", "GET /orders", "https://orders/42", "FETCH /orders/42", "/orders/#42", "/orders//"]) {
      expect([path, byStep(run(flow(path)), "a").basisVerdict]).toEqual([path, "rejected"]);
    }
  });
  it("R119: the root path stays /", () => {
    for (const path of ["/", "GET /", "https://shop.example.com", "https://shop.example.com/?x=1"]) {
      expect([path, byStep(run(flow(path, "GET /")), "a").basisVerdict]).toEqual([path, "accepted"]);
      expect([path, byStep(run(flow(path, "GET /:page")), "a").basisVerdict]).toEqual([path, "rejected"]);
    }
  });
  it("R119: a different static segment, a different segment count or an empty parameter segment is rejected", () => {
    expect(byStep(run(flow("/invoices/42")), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(flow("/orders/42/pay")), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(flow("/orders")), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(flow("/orders/")), "a").basisVerdict).toBe("rejected");
  });
  it("R119: :id, {id} and [id] pattern segments are parameters", () => {
    for (const loc of ["GET /orders/:id", "GET /orders/{id}", "GET /orders/[id]"]) {
      expect(byStep(run(flow("/orders/7", loc)), "a").basisVerdict).toBe("accepted");
    }
  });
  it("R119: no symptom, no requestPath or an unparsable locator is rejected", () => {
    const base = flowOf([ep("a", "GET /orders/:id")], [], [entry("a", "error_request")]);
    expect(byStep(run(base), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(flowOf([ep("a", "GET /orders/:id")], [], [entry("a", "error_request")], { message: "m" })), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(flow("/orders/42", "not a locator")), "a").basisVerdict).toBe("rejected");
  });
  it("R119: only endpoint steps count, not a function whose locator looks like a route", () => {
    const f = flowOf([fn("a"), step("b", "function", "src/b.ts#orders")], [call("a", "b")], [entry("a", "error_request")], { requestPath: "/src/a.ts" });
    expect(byStep(run(f), "a").basisVerdict).toBe("rejected");
  });
});

describe("verifyEntries message (R119)", () => {
  const boundary = (from: string, to: string, value: string): Link => ({
    from,
    to,
    kind: "boundary",
    evidence: [],
    linkKey: { type: "action", value },
  });
  const steps = [ep("a", "POST /pay"), step("send", "send", "send:action:paymentRequested@src/send.ts#go", "src/send.ts"), step("q", "queue_action", "action:paymentRequested", "src/q.ts")];

  it("R119: the message action equals the action link key of a boundary link inside the set", () => {
    const f = flowOf(steps, [call("a", "send"), boundary("send", "q", "paymentRequested")], [entry("a", "message")], { messageAction: "paymentRequested" });
    expect(byStep(run(f), "a")).toMatchObject({ basisVerdict: "accepted", role: "main" });
  });
  it("R119: another action value, a non-action key, a non-boundary link or no message action is rejected", () => {
    const mk = (link: Link, messageAction?: string) =>
      flowOf(steps, [call("a", "send"), link], [entry("a", "message")], messageAction === undefined ? { message: "m" } : { messageAction });
    expect(byStep(run(mk(boundary("send", "q", "other"), "paymentRequested")), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(mk({ ...boundary("send", "q", "paymentRequested"), linkKey: { type: "socket", value: "paymentRequested" } }, "paymentRequested")), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(mk({ ...boundary("send", "q", "paymentRequested"), kind: "call" }, "paymentRequested")), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(mk(boundary("send", "q", "paymentRequested"))), "a").basisVerdict).toBe("rejected");
  });
  it("R119: a flow that starts at the worker: the entry step itself consumes the action", () => {
    const worker = (entryStep: string, locator = "action:paymentRequested", kind: NodeKind = "queue_action") =>
      byStep(run(flowOf([step("q", kind, locator), fn("handler")], [{ from: "q", to: "handler", kind: "register", evidence: [] }], [entry(entryStep, "message")], { messageAction: "paymentRequested" })), entryStep);
    expect(worker("q")).toMatchObject({ basisVerdict: "accepted", role: "main" });
    expect(worker("q", "action:refundRequested").basisVerdict).toBe("rejected");
    expect(worker("q", "socket:paymentRequested", "socket_event").basisVerdict).toBe("rejected");
    expect(worker("handler").basisVerdict).toBe("rejected");
    // A consumer further down the flow is not the entry: there the boundary link decides.
    const later = flowOf([fn("a"), step("q", "queue_action", "action:paymentRequested")], [call("a", "q")], [entry("a", "message")], { messageAction: "paymentRequested" });
    expect(byStep(run(later), "a").basisVerdict).toBe("rejected");
  });
  it("R119: a boundary link with an end outside the unique set does not count", () => {
    // q is also reached from the second entry, so it is not unique to the first.
    const f = flowOf(
      [...steps, ep("b", "GET /other")],
      [call("a", "send"), boundary("send", "q", "paymentRequested"), call("b", "q")],
      [entry("a", "message"), entry("b", "none")],
      { messageAction: "paymentRequested" },
    );
    expect(byStep(run(f), "a").basisVerdict).toBe("rejected");
  });
});

describe("verifyEntries stack (R119)", () => {
  const flow = (stackFiles: { repo: string; path: string }[]) =>
    flowOf([fn("a", "src/a.ts"), fn("b", "src/deep/b.ts")], [call("a", "b")], [entry("a", "stack")], { stackFiles });

  it("R119: a stack file equal to a node file of a step in the set is accepted, also with a leading ./", () => {
    expect(byStep(run(flow([{ repo: "app", path: "src/deep/b.ts" }])), "a").basisVerdict).toBe("accepted");
    expect(byStep(run(flow([{ repo: "app", path: "./src/deep/b.ts" }])), "a").basisVerdict).toBe("accepted");
    expect(byStep(run(flowOf([fn("a", "./src/a.ts")], [], [entry("a", "stack")], { stackFiles: [{ repo: "app", path: "src/a.ts" }] })), "a").basisVerdict).toBe("accepted");
  });
  it("R119: another repo, another path, no stack files or an empty list is rejected", () => {
    expect(byStep(run(flow([{ repo: "other", path: "src/a.ts" }])), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(flow([{ repo: "app", path: "src/c.ts" }])), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(flow([])), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(flowOf([fn("a")], [], [entry("a", "stack")], { message: "m" })), "a").basisVerdict).toBe("rejected");
  });
  it("R119: a group step has no node and never satisfies a basis", () => {
    const f: SanitizedFlow = flowOf(
      [{ ref: "g", group: { name: "grp", ownerRef: "g" } }],
      [],
      [entry("g", "stack")],
      { stackFiles: [{ repo: "app", path: "src/g.ts" }], requestPath: "/", messageAction: "x" },
    );
    expect(byStep(run(f), "g").basisVerdict).toBe("rejected");
    expect(byStep(run({ ...f, entries: [entry("g", "error_request")] }), "g").basisVerdict).toBe("rejected");
  });
});

describe("verifyEntries session_activity (R119)", () => {
  const f = flowOf([fn("a"), fn("b")], [call("a", "b")], [entry("a", "session_activity", 3)]);

  it("R119: the basis activity mapped with match to a step in the set is accepted", () => {
    expect(byStep(run(f, { activities: [matchActivity(3, 0, "b")] }), "a")).toMatchObject({ basisVerdict: "accepted", basisActivitySeq: 3, role: "main" });
    expect(byStep(run(f, { activities: [matchActivity(3, 0, "a")] }), "a").basisVerdict).toBe("accepted");
  });
  it("R119: guess, no verdict, another flow, a step outside the set or an unknown seq is rejected", () => {
    expect(byStep(run(f, { activities: [matchActivity(3, 0, "b", "guess")] }), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(f, { activities: [matchActivity(3, 0, null, null)] }), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(f, { activities: [matchActivity(3, 1, "b")] }), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(f, { activities: [matchActivity(3, 0, "zzz")] }), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(f, { activities: [matchActivity(4, 0, "b")] }), "a").basisVerdict).toBe("rejected");
    expect(byStep(run(f), "a").basisVerdict).toBe("rejected");
  });
  it("R119: an entry without a basis seq is rejected", () => {
    expect(byStep(run(flowOf([fn("a")], [], [entry("a", "session_activity")], undefined), { activities: [matchActivity(3, 0, "a")] }), "a").basisVerdict).toBe("rejected");
  });
  it("R119: the flow index selects the mappings", () => {
    expect(byStep(run(f, { flowIndex: 2, activities: [matchActivity(3, 2, "b")] }), "a").basisVerdict).toBe("accepted");
  });
});

describe("verifyEntries unique sets (R119)", () => {
  it("R119: with a single entry the set is everything it reaches, the entry included", () => {
    const f = flowOf([fn("a"), fn("b"), fn("c")], [call("a", "b"), call("b", "c")], [entry("a", "stack")], { stackFiles: [{ repo: "app", path: "src/c.ts" }] });
    expect(byStep(run(f), "a").basisVerdict).toBe("accepted");
    const own = flowOf([fn("a")], [], [entry("a", "stack")], { stackFiles: [{ repo: "app", path: "src/a.ts" }] });
    expect(byStep(run(own), "a").basisVerdict).toBe("accepted");
  });
  it("R119: a basis that points at a step both entries reach is rejected for both", () => {
    const steps = [ep("a", "GET /a"), ep("b", "GET /b"), ep("shared", "POST /pay")];
    const links = [call("a", "shared"), call("b", "shared")];
    const f = flowOf(steps, links, [entry("a", "error_request"), entry("b", "error_request")], { requestPath: "/pay" });
    const out = run(f);
    expect(out.map((e) => e.basisVerdict)).toEqual(["rejected", "rejected"]);
    expect(out.map((e) => e.role)).toEqual(["other", "other"]);
  });
  it("R119: a basis that points at the entry's own steps is accepted next to an entry sharing a tail", () => {
    const steps = [ep("a", "GET /a"), ep("b", "GET /b"), fn("shared")];
    const f = flowOf(steps, [call("a", "shared"), call("b", "shared")], [entry("a", "error_request"), entry("b", "none")], { requestPath: "/a" });
    expect(run(f).map((e) => [e.stepRef, e.basisVerdict, e.role])).toEqual([
      ["a", "accepted", "main"],
      ["b", null, "other"],
    ]);
  });
  it("R119: reachability follows the link direction only", () => {
    // a reaches b, so b's file is unique to neither entry; b does not reach a, so a's file stays unique to a.
    const f = flowOf([fn("a"), fn("b")], [call("a", "b")], [entry("a", "stack"), entry("b", "stack")], { stackFiles: [{ repo: "app", path: "src/b.ts" }] });
    expect(run(f).map((e) => [e.stepRef, e.basisVerdict])).toEqual([
      ["a", "rejected"],
      ["b", "rejected"],
    ]);
    const g = flowOf([fn("a"), fn("b")], [call("a", "b")], [entry("a", "stack"), entry("b", "stack")], { stackFiles: [{ repo: "app", path: "src/a.ts" }] });
    expect(run(g).map((e) => [e.stepRef, e.basisVerdict])).toEqual([
      ["a", "accepted"],
      ["b", "rejected"],
    ]);
  });
  it("R119: a cycle terminates", () => {
    const f = flowOf([fn("a"), fn("b")], [call("a", "b"), call("b", "a")], [entry("a", "stack")], { stackFiles: [{ repo: "app", path: "src/b.ts" }] });
    expect(byStep(run(f), "a").basisVerdict).toBe("accepted");
  });
  it("R119: two entries on the same step share their set instead of emptying each other", () => {
    const f = flowOf([fn("a")], [], [entry("a", "stack"), entry("a", "stack")], { stackFiles: [{ repo: "app", path: "src/a.ts" }] });
    expect(run(f).map((e) => e.basisVerdict)).toEqual(["accepted", "accepted"]);
  });
  it("R119: two entries on the same step that task 3 reduces to one are not rejected", async () => {
    const root = s.realDir("cfv-ent-");
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "a.ts"), "x");
    const raw = {
      title: "t",
      sessionTaskIndex: 1,
      steps: [fn("a")],
      links: [],
      entries: [entry("a", "stack"), entry("a", "stack")],
      debug: { symptom: { source: "s", errorType: "e", message: "m", stackFiles: [{ repo: "app", path: "src/a.ts" }] }, errorStep: "a", causes: [] },
    } as unknown as Flows[number];
    const res = await sanitizeFlows([raw], [], { seqs: new Set(), instructionIndexes: new Set([1]), copyRoots: new Map([["app", root]]) });
    const out = verifyEntries({ flow: res.flows[0]!, flowIndex: 0, activities: [], rejectedEntries: res.rejectedEntries });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ stepRef: "a", basisVerdict: "accepted", role: "main" });
  });
});

describe("verifyEntries roles (R119)", () => {
  const stackEntry = (steps: Step[], entries: SanitizedFlow["entries"], files: string[]) =>
    flowOf(steps, [], entries, { stackFiles: files.map((path) => ({ repo: "app", path })), requestPath: "/e" });

  it("R119: the highest priority basis among the accepted is the main path", () => {
    const f = flowOf(
      [ep("e", "GET /e"), fn("s"), fn("m")],
      [],
      [entry("s", "stack"), entry("m", "session_activity", 9), entry("e", "error_request")],
      { requestPath: "/e", stackFiles: [{ repo: "app", path: "src/s.ts" }] },
    );
    const out = run(f, { activities: [matchActivity(9, 0, "m")] });
    expect(out.map((e) => [e.stepRef, e.basisVerdict, e.role])).toEqual([
      ["s", "accepted", "other"],
      ["m", "accepted", "other"],
      ["e", "accepted", "main"],
    ]);
  });
  it("R119: priority order is error_request > message > stack > session_activity", () => {
    const boundary: Link = { from: "send", to: "q", kind: "boundary", evidence: [], linkKey: { type: "action", value: "act" } };
    const steps = [ep("e", "GET /e"), step("send", "send", "send:action:act@src/send.ts#g", "src/send.ts"), step("q", "queue_action", "action:act", "src/q.ts"), fn("s"), fn("m")];
    const symptom = { requestPath: "/e", messageAction: "act", stackFiles: [{ repo: "app", path: "src/s.ts" }] };
    const mk = (entries: SanitizedFlow["entries"]) => flowOf(steps, [boundary], entries, symptom);
    const roles = (entries: SanitizedFlow["entries"]) => run(mk(entries), { activities: [matchActivity(9, 0, "m")] }).map((e) => [e.basis, e.role]);
    // The message entry is the only one whose set holds both ends of the boundary link, so it starts from "send".
    const msg = entry("send", "message");
    expect(roles([msg, entry("s", "stack"), entry("m", "session_activity", 9)])).toEqual([["message", "main"], ["stack", "other"], ["session_activity", "other"]]);
    expect(roles([entry("s", "stack"), entry("m", "session_activity", 9)])).toEqual([["stack", "main"], ["session_activity", "other"]]);
    expect(roles([entry("m", "session_activity", 9)])).toEqual([["session_activity", "main"]]);
    expect(roles([entry("e", "error_request"), msg])).toEqual([["error_request", "main"], ["message", "other"]]);
  });
  it("R119: two accepted entries of the top rank leave no main path", () => {
    const f = stackEntry([fn("a"), fn("b")], [entry("a", "stack"), entry("b", "stack")], ["src/a.ts", "src/b.ts"]);
    expect(run(f).map((e) => [e.basisVerdict, e.role])).toEqual([["accepted", "other"], ["accepted", "other"]]);
  });
  it("R119: a tie below the top rank does not stop the top entry from being main", () => {
    const f = flowOf(
      [ep("e", "GET /e"), fn("a"), fn("b")],
      [],
      [entry("a", "stack"), entry("b", "stack"), entry("e", "error_request")],
      { requestPath: "/e", stackFiles: [{ repo: "app", path: "src/a.ts" }, { repo: "app", path: "src/b.ts" }] },
    );
    expect(run(f).map((e) => e.role)).toEqual(["other", "other", "main"]);
  });
  it("R119: a rejected entry of a higher rank does not count toward the main path", () => {
    const f = flowOf([ep("e", "GET /x"), fn("s")], [], [entry("e", "error_request"), entry("s", "stack")], { requestPath: "/e", stackFiles: [{ repo: "app", path: "src/s.ts" }] });
    expect(run(f).map((e) => [e.basisVerdict, e.role])).toEqual([["rejected", "other"], ["accepted", "main"]]);
  });
  it("R119: no accepted entry means every entry is other, and basis none is neither accepted nor rejected", () => {
    const f = flowOf([fn("a"), fn("b")], [], [entry("a", "none"), entry("b", "stack")], { stackFiles: [] });
    expect(run(f)).toEqual([
      { stepRef: "a", role: "other", basis: "none", basisActivitySeq: null, basisVerdict: null },
      { stepRef: "b", role: "other", basis: "stack", basisActivitySeq: null, basisVerdict: "rejected" },
    ]);
  });
  it("R119: an entry listed in rejectedEntries is rejected, except basis none which stays null", () => {
    const f = flowOf([fn("a"), fn("b")], [], [entry("a", "stack"), entry("b", "none")], { stackFiles: [{ repo: "app", path: "src/a.ts" }] });
    expect(run(f).map((e) => e.basisVerdict)).toEqual(["accepted", null]);
    expect(run(f, { rejected: ["a", "b"] }).map((e) => [e.basisVerdict, e.role])).toEqual([["rejected", "other"], [null, "other"]]);
    // The key carries the flow index.
    expect(run(f, { flowIndex: 1, rejected: ["a"] }).map((e) => e.basisVerdict)).toEqual(["rejected", null]);
    expect(verifyEntries({ flow: f, flowIndex: 0, activities: [], rejectedEntries: new Set([`1\0a`]) })[0]!.basisVerdict).toBe("accepted");
  });
  it("R119: a rejected top-rank entry does not make the next one tie", () => {
    const f = stackEntry([fn("a"), fn("b")], [entry("a", "stack"), entry("b", "stack")], ["src/a.ts", "src/b.ts"]);
    expect(run(f, { rejected: ["a"] }).map((e) => [e.basisVerdict, e.role])).toEqual([["rejected", "other"], ["accepted", "main"]]);
  });
});
