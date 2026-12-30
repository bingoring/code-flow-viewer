import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkStep, filesOnDisk } from "../../../src/server/explain/check";
import type { CodeStep, KnownFile } from "../../../src/server/store/explainStore";
import { blobSha1OfBytes, CodeReader } from "../../../src/server/verify/codeReader";
import type { SourceAnswer, StepAnswer } from "../../../src/shared/explainSchema";
import { scratch } from "../../helpers/scratch";

const s = scratch();
afterEach(() => s.cleanup());

// A made-up library: the day a book is due.
const FILES: Record<string, Record<string, string[]>> = {
  library: {
    "src/due.ts": [
      `import { openDays } from "./days";`,
      ``,
      `export function dueDate(from: Date, holds: Hold[]): Date {`,
      `  const holdCounts = new Map<string, number>();`,
      ``,
      `  for (const h of holds) holdCounts.set(h.book, 1);`,
      `  return openDays.next(addDays(from, LOAN_DAYS));`,
      `}`,
      `export const other = 1;`,
    ],
    "src/days.ts": [`export const openDays = {`, `  next(day: Date): Date {`, `    return isClosed(day) ? skip(day) : day;`, `  },`, `};`, `const nextDay = 1;`],
  },
  desk: {
    "src/calendar.ts": [`export async function saveClosedDays(days: string[]) {`, `  await cache.set("closed-days", days);`, `}`],
    "src/routes.ts": [`router.post("/loans/due$", listDue);`, `router.post("/loans/dueSoon", listSoon);`, `loans.due$.subscribe(show);`],
    "src/days.py": [`def next_open_day(day, closed_days):`, `    while day in closed_days:`, `        day = add_one(day)`, ``, `    return day`, ``, `def is_late(day):`, `    return day < today()`],
    "src/days.go": [`func NextOpenDay(`, `\tday Day,`, `) Day {`, `\treturn skip(day)`, `}`, ``, `var first = open(1)`],
    "src/Days.swift": [`class Days {`, `  @Published var closed: [Day] = []`, `  func purge() {`, `    deleteAll()`, `  }`, `}`],
  },
};

/** `known`: files that the run has read, by the names it has for them. */
function library(known: KnownFile[] = []) {
  const dir = s.realDir("explain-check-");
  for (const [repo, files] of Object.entries(FILES))
    for (const [path, lines] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, repo, path)), { recursive: true });
      writeFileSync(join(dir, repo, path), `${lines.join("\n")}\n`);
    }
  const repos = Object.keys(FILES).map((repoKey) => ({ repoKey, copyPath: join(dir, repoKey) }));
  const step: CodeStep = {
    nodeId: 7,
    kind: "function",
    name: "dueDate",
    role: null,
    repoKey: "library",
    path: "src/due.ts",
    lineStart: 3,
    lineEnd: 8,
    blobSha1: hashOf("library", "src/due.ts"),
  };
  const check = async (answer: Partial<StepAnswer>, more: Partial<CodeStep> = {}) =>
    checkStep(
      { ...step, ...more },
      { id: 1, how: null, notes: [], sources: [], missing: [], leftOut: 0, ...answer },
      { repos, reader: new CodeReader(new Map(repos.map((r) => [r.repoKey, r.copyPath]))), known: await filesOnDisk(known, repos) },
    );
  return { dir, check };
}
const hashOf = (repo: string, path: string): string => blobSha1OfBytes(Buffer.from(`${FILES[repo]![path]!.join("\n")}\n`));
const read = (path: string, blobSha1: string | null = "0".repeat(40)): KnownFile => ({ repoKey: "library", path, blobSha1 });
const next = (more: Partial<SourceAnswer> = {}): SourceAnswer => ({ name: "openDays.next", repo: "library", path: "src/days.ts", line: 2, text: "쉬는 날이면 미룬다", ...more });

describe("checkStep", () => {
  it("keeps an explanation whose names, lines and places are in the code", async () => {
    const answer = {
      how: "빌린 날에 `LOAN_DAYS`를 더하고 `openDays.next`로 쉬는 날을 건너뛴다.",
      notes: [
        { line: 7, text: "`skip`은 다음 여는 날을 찾는다" }, // a name of the other code
        { line: 4, text: "`holdCounts`는 책마다 예약한 사람 수다" },
      ],
      sources: [next(), { name: "saveClosedDays()", repo: "desk", path: "./src/calendar.ts", line: 1, text: "`openDays`가 읽는 날을 저장한다" }],
      missing: ["`LOAN_RULES`를 정하는 곳"], // what was not found is not in the code
    };
    const r = await library().check(answer);
    expect(r).toEqual({
      nodeId: 7,
      explanation: {
        how: answer.how,
        notes: [answer.notes[1], answer.notes[0]],
        sources: [
          { name: "openDays.next", text: "쉬는 날이면 미룬다", repoKey: "library", path: "src/days.ts", line: 2, lineEnd: 4 },
          { name: "saveClosedDays()", text: "`openDays`가 읽는 날을 저장한다", repoKey: "desk", path: "src/calendar.ts", line: 1, lineEnd: 3 },
        ],
        missing: answer.missing,
      },
      dropped: 0,
      sourceFiles: [
        { repoKey: "library", path: "src/days.ts", state: "ok", blobSha1: hashOf("library", "src/days.ts") },
        { repoKey: "desk", path: "src/calendar.ts", state: "ok", blobSha1: hashOf("desk", "src/calendar.ts") },
      ],
    });
  });

  it("an empty answer stays empty, and what had a wrong shape is counted", async () => {
    expect(await library().check({ leftOut: 2 })).toEqual({ nodeId: 7, explanation: { how: null, notes: [], sources: [], missing: [] }, dropped: 2, sourceFiles: [] });
  });

  it("R459: an answer on a file that has changed since the run says nothing", async () => {
    const { dir, check } = library();
    expect(await check({ how: "x" }, { blobSha1: "0".repeat(40) })).toBeNull();
    writeFileSync(join(dir, "library/src/due.ts"), "changed\n");
    expect(await check({ how: "x" })).toBeNull();
    expect(await check({ how: "x" }, { path: "src/gone.ts" })).toBeNull();
  });

  describe("R460: a place away from the step", () => {
    it.each<[string, Partial<SourceAnswer>]>([
      ["a repo that was not read", { repo: "archive" }],
      ["a file that is not there", { path: "src/none.ts" }],
      ["a path out of the copy", { path: "../desk/src/calendar.ts", name: "saveClosedDays", line: 1 }],
      ["an absolute path", { path: "/etc/hosts" }],
      ["a line that is not there", { line: 99 }],
      ["a line without the name", { line: 3 }],
      ["a line where the name is a part of another word", { line: 6 }],
      ["a line of the step itself", { path: "src/due.ts", line: 7 }],
    ])("%s is dropped", async (_, more) => {
      expect(await library().check({ sources: [next(more)] })).toMatchObject({ explanation: { sources: [] }, dropped: 1, sourceFiles: [] });
    });

    it("a link out of the copy is dropped", async () => {
      const { dir, check } = library();
      symlinkSync(join(dir, "desk/src/calendar.ts"), join(dir, "library/src/link.ts"));
      expect(await check({ sources: [next({ path: "src/link.ts", name: "saveClosedDays", line: 1 })] })).toMatchObject({ explanation: { sources: [] }, dropped: 1 });
    });

    // The app reads only some languages. In a file of another one the lines that are indented more belong to the first:
    // that is good enough to look for a name in, but no end to show.
    it.each<[string, Partial<SourceAnswer>, string]>([
      ["a function of Python", { path: "src/days.py", name: "next_open_day", line: 1 }, "`add_one`"],
      ["a function of Go whose head has several lines", { path: "src/days.go", name: "NextOpenDay", line: 1 }, "`skip(day)`"],
      ["a line in a function", { path: "src/days.py", name: "add_one", line: 3 }, "`add_one`"],
    ])("R461: a text can name what is in %s", async (_, at, named) => {
      const r = await library().check({ sources: [next({ repo: "desk", text: `${named}로 하루를 더한다`, ...at })] });
      expect(r).toMatchObject({ explanation: { sources: [{ ...at, lineEnd: null }] }, dropped: 0 });
    });

    it.each<[string, Partial<SourceAnswer>]>([
      ["a function of Python", { path: "src/days.py", name: "next_open_day", line: 1, text: "`today()`와 견준다" }],
      ["a variable of Swift that begins like a decorator", { path: "src/Days.swift", name: "closed", line: 2, text: "`deleteAll`이 비운다" }],
    ])("R461: a name behind the end of %s is not in its code", async (_, at) => {
      const r = await library().check({ sources: [next({ repo: "desk", ...at })] });
      expect(r).toMatchObject({ explanation: { sources: [] }, dropped: 1 });
    });

    it("the same place counts once, and a repo can be named by its folder", async () => {
      const { dir, check } = library();
      const r = await check({ sources: [next(), next({ repo: join(dir, "library"), path: "./src//days.ts", text: "또" })] });
      expect(r).toMatchObject({ explanation: { sources: [{ text: "쉬는 날이면 미룬다" }] }, dropped: 1 });
    });

    it("a line of the same file outside the step is another place", async () => {
      const r = await library().check({ sources: [next({ name: "other", path: "src/due.ts", line: 9 })] });
      expect(r!.explanation.sources).toMatchObject([{ path: "src/due.ts", line: 9, lineEnd: 9 }]);
      const stored = await library().check({ sources: [next({ name: "cache.set", repo: "desk", path: "src/calendar.ts", line: 2 })] });
      expect(stored!.explanation.sources).toMatchObject([{ line: 2, lineEnd: null }]); // a call in a function begins nothing
    });

    it("a file the run read with other content is dropped", async () => {
      const kept = await library([read("src/days.ts", hashOf("library", "src/days.ts"))]).check({ sources: [next()] });
      expect(kept!.explanation.sources).toHaveLength(1);
      for (const hash of ["0".repeat(40), null]) expect(await library([read("src/days.ts", hash)]).check({ sources: [next()] })).toMatchObject({ explanation: { sources: [] }, dropped: 1 });
    });

    it.each(["next", "openDays.next()", "openDays.next(day)", "OpenDays#next", "openDays?.next"])("the last part of %s is looked for", async (name) => {
      expect((await library().check({ sources: [next({ name })] }))!.explanation.sources).toHaveLength(1);
    });

    it("a path stands in its line though a sign of the route's pattern follows it, not when a word goes on", async () => {
      const at = async (name: string, line: number) => (await library().check({ sources: [next({ name, repo: "desk", path: "src/routes.ts", line })] }))!.explanation.sources.length;
      expect(await at("/loans/due", 1)).toBe(1);
      expect(await at("/loans/due$", 1)).toBe(1);
      expect(await at("/loans/due", 2)).toBe(0);
      expect(await at("/desk/loans/due", 1)).toBe(0);
      expect(await at("loans.due", 3)).toBe(0); // `due$` is another name than `due`
    });

    // The file system here may tell `SRC` from `src`; the path is then of no file, and the item goes all the same.
    it("one file has one name: another case or a link of it is the same place, the step's own lines and the file the run read", async () => {
      const own = { name: "holdCounts", line: 4 };
      for (const path of ["SRC/due.ts", "src/Due.ts", "src/linked.ts"]) {
        const l = library();
        symlinkSync("due.ts", join(l.dir, "library", "src/linked.ts"));
        expect(await l.check({ sources: [next({ ...own, path })] })).toMatchObject({ explanation: { sources: [] }, dropped: 1 });
      }
      const twice = await library().check({ sources: [next(), next({ path: "src/DAYS.ts" })] });
      expect(twice).toMatchObject({ explanation: { sources: [{ path: "src/days.ts" }] }, dropped: 1, sourceFiles: [{ path: "src/days.ts" }] });
      expect(await library([read("src/days.ts")]).check({ sources: [next({ path: "src/DAYS.ts" })] })).toMatchObject({ explanation: { sources: [] }, sourceFiles: [] });
      expect(await library().check({ sources: [next()] })).toMatchObject({ dropped: 0 });
    });

    it("a file that the run knows by the name of a link keeps that name, whichever of its names the answer has", async () => {
      const withLink = (known: KnownFile[]) => {
        const l = library(known);
        symlinkSync("days.ts", join(l.dir, "library", "src/again.ts"));
        return l;
      };
      const same = hashOf("library", "src/days.ts");
      for (const path of ["src/again.ts", "src/days.ts"]) {
        expect(await withLink([read("src/again.ts", same)]).check({ sources: [next({ path })] })).toMatchObject({ explanation: { sources: [{ path: "src/again.ts" }] }, sourceFiles: [{ path: "src/again.ts" }] });
        expect(await withLink([read("src/again.ts", same), read("src/days.ts", same)]).check({ sources: [next({ path })] })).toMatchObject({ explanation: { sources: [{ path }] } });
        expect(await withLink([read("src/again.ts")]).check({ sources: [next({ path })] })).toMatchObject({ explanation: { sources: [] }, dropped: 1 });
        for (const known of [[read("src/again.ts"), read("src/days.ts", same)], [read("src/again.ts", same), read("src/days.ts")]])
          expect(await withLink(known).check({ sources: [next({ path })] })).toMatchObject({ explanation: { sources: [] }, dropped: 1 });
      }
    });

    it("many items in one large file take no longer than reading it once", async () => {
      const l = library();
      writeFileSync(join(l.dir, "library", "src/large.ts"), `${"const  a  =  1;\n".repeat(150_000)}export const last = 1;\n`);
      const msFor = async (length: number): Promise<number> => {
        const began = performance.now();
        const r = await l.check({ sources: Array.from({ length }, (_, i) => next({ name: "a", path: "src/large.ts", line: i + 1 })) });
        expect(r!.dropped).toBe(Math.max(0, length - 6));
        return performance.now() - began;
      };
      await msFor(1);
      const one = await msFor(1);
      const many = await msFor(400);
      expect(many).toBeLessThan(one * 20);
    });

    it("a name of several words is what the line says, and a long one is none", async () => {
      const sources = async (name: string) => (await library().check({ sources: [next({ name })] }))!.explanation.sources.length;
      expect(await sources("next(day: Date): Date")).toBe(1);
      expect(await sources("books are refunded twice by next")).toBe(0);
      expect([await sources(`${"a.".repeat(98)}next`), await sources(`${"a.".repeat(99)}next`)]).toEqual([1, 0]);
      const began = Date.now();
      expect(await sources(`${"a".repeat(200_000)}!`)).toBe(0);
      expect(Date.now() - began).toBeLessThan(2000);
    });

    it("a name that does not end in a word is looked for as it is", async () => {
      const at = { repo: "desk", path: "src/calendar.ts", line: 2 };
      const r = await library().check({ sources: [next({ ...at, name: `cache.set("closed-days"` }), next({ ...at, name: `cache["closed-days"]` })] });
      expect(r).toMatchObject({ explanation: { sources: [{ line: 2 }] }, dropped: 1 });
    });
  });

  describe("R461: a name between backticks", () => {
    it.each([
      ["a name that is not in the code", "`loanPolicy`를 본다"],
      ["a backtick without its other", "`holdCounts를 본다"],
      ["nothing between the backticks", "``를 본다"],
      ["only an ellipsis", "`…`를 본다"],
      ["a shortened name with a part that is not there", "`openDays…closed`를 본다"],
      ["a name over two lines", "`Map<string, number>(); for`를 본다"],
      ["code outside the step", "`import`를 본다"],
    ])("%s costs the text", async (_, text) => {
      const r = await library().check({ how: text, notes: [{ line: 4, text }], sources: [next({ text })] });
      expect(r).toMatchObject({ explanation: { how: null, notes: [], sources: [] }, dropped: 3 });
    });

    it.each(["`openDays.next(…)`", "`new Map<…>()`", "`addDays(from, ...)`", "`for (const h of holds)`", "값 14와 June"])("%s is kept", async (text) => {
      expect(await library().check({ how: text })).toMatchObject({ explanation: { how: text }, dropped: 0 });
    });

    it("the name of other code is code itself only with words that are in the code", async () => {
      const check = (name: string, how: string) => library().check({ how, sources: [next({ name })] });
      // `openDays` is in the file of the source, `dueDate` in the step.
      for (const name of ["OpenDays.next", "refundTwice.next"]) expect(await check(name, `\`${name}\`를 본다`)).toMatchObject({ explanation: { how: null, sources: [{ name }] }, dropped: 1 });
      for (const name of ["openDays?.next", "dueDate.next", "openDays.next(day)"]) expect(await check(name, `\`${name}\`를 본다`)).toMatchObject({ dropped: 0 });
    });

    it("a name of other code counts only while that code is shown", async () => {
      const how = "`saveClosedDays`가 저장한 날을 본다";
      const source = { name: "saveClosedDays", repo: "desk", path: "src/calendar.ts", line: 1, text: "저장한다" };
      expect(await library().check({ how, sources: [source] })).toMatchObject({ explanation: { how }, dropped: 0 });
      // The source goes for its own text, and with it the only place that has the name.
      expect(await library().check({ how, sources: [{ ...source, text: "`nowhere`" }] })).toMatchObject({ explanation: { how: null, sources: [] }, dropped: 2 });
    });
  });

  it("R462: a note is on a line of the step that has code, one for each line", async () => {
    const notes = [2, 9, 5, 4, 4, 3, 8].map((line, i) => ({ line, text: `글 ${i}` }));
    const r = await library().check({ notes });
    expect(r!.explanation.notes).toEqual([
      { line: 3, text: "글 5" },
      { line: 4, text: "글 3" },
      { line: 8, text: "글 6" },
    ]);
    expect(r!.dropped).toBe(4);
  });

  it("R463: a text over its limit goes whole, and one at the limit stays", async () => {
    const at = (n: number): string => "가".repeat(n);
    const kept = await library().check({ how: at(240), notes: [{ line: 4, text: at(120) }], sources: [next({ text: at(120) })], missing: [at(60)] });
    expect(kept).toMatchObject({ explanation: { how: at(240), notes: [{ line: 4 }], sources: [{ line: 2 }], missing: [at(60)] }, dropped: 0 });
    const over = await library().check({ how: at(241), notes: [{ line: 4, text: at(121) }], sources: [next({ text: at(121) })], missing: [at(61)] });
    expect(over).toMatchObject({ explanation: { how: null, notes: [], sources: [], missing: [] }, dropped: 4 });
  });

  it("R463: what is over the number goes from the end, after the wrong ones are gone", async () => {
    const long = Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`);
    FILES.library!["src/long.ts"] = long;
    const { check } = library();
    const whole = { path: "src/long.ts", lineStart: 1, lineEnd: 20, blobSha1: hashOf("library", "src/long.ts") };
    delete FILES.library!["src/long.ts"];
    const wrong = { line: 1, text: "`nowhere`" };
    const notes = Array.from({ length: 13 }, (_, i) => ({ line: 20 - i, text: "글" }));
    const missing = ["가".repeat(61), "1", "2", "3", "4", "5"];
    const days = FILES.library!["src/days.ts"]!;
    const places = [...days.entries()].flatMap(([i, l]) => (/\w/.test(l) ? [next({ line: i + 1, name: /\w+/.exec(l.replace(/^\W*(?:export |const |return )*/, ""))![0], text: "글" })] : []));
    const r = await check({ notes: [wrong, ...notes], missing, sources: [next({ line: 99 }), ...places, next({ repo: "desk", path: "src/calendar.ts", line: 1, name: "saveClosedDays" }), next({ repo: "desk", path: "src/calendar.ts", line: 2, name: "cache" }), next({ path: "src/due.ts", line: 4, name: "holdCounts" })] }, whole);
    expect(r!.explanation.notes.map((n) => n.line)).toEqual(Array.from({ length: 12 }, (_, i) => i + 9));
    expect(r!.explanation.missing).toEqual(["1", "2", "3", "4"]);
    expect(r!.explanation.sources).toHaveLength(6);
    expect(r!.dropped).toBe(2 + 2 + 1 + (places.length + 3 - 6));
  });
});
