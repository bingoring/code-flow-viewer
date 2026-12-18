import { describe, it, expect } from "vitest";
import type { CodeSnippetResponse } from "../../src/shared/api";
import { MAX_SNIPPET_LINES } from "../../src/shared/limits";
import type { JsonOutcome } from "../../src/web/api";
import { lastLine, linesToCome, nextRange, openCode, withAnswer, type SnippetRead } from "../../src/web/flow/codeReader";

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
    expect(withAnswer([], { kind: "error" })).toEqual({ status: "failed", parts: [] });
    expect(withAnswer([part(9, 4)], { kind: "error" })).toEqual({ status: "failed", parts: [part(9, 4)] });
    expect(withAnswer([part(9, 4)], { kind: "no_session" })).toEqual({ status: "no_session", parts: [part(9, 4)] });
    expect(withAnswer([], { kind: "not_found" })).toEqual({ status: "not_in_flow", parts: [] });
  });

  it("R161: the last line is the one of the span, or that of a file that ends before it", () => {
    expect(lastLine({ from: 1, to: 900 }, [part(1, 400)])).toBe(900);
    expect(lastLine({ from: 1, to: 900 }, [part(1, 400, 850)])).toBe(850);
    expect(lastLine({ from: 1, to: 900 }, [part(1, 400, 850), gone])).toBe(850);
  });
});

describe("R161: linesToCome", () => {
  const span = { from: 1, to: 900 };
  it("R161: the lines that the next parts bring", () => {
    expect(linesToCome(span, [part(1, 400)], [3, 400, 401, 900, 901])).toEqual([401, 900]);
    expect(linesToCome(span, [part(1, 400), part(401, 400)], [401, 801])).toEqual([801]);
    expect(linesToCome(span, [part(1, 400, 850)], [850, 851])).toEqual([850]);
  });

  it("R161: none when everything or nothing is there, and none once a part is the file as it is now", () => {
    expect(linesToCome({ from: 1, to: 4 }, [part(1, 4)], [5])).toEqual([]);
    expect(linesToCome(span, [], [500])).toEqual([]);
    expect(linesToCome(span, [part(1, 400, 2000, { content: "current" })], [500])).toEqual([]);
    expect(linesToCome(span, [part(1, 400), part(401, 400, 2000, { content: "current" })], [850])).toEqual([]);
  });
});

/** A reader whose answers are given by hand. `seen` is what it handed on: the status and the first line of each part. */
function open(to = 900) {
  const asked: { from: number; to: number; answer: (a: JsonOutcome<CodeSnippetResponse>) => Promise<void> }[] = [];
  const seen: string[] = [];
  const show = ({ status, parts }: SnippetRead): string => [status, ...parts.map((p) => (p.content === "unavailable" ? p.reason : p.from))].join(" ");
  const file = { repoKey: "api", path: "src/a.ts" };
  const reader = openCode(
    ({ repoKey, path, from, to }) => {
      expect({ repoKey, path }).toEqual(file);
      return new Promise((resolve) => asked.push({ from, to, answer: async (a) => (resolve(a), void (await Promise.resolve())) }));
    },
    file,
    { from: 1, to },
    (read) => seen.push(show(read)),
  );
  return { reader, asked, seen };
}
const ok = (value: CodeSnippetResponse): JsonOutcome<CodeSnippetResponse> => ({ kind: "ok", value });

describe("R161: openCode", () => {
  it("R161: the first lines at once, then the next ones behind them", async () => {
    const { reader, asked, seen } = open();
    await asked[0]!.answer(ok(part(1, 400)));
    reader.readNext();
    await asked[1]!.answer(ok(part(401, 400)));
    reader.readNext();
    expect(asked.map(({ from, to }) => [from, to])).toEqual([[1, 400], [401, 800], [801, 900]]);
    expect(seen).toEqual(["reading", "read 1", "reading 1", "read 1 401", "reading 1 401"]);
  });

  it("R161: lines that failed are asked for again, and what was there stays", async () => {
    const { reader, asked, seen } = open();
    await asked[0]!.answer({ kind: "error" });
    reader.readNext();
    await asked[1]!.answer(ok(part(1, 400)));
    reader.readNext();
    await asked[2]!.answer({ kind: "error" });
    reader.readNext();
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
    reader.readNext();
    await asked[1]!.answer(ok(part(1, 400)));
    await asked[0]!.answer({ kind: "error" });
    expect(seen).toEqual(["reading", "reading", "read 1"]);
  });
});
