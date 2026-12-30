import { describe, expect, it } from "vitest";
import { EXPLAIN_JSON_SCHEMA, lengthOf, parseExplainOutput } from "../../src/shared/explainSchema";

const steps = (raw: unknown) => {
  const r = parseExplainOutput(raw);
  if (!r.ok) throw new Error(r.error);
  return r.steps;
};
const empty = { how: null, notes: [], sources: [], missing: [], leftOut: 0 };

describe("parseExplainOutput", () => {
  it("reads a whole answer", () => {
    const source = { name: "openDays.next", repo: "library", path: "src/days.ts", line: 4, text: "여기서 부른다" };
    expect(steps({ steps: [{ id: 1, how: "반납일을 정한다.", notes: [{ line: 3, text: "기간" }], sources: [source], missing: ["휴일 표"] }] })).toEqual([
      { id: 1, how: "반납일을 정한다.", notes: [{ line: 3, text: "기간" }], sources: [source], missing: ["휴일 표"], leftOut: 0 },
    ]);
  });

  it("a step with nothing to say has no text and nothing left out", () => {
    expect(steps({ steps: [{ id: 2 }, { id: 3, how: null, notes: null, sources: [], missing: [" \u200b"] }, { id: 4, how: "  \n", notes: [{ line: 1, text: "" }] }, { id: 5, how: "\u0001" }] })).toEqual([
      { id: 2, ...empty },
      { id: 3, ...empty },
      { id: 4, ...empty },
      { id: 5, ...empty },
    ]);
  });

  it("only the items of a wrong shape are left out, and they are counted", () => {
    const [a, b] = steps({
      steps: [
        { id: 1, how: 5, notes: [{ line: 0, text: "x" }, { line: 2, text: "y" }, "z"], sources: [{ name: "a", repo: "r", path: "p", line: "1", text: "t" }], missing: "없음" },
        { id: 2, how: "그대로" },
      ],
    });
    expect(a).toEqual({ id: 1, how: null, notes: [{ line: 2, text: "y" }], sources: [], missing: [], leftOut: 5 });
    expect(b).toEqual({ id: 2, ...empty, how: "그대로" });
  });

  it("a step without a number is dropped, and an answer that is no list of steps is an error", () => {
    expect(steps({ steps: [{ how: "누구?" }, null, { id: 1.5 }, { id: 0 }, { id: 1 }] })).toEqual([{ id: 1, ...empty }]);
    for (const raw of [null, "steps", {}, { steps: {} }, []]) expect(parseExplainOutput(raw)).toMatchObject({ ok: false });
  });

  it("R467: a step whose whole answer is one word of ASCII is a try of the answer's shape, and is as if it was not answered", () => {
    expect(steps({ steps: [{ id: 1, how: "x" }, { id: 2, how: " placeholder ", notes: [], missing: [""] }, { id: 3, how: "..." }] })).toEqual([]);
    const said: object[] = [{ id: 1, how: "Adds one." }, { id: 2, how: "翻日を返す。" }, { id: 3, how: "x", notes: [{ line: 2, text: "기간" }] }, { id: 4 }];
    const source = { name: "a", repo: "r", path: "p", line: 1, text: "날을 정한다" };
    said.push({ id: 5, how: "x", sources: [source] }, { id: 6, how: "x", missing: ["휴일 표"] });
    expect(steps({ steps: said }).map((s) => s.id)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("R463: a text is one line, without marks that turn its direction", () => {
    const [a] = steps({ steps: [{ id: 1, how: " 첫 줄\r\n\t둘째\u202e줄\u0007 끝 ", missing: ["가\u2028나"] }] });
    expect(a).toMatchObject({ how: "첫 줄 둘째 줄 끝", missing: ["가 나"] });
  });

  it("characters are counted as a reader sees code points, not as UTF-16", () => {
    expect([lengthOf("가나다"), lengthOf("🙂🙂"), lengthOf("")]).toEqual([3, 2, 0]);
  });

  it("the schema of the CLI has no limit that could cost a whole answer", () => {
    const text = JSON.stringify(EXPLAIN_JSON_SCHEMA);
    expect(text).not.toContain("$schema");
    expect(text).not.toMatch(/maxLength|maxItems/);
    expect(text).toContain("At most 240 characters.");
  });
});
