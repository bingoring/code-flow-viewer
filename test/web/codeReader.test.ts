import { describe, it, expect } from "vitest";
import type { CodeSnippetResponse } from "../../src/shared/api";
import { MAX_SNIPPET_LINES } from "../../src/shared/limits";
import type { JsonOutcome } from "../../src/web/api";
import { firstRange, lastLine, linesToCome, nextRange, openCode, rangeBefore, withAnswer, type Range, type SnippetRead } from "../../src/web/flow/codeReader";
import { FAILED_AT } from "./readFailure";

type Lines = Extract<CodeSnippetResponse, { lines: string[] }>;
/** `count` lines from `from` on, of a file of `totalLines`. */
const part = (from: number, count: number, totalLines = 2000, o: Partial<Lines> = {}): Lines => ({
  repoKey: "api", path: "src/a.ts", content: "analyzed", from, totalLines, lines: Array.from({ length: count }, (_, i) => `line ${from + i}`), cutLines: false, ...o,
});
const gone: CodeSnippetResponse = { repoKey: "api", path: "src/a.ts", content: "unavailable", reason: "missing" };

describe("R161: reading in parts", () => {
  it("R161: at most as many lines at a time as the server gives, from the first line that is missing", () => {
    expect(MAX_SNIPPET_LINES).toBe(400);
    expect(nextRange({ from: 9, to: 12 }, [])).toEqual({ from: 9, to: 12 });
    expect(nextRange({ from: 1, to: 1000 }, [])).toEqual({ from: 1, to: 400 });
    expect(nextRange({ from: 9, to: 1000 }, [part(9, 4)])).toEqual({ from: 13, to: 412 });
    expect(nextRange({ from: 9, to: 1000 }, [part(9, 4), part(13, 4)])).toEqual({ from: 17, to: 416 });
  });

  it("R161: a failure keeps what is there, and without a session it is no failure to try again", () => {
    const side = "after";
    expect(withAnswer([], { kind: "error", at: FAILED_AT }, side)).toEqual({ status: "failed", side, parts: [], failedAt: FAILED_AT });
    expect(withAnswer([part(9, 4)], { kind: "error", at: FAILED_AT }, side)).toEqual({ status: "failed", side, parts: [part(9, 4)], failedAt: FAILED_AT });
    expect(withAnswer([part(9, 4)], { kind: "no_session" }, side)).toEqual({ status: "no_session", side, parts: [part(9, 4)] });
    expect(withAnswer([], { kind: "not_found" }, side)).toEqual({ status: "not_in_flow", side, parts: [] });
  });

  it("R258: lines in front that cannot be read any more have failed: they can be asked for again, and the others stay", () => {
    const parts = [part(401, 400)];
    expect(withAnswer(parts, { kind: "ok", value: gone }, "before")).toEqual({ status: "failed", side: "before", parts, failedAt: expect.any(Number) });
    expect(withAnswer(parts, { kind: "ok", value: gone }, "after")).toEqual({ status: "read", side: "after", parts: [...parts, gone] });
  });

  it("R258: an answer goes to its side of what is there, and says which side it was about", () => {
    const parts = [part(401, 400)];
    expect(withAnswer(parts, { kind: "ok", value: part(1, 400) }, "before")).toEqual({ status: "read", side: "before", parts: [part(1, 400), part(401, 400)] });
    expect(withAnswer(parts, { kind: "ok", value: part(801, 9) }, "after")).toEqual({ status: "read", side: "after", parts: [part(401, 400), part(801, 9)] });
    expect(withAnswer(parts, { kind: "error", at: FAILED_AT }, "before")).toEqual({ status: "failed", side: "before", parts, failedAt: FAILED_AT });
  });

  it("R161: the last line is the one of the span, or that of a file that ends before it", () => {
    expect(lastLine({ from: 1, to: 900 }, [part(1, 400)])).toBe(900);
    expect(lastLine({ from: 1, to: 900 }, [part(1, 400, 850)])).toBe(850);
    expect(lastLine({ from: 1, to: 900 }, [part(1, 400, 850), gone])).toBe(850);
  });
});

describe("R258: where a whole file is read", () => {
  const whole: Range = { from: 1, to: Infinity };

  it("R258: from line 1 when the end of the step comes with the first 400 lines", () => {
    expect(firstRange(whole, { from: 380, to: 400 })).toEqual({ from: 1, to: 400 });
    expect(firstRange({ from: 9, to: 21 }, { from: 10, to: 20 })).toEqual({ from: 9, to: 21 });
  });

  it("R258: else from 20 lines in front of the step, also when the step itself has more than 400", () => {
    expect(firstRange(whole, { from: 380, to: 401 })).toEqual({ from: 360, to: 759 });
    expect(firstRange(whole, { from: 5, to: 900 })).toEqual({ from: 1, to: 400 });
    expect(firstRange({ from: 99, to: 901 }, { from: 100, to: 900 })).toEqual({ from: 99, to: 498 });
  });

  it("R258: in front of what is there at most 400 lines at a time, down to the first line of the span", () => {
    expect(rangeBefore(whole, [part(980, 400)])).toEqual({ from: 580, to: 979 });
    expect(rangeBefore(whole, [part(180, 400), part(580, 400)])).toEqual({ from: 1, to: 179 });
    expect(rangeBefore(whole, [part(1, 400)])).toBeNull();
    expect(rangeBefore({ from: 9, to: 21 }, [part(9, 13)])).toBeNull();
    expect(rangeBefore(whole, [])).toBeNull();
    expect(rangeBefore(whole, [gone])).toBeNull();
  });

  it("R258: a step that is behind the end of the file leaves the lines the file has", () => {
    expect(rangeBefore(whole, [part(980, 0, 500)])).toEqual({ from: 101, to: 500 });
    expect(rangeBefore(whole, [part(980, 0, 0)])).toBeNull();
  });

  it("R258: the last line of a whole file is that of the file", () => {
    expect(lastLine(whole, [part(1, 400, 850)])).toBe(850);
    expect(nextRange(whole, [part(1, 400, 850)])).toEqual({ from: 401, to: 800 });
  });
});

describe("R161: linesToCome", () => {
  const span = { from: 1, to: 900 };
  it("R161: the lines that the next parts bring", () => {
    expect(linesToCome(span, [part(1, 400)], [3, 400, 401, 900, 901], "after")).toEqual([401, 900]);
    expect(linesToCome(span, [part(1, 400), part(401, 400)], [401, 801], "after")).toEqual([801]);
    expect(linesToCome(span, [part(1, 400, 850)], [850, 851], "after")).toEqual([850]);
  });

  it("R161: none when everything or nothing is there, and none once a part is the file as it is now", () => {
    expect(linesToCome({ from: 1, to: 4 }, [part(1, 4)], [5], "after")).toEqual([]);
    expect(linesToCome(span, [], [500], "after")).toEqual([]);
    expect(linesToCome(span, [part(1, 400, 2000, { content: "current" })], [500], "after")).toEqual([]);
    expect(linesToCome(span, [part(1, 400), part(401, 400, 2000, { content: "current" })], [850], "after")).toEqual([]);
  });
});

describe("R258: linesToCome in front", () => {
  it("R258: the lines in front of those that are there", () => {
    expect(linesToCome({ from: 1, to: 2000 }, [part(401, 400)], [3, 400, 401, 900], "before")).toEqual([3, 400]);
    expect(linesToCome({ from: 1, to: 2000 }, [part(1, 400)], [3], "before")).toEqual([]);
    expect(linesToCome({ from: 1, to: 2000 }, [part(401, 400, 2000, { content: "current" })], [3], "before")).toEqual([]);
    expect(linesToCome({ from: 1, to: 2000 }, [], [3], "before")).toEqual([]);
  });
});

/** A reader whose answers are given by hand. `seen` is what it handed on: the status and the first line of each part. */
function open(to = 900, range: Range = { from: 1, to }) {
  const asked: { from: number; to: number; answer: (a: JsonOutcome<CodeSnippetResponse>) => Promise<void> }[] = [];
  const seen: string[] = [];
  const show = ({ status, side, parts }: SnippetRead): string => [side === "before" ? `${status} before` : status, ...parts.map((p) => (p.content === "unavailable" ? p.reason : p.from))].join(" ");
  const file = { repoKey: "api", path: "src/a.ts" };
  const reader = openCode(
    ({ repoKey, path, from, to }) => {
      expect({ repoKey, path }).toEqual(file);
      return new Promise((resolve) => asked.push({ from, to, answer: async (a) => (resolve(a), void (await Promise.resolve())) }));
    },
    file,
    { span: { from: 1, to }, range },
    (read) => seen.push(show(read)),
  );
  return { reader, asked, seen };
}
const ok = (value: CodeSnippetResponse): JsonOutcome<CodeSnippetResponse> => ({ kind: "ok", value });

describe("R161: openCode", () => {
  it("R161: the first lines at once, then the next ones behind them", async () => {
    const { reader, asked, seen } = open();
    await asked[0]!.answer(ok(part(1, 400)));
    reader.readMore("after");
    await asked[1]!.answer(ok(part(401, 400)));
    reader.readMore("after");
    expect(asked.map(({ from, to }) => [from, to])).toEqual([[1, 400], [401, 800], [801, 900]]);
    expect(seen).toEqual(["reading", "read 1", "reading 1", "read 1 401", "reading 1 401"]);
  });

  it("R161: lines that failed are asked for again, and what was there stays", async () => {
    const { reader, asked, seen } = open();
    await asked[0]!.answer({ kind: "error", at: FAILED_AT });
    reader.readMore("after");
    await asked[1]!.answer(ok(part(1, 400)));
    reader.readMore("after");
    await asked[2]!.answer({ kind: "error", at: FAILED_AT });
    reader.readMore("after");
    expect(asked.map(({ from }) => from)).toEqual([1, 1, 401, 401]);
    expect(seen).toEqual(["reading", "failed", "reading", "read 1", "reading 1", "failed 1", "reading 1"]);
  });

  it("R161: an answer that comes after the close is dropped", async () => {
    const { reader, asked, seen } = open();
    reader.close();
    await asked[0]!.answer(ok(part(1, 400)));
    expect(seen).toEqual(["reading"]);
  });

  it("R161: of two requests only the newest counts, whichever answer comes first", async () => {
    const { reader, asked, seen } = open();
    reader.readMore("after");
    await asked[1]!.answer(ok(part(1, 400)));
    await asked[0]!.answer({ kind: "error", at: FAILED_AT });
    expect(seen).toEqual(["reading", "reading", "read 1"]);
  });

  it("R258: a step far down is read from 20 lines in front of it, and then both ways", async () => {
    const { reader, asked, seen } = open(2000, { from: 1000, to: 1010 });
    await asked[0]!.answer(ok(part(980, 400)));
    reader.readMore("before");
    await asked[1]!.answer(ok(part(580, 400)));
    reader.readMore("after");
    await asked[2]!.answer({ kind: "error", at: FAILED_AT });
    reader.readMore("before");
    expect(asked.map(({ from, to }) => [from, to])).toEqual([[980, 1379], [580, 979], [1380, 1779], [180, 579]]);
    expect(seen).toEqual(["reading", "read 980", "reading before 980", "read before 580 980", "reading 580 980", "failed 580 980", "reading before 580 980"]);
  });

  it("R258: the other side can be asked for while one is read; then only that counts", async () => {
    const { reader, asked, seen } = open(2000, { from: 1000, to: 1010 });
    await asked[0]!.answer(ok(part(980, 400)));
    reader.readMore("before");
    reader.readMore("after");
    await asked[1]!.answer(ok(part(580, 400)));
    await asked[2]!.answer(ok(part(1380, 400)));
    expect(seen.at(-1)).toBe("read 980 1380");
  });

  it("R258: nothing is asked for in front of the first line", async () => {
    const { reader, asked, seen } = open();
    await asked[0]!.answer(ok(part(1, 400)));
    reader.readMore("before");
    expect(asked).toHaveLength(1);
    expect(seen).toEqual(["reading", "read 1"]);
  });
});
