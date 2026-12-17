import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { FlowEdit, Hunk } from "../../src/shared/api";
import { DiffView } from "../../src/web/flow/DiffView";
import type { StepEdit } from "../../src/web/flow/edits";
import { codeLines, textOf } from "../helpers/html";
import { change, fileEdit, hunk, hunkAt } from "../helpers/sessionView";

const draw = (main: Hunk[], o: Partial<Omit<StepEdit, "main" | "edit">> & { edit?: Partial<FlowEdit> } = {}) => {
  const rest = o.rest ?? [];
  return renderToStaticMarkup(<DiffView place="src/a.ts" stepEdit={{ edit: fileEdit(0, [...main, ...rest], o.edit), causeLines: o.causeLines ?? [], main, rest }} />);
};

describe("R160: lines of a diff", () => {
  it("R160: the numbers before and after the edit, the mark as text, and the line", () => {
    const html = draw([hunkAt(10, [" a", "-old", "+new", "+more", " b"], 12)]);
    expect(codeLines(html)).toEqual([["", "10 12 a"], ["is-del", "11 - old"], ["is-add", "13 + new"], ["is-add", "14 + more"], ["", "12 15 b"]]);
    expect(textOf(html)).toMatch(/^src\/a\.ts /);
  });

  it("R160: a removed line that a cause names has the word", () => {
    expect(codeLines(draw([hunk(10, " a", "-old", "+new")], { causeLines: [11] }))).toEqual([["", "10 10 a"], ["is-del is-cause", "11 - old 원인"], ["is-add", "11 + new"]]);
  });

  it("R160: in an edit that only added lines the cause is the line that was there, by its number before the edit", () => {
    const added = hunkAt(60, [" a", "+x", "+y", " b"], 70);
    expect(codeLines(draw([added], { causeLines: [61] }))).toEqual([["", "60 70 a"], ["is-add", "71 + x"], ["is-add", "72 + y"], ["is-cause", "61 73 b 원인"]]);
  });

  it("R160: a diff is text, never markup", () => {
    const html = draw([hunk(1, "+<script>alert(1)</script>")]);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script");
  });

  it("R160: the lines scroll by keyboard and have a name", () => {
    expect(draw([change(10)])).toMatch(/<pre[^>]*tabindex="0"[^>]*aria-label="src\/a\.ts diff, 7번 줄부터"/i);
  });
});

describe("R160: what a diff leaves out", () => {
  const long = (n: number) => hunk(1, ...Array.from({ length: n }, (_, i) => `+line ${i + 1}`));

  it("R160: a part of more than 80 lines shows 80 and a button for the others", () => {
    const html = draw([long(95), change(200)]);
    expect(codeLines(html)).toHaveLength(80 + 8);
    expect(html).toContain("15줄 더 보기</button>");
    expect(html).toContain("line 80<");
    expect(html).not.toContain("line 81<");
    expect(draw([long(80)])).not.toContain("더 보기");
  });

  it("R160: the other parts of the file are folded, with their number", () => {
    const html = draw([change(10)], { rest: [change(50), change(90)] });
    const [open, folded] = html.split("<details");
    expect(codeLines(open!)).toHaveLength(8);
    expect(folded).toContain("<summary>같은 파일의 다른 수정 2곳</summary>");
    expect(codeLines(folded!)).toHaveLength(16);
    expect(draw([change(10)])).not.toContain("<details");
  });

  it("R160: lines the server left out are counted, and cut lines told", () => {
    const text = textOf(draw([change(10)], { edit: { omittedLines: 240, cutLines: true } }));
    expect(text).toContain("240줄은 보이지 않음");
    expect(text).toContain("긴 줄은 500자까지 보임");
    expect(textOf(draw([change(10)]))).not.toMatch(/보이지 않음|500자/);
  });

  it("R160: a diff without a changed line says that the edit was undone", () => {
    expect(textOf(draw([]))).toBe("src/a.ts 바뀐 줄이 없음(고쳤다가 되돌림)");
    // The cause line is in none of the parts that came: they are all folded, and the edit was not undone.
    expect(draw([], { rest: [change(10)] })).not.toContain("바뀐 줄이 없음");
  });

  it.each([
    ["other_tool", "셸 명령이나 다른 도구로 고친 파일: diff 없음"],
    ["unknown_content", "수정 전이나 뒤의 내용을 몰라 diff를 만들지 못함"],
    ["timed_out", "파일이 커서 diff를 만들지 못함"],
  ] as const)("R160: no diff (%s) has its reason", (noDiff, text) => {
    expect(textOf(draw([], { edit: { hunks: null, noDiff } }))).toBe(`src/a.ts ${text}`);
  });

  it("R160: a shell command on the file after the edit is told", () => {
    const SHELL = "이 수정 뒤에 셸 명령이 같은 파일을 다룸";
    expect(textOf(draw([change(10)], { edit: { shellMentionAfterLastEdit: true } }))).toContain(SHELL);
    expect(draw([change(10)])).not.toContain(SHELL);
  });
});
