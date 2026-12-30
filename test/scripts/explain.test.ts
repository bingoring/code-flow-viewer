import { spawn } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseArgs, runExplain, type Args } from "../../scripts/explain/main";
import { EXPLAINER_VERSION } from "../../src/server/explain/prompt";
import { holdInstance } from "../../src/server/lifecycle/instanceLock";
import { getExplainJob, listExplanations } from "../../src/server/store/explainStore";
import { edit, LIBRARY_STEPS, makeLibrary, RUN_ID } from "../helpers/explainBench";
import { installFakeClaude, readFakeAnalyzerCalls, type FakeScenario } from "../helpers/fakeClaude";
import { scratch } from "../helpers/scratch";
import { makeTestHome, type TestHome } from "../helpers/testHome";
import { waitFor } from "../helpers/wait";

// 2-14 R491: the calls of the real claude are counted: never more than was agreed on, and a kept answer costs none.

describe("parseArgs", () => {
  it.each([
    ["--data d --flow 3 --max-calls 6", { data: "d", flow: 3, mode: { kind: "call", maxCalls: 6 } }],
    ["--flow 3 --recheck --data d", { data: "d", flow: 3, mode: { kind: "recheck" } }],
    ["--data d --flow 3", null],
    ["--data d --flow 3 --recheck --max-calls 6", null],
    ["--data d --flow 3 --max-calls 0", null],
    ["--data d --flow 3 --max-calls 6x", null],
    ["--data d --flow 3 --max-calls 6 --max-calls 60", null],
    ["--flow 3 --max-calls 6", null],
    ["--data d --max-calls 6", null],
    ["--data d --flow 3 --max-calls 6 more", null],
  ])("%s", (line, args) => expect(parseArgs(line.split(" "))).toEqual(args));
});

describe("runExplain", () => {
  const s = scratch();
  let t: TestHome;
  beforeEach(() => void (t = makeTestHome()));
  afterEach(() => {
    s.cleanup();
    t.cleanup();
  });
  const GOOD = "빌린 날에 대출 기간을 더한다.";

  function setup(scenario: Partial<FakeScenario> = {}) {
    installFakeClaude(t, { name: "analyzer", ...scenario });
    const x = makeLibrary(s, t);
    const lines: string[] = [];
    const run = (mode: Args["mode"], o: { data?: string; home?: string; flow?: number; signal?: AbortSignal } = {}): Promise<number> => {
      lines.length = 0;
      const args: Args = { data: o.data ?? dirname(x.dataDir.root), flow: o.flow ?? x.flowIds[1]!, mode };
      return runExplain({ args, home: o.home ?? join(t.home, "someone"), env: t.env, print: (l) => void lines.push(l), claudeFallbacks: [], signal: o.signal });
    };
    const started = (): number => readFakeAnalyzerCalls(t).filter((c) => c.event === "start").length;
    const raw = join(x.dataDir.root, "explain-raw");
    const kept = (): string[] => (existsSync(raw) ? readdirSync(raw).sort() : []);
    const explained = (step: string) => listExplanations(x.db, x.flowIds[1]!).find((e) => e.nodeKey === x.keyOf(step));
    return { x, lines, run, started, raw, kept, explained };
  }

  it("explains the steps of the flow, keeps each answer as it came, and says what was left out and why", async () => {
    const b = setup({ explanations: { dueDate: { how: GOOD, notes: [{ line: 4, text: "`nowhere`는 없는 이름이다" }] } } });
    expect(await b.run({ kind: "call", maxCalls: 1 })).toBe(0);
    expect([b.started(), b.kept()]).toEqual([1, ["0001.json"]]);
    expect(b.explained("dueDate")).toMatchObject({ how: GOOD, notes: [] });
    const call = JSON.parse(readFileSync(join(b.raw, "0001.json"), "utf8")) as { nodeIds: number[]; outcome: { ok: boolean; structuredOutput: unknown } };
    expect(call.nodeIds).toHaveLength(6);
    expect(JSON.stringify(call.outcome.structuredOutput)).toContain("nowhere");
    expect(b.lines).toEqual(expect.arrayContaining(["설명할 단계 6개, 필요한 호출 1번(상한 1번), 모델 계정 기본, 앞서 이 폴더에서 부른 횟수 0번", "부른 횟수 1번, 끝난 상태 done", "버린 글: name 1"]));
    expect(getExplainJob(b.x.db, RUN_ID)).toMatchObject({ status: "done", completedCalls: 1, totalCalls: 1 });
  });

  it("does not begin when more calls are needed than were agreed on, or when the code is not what was analyzed", async () => {
    const b = setup();
    // Both flows have a step that the other has too; one line of 500 more makes two calls of the second.
    b.x.db.prepare("UPDATE node_observations SET line_end = 600 WHERE node_id IN (?, ?)").run(b.x.idOf("rule1"), b.x.idOf("rule2"));
    expect(await b.run({ kind: "call", maxCalls: 1 })).toBe(1);
    expect(b.lines.at(-1)).toBe("필요한 호출이 상한보다 많아 시작하지 않습니다.");
    edit(b.x.repo.library!, "src/rule3.ts");
    expect(await b.run({ kind: "call", maxCalls: 9 })).toBe(1);
    expect(b.lines.at(-1)).toContain("분석한 때와 코드가 다른 단계가 1개 있어 시작하지 않습니다");
    expect([b.started(), b.kept(), getExplainJob(b.x.db, RUN_ID)]).toEqual([0, [], null]);
  });

  it("does not try a failed call again, and counts it", async () => {
    const b = setup({ steps: { "explain-0": ["mismatch"] } });
    expect(await b.run({ kind: "call", maxCalls: 1 })).toBe(1);
    expect([b.started(), b.kept()]).toEqual([1, ["0001.json"]]);
    expect(b.lines.some((l) => l.startsWith("부른 횟수 1번, 끝난 상태 failed"))).toBe(true);
    expect(await b.run({ kind: "call", maxCalls: 1 })).toBe(0);
    expect(b.lines[0]).toContain("앞서 이 폴더에서 부른 횟수 1번");
    expect(b.kept()).toEqual(["0001.json", "0002.json"]);
  });

  it("checks the kept answers again without a call, and the newest answer on a step counts", async () => {
    const b = setup({ explanations: { dueDate: { how: "`nowhere`를 더한다." } } });
    await b.run({ kind: "call", maxCalls: 1 });
    expect(b.explained("dueDate")!.how).toBeNull();
    // As if the check had been wrong about it: the answer is there to be read again.
    const file = join(b.raw, "0001.json");
    const first = readFileSync(file, "utf8");
    writeFileSync(join(b.raw, "0002.json"), first.replace("`nowhere`를 더한다.", GOOD));
    expect(await b.run({ kind: "recheck" })).toBe(0);
    expect([b.explained("dueDate")!.how, b.started()]).toEqual([GOOD, 1]);
    expect(b.lines).toEqual(["버린 글: 없음"]);
    expect(getExplainJob(b.x.db, RUN_ID)!.completedCalls).toBe(1);
    expect(LIBRARY_STEPS.filter((n) => b.explained(n.name)).length).toBe(6);
  });

  it("leaves the answers to an earlier prompt alone", async () => {
    const b = setup({ explanations: { dueDate: { how: GOOD } } });
    await b.run({ kind: "call", maxCalls: 1 });
    const file = join(b.raw, "0001.json");
    writeFileSync(file, readFileSync(file, "utf8").replace(`"version": "${EXPLAINER_VERSION}"`, '"version": "earlier"').replace(GOOD, "앞의 지시문이 받은 글"));
    expect([await b.run({ kind: "recheck" }), b.lines]).toEqual([1, ["이 지시문으로 받아 남겨 둔 답이 없습니다."]]);
    expect(b.explained("dueDate")!.how).toBe(GOOD);
  });

  it("keeps what is stored of a step whose file is not the one that was explained, and says so", async () => {
    const b = setup({ explanations: { dueDate: { how: GOOD } } });
    await b.run({ kind: "call", maxCalls: 1 });
    edit(b.x.repo.library!, "src/due.ts");
    expect(await b.run({ kind: "recheck" })).toBe(1);
    expect(b.lines.at(-1)).toBe("단계 1개는 답을 받은 때와 코드가 달라 다시 확인하지 못했습니다. 저장된 설명은 그대로 두었습니다.");
    expect(b.explained("dueDate")!.how).toBe(GOOD);
    expect(LIBRARY_STEPS.filter((n) => b.explained(n.name)).length).toBe(6);
  });

  it.each([
    ["has changed", (repo: string) => edit(repo, "src/calendar.ts")],
    ["is gone", (repo: string) => rmSync(join(repo, "src/calendar.ts"))],
    ["is in a repo that is gone", (repo: string) => rmSync(repo, { recursive: true })],
  ])("keeps what is stored of a step when the file of other code that it shows %s", async (_, change) => {
    const how = "`saveClosedDays`가 저장한 날을 건너뛴다.";
    const b = setup({ explanations: { dueDate: { how, sources: [{ name: "saveClosedDays", repo: "desk", path: "src/calendar.ts", line: 1, text: "쉬는 날을 저장한다." }] } } });
    await b.run({ kind: "call", maxCalls: 1 });
    const before = b.explained("dueDate")!;
    expect([before.how, before.sources.length]).toEqual([how, 1]);
    change(b.x.repo.desk!);
    expect(await b.run({ kind: "recheck" })).toBe(1);
    expect(b.lines.at(-1)).toContain("단계 1개는 답을 받은 때와 코드가 달라");
    expect(b.explained("dueDate")).toEqual(before);
  });

  it("ends a second look when it is told to, and leaves what is stored", async () => {
    const b = setup({ explanations: { dueDate: { how: GOOD } } });
    await b.run({ kind: "call", maxCalls: 1 });
    const file = join(b.raw, "0001.json");
    writeFileSync(file, readFileSync(file, "utf8").replace(GOOD, "다른 글"));
    expect(await b.run({ kind: "recheck" }, { signal: AbortSignal.abort() })).toBe(1);
    expect(b.lines).toEqual(["멈췄습니다. 남겨 둔 답은 --recheck로 다시 확인할 수 있습니다."]);
    expect(b.explained("dueDate")!.how).toBe(GOOD);
  });

  it("is not in the way of itself with a record that was cut off while it was written", async () => {
    const b = setup();
    mkdirSync(b.raw);
    writeFileSync(join(b.raw, "0001.json.part"), '{ "runId"');
    expect(await b.run({ kind: "call", maxCalls: 1 })).toBe(0);
    expect(b.lines[0]).toContain("앞서 이 폴더에서 부른 횟수 0번");
    expect(b.kept()).toEqual(["0001.json"]);
  });

  it("counts a call that nothing heard the end of", async () => {
    const b = setup({ explainDelayMs: 500 });
    const running = b.run({ kind: "call", maxCalls: 1 });
    expect(await waitFor(() => b.started() === 1, 10_000, 5)).toBe(true);
    const file = join(b.raw, "0001.json");
    const during = readFileSync(file, "utf8");
    expect((JSON.parse(during) as { outcome: unknown }).outcome).toBeNull();
    await running;
    // As if the script had been killed during the call.
    writeFileSync(file, during);
    expect(await b.run({ kind: "recheck" })).toBe(1);
    b.x.db.exec("DELETE FROM node_explanations");
    await b.run({ kind: "call", maxCalls: 1 });
    expect(b.lines[0]).toContain("앞서 이 폴더에서 부른 횟수 1번");
    expect(b.kept()).toEqual(["0001.json", "0002.json"]);
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("ends the calls in progress on %s, also when it comes again and again", async (signal) => {
    const b = setup({ steps: { "explain-0": ["hang"] } });
    b.x.db.close();
    // The script takes the HOME of the fake claude for that of the user, whose data folder it refuses.
    const data = join(s.realDir("cfv-data-"), basename(b.x.dataDir.root));
    cpSync(b.x.dataDir.root, data, { recursive: true });
    const args = [join(import.meta.dirname, "../../scripts/explain.mjs"), "--data", dirname(data), "--flow", String(b.x.flowIds[1]), "--max-calls", "1"];
    const child = spawn(process.execPath, args, { env: t.env, cwd: t.home, stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    const ended = once(child, "exit");
    expect(await waitFor(() => b.started() === 1, 20_000, 20)).toBe(true);
    const again = setInterval(() => child.kill(signal), 1);
    await ended; // by one more of them when all is done: node does not listen any more while it exits
    clearInterval(again);
    expect(out).toContain("부른 횟수 1번, 끝난 상태 stopped");
    const { pid } = readFakeAnalyzerCalls(t)[0]!;
    expect(() => process.kill(pid, 0)).toThrow("ESRCH");
    expect(JSON.parse(readFileSync(join(data, "explain-raw/0001.json"), "utf8"))).toMatchObject({ outcome: { ok: false } });
  });

  it("refuses the data folder in use, one that a server holds, one without a database, and a flow that is not there", async () => {
    const b = setup();
    const call = { kind: "call", maxCalls: 9 } as const;
    expect([await b.run(call, { home: t.home }), b.lines]).toEqual([1, ["지금 쓰는 데이터 폴더에는 쓰지 않습니다. DB의 사본이 있는 폴더를 지정하세요."]]);
    // By another name of the folder, and by a link to its database.
    const REFUSED = "지금 쓰는 데이터 폴더에는 쓰지 않습니다. DB의 사본이 있는 폴더를 지정하세요.";
    const linked = s.realDir("cfv-linked-");
    mkdirSync(join(linked, basename(b.x.dataDir.root)));
    symlinkSync(b.x.dataDir.db, join(linked, basename(b.x.dataDir.root), basename(b.x.dataDir.db)));
    const otherCase = join(dirname(t.home), basename(t.home).toUpperCase());
    for (const data of [linked, ...(existsSync(otherCase) ? [otherCase] : [])]) expect([await b.run(call, { data, home: t.home }), b.lines]).toEqual([1, [REFUSED]]);
    const empty = s.dir("cfv-empty-");
    expect([await b.run(call, { data: empty }), readdirSync(empty)]).toEqual([1, []]);
    const release = holdInstance(b.x.dataDir.instanceLock)!;
    expect([await b.run(call), b.lines[0]]).toEqual([1, "이 데이터 폴더를 쓰는 서버가 켜져 있습니다. 서버를 끄고 다시 실행하세요."]);
    release();
    expect([await b.run(call, { flow: 999 }), b.lines]).toEqual([1, ["흐름 999번이 없습니다."]]);
    expect(await b.run({ kind: "recheck" })).toBe(1);
    expect(b.started()).toBe(0);
  });
});
