import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { FlowEdit, Hunk } from "../../src/shared/api";
import { DiffView, openLines } from "../../src/web/flow/DiffView";
import type { StepEdit } from "../../src/web/flow/edits";
import type { CodeMark } from "../../src/web/flow/lineMarks";
import { codeLines, textOf } from "../helpers/html";
import { change, fileEdit, hunk, hunkAt } from "../helpers/sessionView";
import { buttons } from "./drawPanel";

const draw = (main: Hunk[], o: Partial<Omit<StepEdit, "main" | "edit">> & { edit?: Partial<FlowEdit>; after?: CodeMark[] } = {}) => {
  const { rest = [], causeLines = [], changeHidden = false } = o;
  const before = causeLines.map((line): CodeMark => ({ kind: "cause", line, name: "비교 오류", confirmed: true }));
  return renderToStaticMarkup(<DiffView place="src/a.ts" stepEdit={{ edit: fileEdit(0, [...main, ...rest], o.edit), causeLines, main, rest, changeHidden }} marks={{ before, after: o.after ?? [] }} onNext={() => {}} />);
};

describe("R160: lines of a diff", () => {
  it("R160: the numbers before and after the edit, the mark as text, and the line", () => {
    const html = draw([hunkAt(10, [" a", "-old", "+new", "+more", " b"], 12)]);
    expect(codeLines(html)).toEqual([["", "10 12 a"], ["is-del", "11 - old"], ["is-add", "13 + new"], ["is-add", "14 + more"], ["", "12 15 b"]]);
    expect(textOf(html)).toMatch(/^src\/a\.ts /);
  });

  it("R160: a removed line that a cause names has the word", () => {
    expect(codeLines(draw([hunk(10, " a", "-old", "+new")], { causeLines: [11] }))).toEqual([["", "10 10 a"], ["is-del is-cause", "11 - old 원인 비교 오류"], ["is-add", "11 + new"]]);
  });

  it("R160: in an edit that only added lines the cause is the line that was there, by its number before the edit", () => {
    const added = hunkAt(60, [" a", "+x", "+y", " b"], 70);
    expect(codeLines(draw([added], { causeLines: [61] }))).toEqual([["", "60 70 a"], ["is-add", "71 + x"], ["is-add", "72 + y"], ["is-cause", "61 73 b 원인 비교 오류"]]);
  });

  it("R160: a diff is text, never markup", () => {
    const html = draw([hunk(1, "+<script>alert(1)</script>")]);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script");
  });

  it("R160: the lines scroll by keyboard and have a name with the side its number is from", () => {
    expect(draw([change(10)])).toMatch(/<pre[^>]*tabindex="0"[^>]*aria-label="src\/a\.ts diff, 수정 전 7번 줄부터"/i);
    // An added line has only a number after the edit.
    expect(draw([hunkAt(60, ["+x", " a"], 70)])).toContain('aria-label="src/a.ts diff, 수정 뒤 70번 줄부터"');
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
    expect(html).not.toContain("앞의");
  });

  const kept = (n: number, start = 1) => hunk(start, ...Array.from({ length: n }, (_, i) => ` line ${start + i}`));
  const hidden = (lines: string) => `원인 줄(수정 전 ${lines} 줄)은 지금 보이지 않는 줄에 있음`;

  it("R160: a cause behind the first 80 lines is among the 80 that are shown, with a button for each side", () => {
    const html = draw([kept(200)], { causeLines: [101] });
    const lines = codeLines(html);
    expect([lines[0]![1], lines[20], lines.at(-1)![1]]).toEqual(["81 81 line 81", ["is-cause", "101 101 line 101 원인 비교 오류"], "160 160 line 160"]);
    expect(buttons(html)).toEqual(["앞의 80줄 보기", "40줄 더 보기"]);
    expect(html.indexOf("앞의 80줄")).toBeLessThan(html.indexOf("<pre"));
    expect(html).toContain('aria-label="src/a.ts diff, 수정 전 81번 줄부터"');
    expect(html).not.toContain("보이지 않는");
  });

  it("R160: the cause lines that stay hidden are told beside the button that shows them", () => {
    expect(textOf(draw([kept(400)], { causeLines: [10, 300] }))).toMatch(/320줄 더 보기 원인 줄\(수정 전 300번 줄\)은 지금 보이지 않는 줄에 있음$/);
    expect(textOf(draw([kept(400)], { causeLines: [10, 300, 350] }))).toContain(`320줄 더 보기 ${hidden("300번, 350번")}`);
    expect(textOf(draw([kept(400), kept(5, 900)], { causeLines: [902] }))).not.toContain("보이지 않는");
  });

  it("R160: a cause line that the server left out is told where the left out lines are counted", () => {
    const text = textOf(draw([kept(5, 10)], { causeLines: [12, 700], edit: { omittedLines: 240 } }));
    expect(text).toContain(`240줄은 보이지 않음 ${hidden("700번")}`);
    expect(text.match(/원인 줄\(/g)).toHaveLength(1);
    // It is looked for in the folded parts too.
    expect(textOf(draw([kept(5, 10)], { rest: [kept(5, 700)], causeLines: [700], edit: { omittedLines: 240 } }))).not.toContain(hidden("700번"));
  });

  it("R160: a change of the step that the server left out is told below the number of those lines, before the cause lines", () => {
    const CHANGE = "이 단계에서 바뀐 줄은 지금 보이지 않는 줄에 있음";
    const edit = { omittedLines: 200 };
    expect(textOf(draw([], { rest: [kept(5, 10)], changeHidden: true, edit }))).toMatch(new RegExp(`200줄은 보이지 않음 ${CHANGE}$`));
    expect(textOf(draw([kept(5, 10)], { changeHidden: true, causeLines: [12, 700], edit }))).toContain(`200줄은 보이지 않음 ${CHANGE} ${hidden("700번")}`);
    expect(textOf(draw([kept(5, 10)], { edit }))).not.toContain(CHANGE);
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

describe("R160: lines that come in above those on the screen", () => {
  /** A block with one line, in a panel that is scrolled by `scrollTop`; `above` is the height of what is above the line. */
  const panel = (above: number, scrollTop: number) => {
    const scroller = { scrollTop };
    const at = { above };
    const done: string[] = [];
    const top = () => at.above - scroller.scrollTop;
    const found = (wanted: string, el: object) => (selector: string) => (selector === wanted ? el : null);
    const block = {
      focus: (o: FocusOptions) => done.push(`focus, scrolls ${!o.preventScroll}`),
      querySelector: found(".code-line", { getBoundingClientRect: () => ({ top: top() }) }),
      closest: found(".panel", scroller),
    } as unknown as HTMLElement;
    return { scroller, at, top, block, done };
  };

  it("R160: the panel scrolls by their height, so that the line stays where it is", () => {
    const { scroller, at, top, block } = panel(900, 400);
    openLines(block, () => (at.above += 1660));
    expect(scroller.scrollTop).toBe(2060);
    expect(top()).toBe(500);
  });

  it("R160: it does not scroll for lines that come in below, nor twice when the browser has kept the place", () => {
    const { scroller, at, block } = panel(900, 400);
    openLines(block, () => {});
    expect(scroller.scrollTop).toBe(400);
    openLines(block, () => {
      at.above += 100;
      scroller.scrollTop += 100;
    });
    expect(scroller.scrollTop).toBe(500);
  });

  it("R160: the block has the focus before the button goes, and that scrolls nothing", () => {
    const { block, done } = panel(900, 400);
    openLines(block, () => done.push("open"));
    expect(done).toEqual(["focus, scrolls false", "open"]);
  });

  it("R245: beside the diagram the body of the panel scrolls, and the panel around it has nothing left to do", () => {
    const { scroller, at, top, block } = panel(900, 400);
    const outer = { scrollTop: 0 };
    openLines({ ...block, closest: (selector: string) => (selector === ".panel-body" ? scroller : outer) } as unknown as HTMLElement, () => (at.above += 1660));
    expect([scroller.scrollTop, outer.scrollTop, top()]).toEqual([2060, 0, 500]);
  });

  it("R160: outside a panel the lines open all the same", () => {
    const { block, done } = panel(900, 400);
    openLines({ ...block, closest: () => null } as unknown as HTMLElement, () => done.push("open"));
    expect(done).toContain("open");
  });
});
