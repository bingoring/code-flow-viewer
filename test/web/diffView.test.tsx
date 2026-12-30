import { describe, it, expect, vi, afterEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { FlowEdit, Hunk } from "../../src/shared/api";
import { DiffView } from "../../src/web/flow/DiffView";
import type { StepEdit } from "../../src/web/flow/edits";
import { leaveHunk, leaveLines, openLines, showLine } from "../../src/web/flow/keepPlace";
import type { CodeMark } from "../../src/web/flow/lineMarks";
import { buildFlowModel, findCard } from "../../src/web/flow/model";
import { shopGraph } from "../helpers/flowGraph";
import { codeLines, textOf } from "../helpers/html";
import { change, fileEdit, hunk, hunkAt } from "../helpers/sessionView";
import { buttons } from "./drawPanel";

const draw = (main: Hunk[], o: Partial<Omit<StepEdit, "main" | "edit">> & { edit?: Partial<FlowEdit>; after?: CodeMark[]; wide?: boolean } = {}) => {
  const { rest = [], causeLines = [], changeHidden = false } = o;
  const before = causeLines.map((line): CodeMark => ({ kind: "cause", line, name: "비교 오류", confirmed: true }));
  return renderToStaticMarkup(<DiffView place="src/a.ts" stepEdit={{ edit: fileEdit(0, [...main, ...rest], o.edit), causeLines, main, rest, changeHidden }} marks={{ before, after: o.after ?? [] }} onNext={() => {}} wide={o.wide ?? false} />);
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

describe("R255: before and after side by side", () => {
  const wide = (main: Hunk[], o: Parameters<typeof draw>[1] = {}) => draw(main, { ...o, wide: true });
  /** The cells of each row that has lines: their classes and their texts. */
  const rows = (html: string): string[][] =>
    [...html.split("<tbody>").slice(1).join("").matchAll(/<tr>(.*?)<\/tr>/g)]
      .map((m) => [...m[1]!.matchAll(/<td(?: class="([^"]*)")?>(.*?)<\/td>/g)].map(([, classes, content]) => [classes, textOf(content!)].filter(Boolean).join(" ")))
      .filter((cells) => cells.length > 0);

  it("R255: a table with a head for each side; a line that was removed or added says so where the sign is not read", () => {
    const html = wide([hunkAt(10, [" a", "-old", "+new", "+more", " b"], 12)]);
    expect(textOf(html.match(/<thead>.*<\/thead>/)![0])).toBe("수정 전 수정 뒤");
    expect(html.match(/<th scope="col">/g)).toHaveLength(2);
    expect(rows(html)).toEqual([["10 a", "12 a"], ["is-del 11 - 지운 줄 old", "is-add 13 + 더한 줄 new"], ["is-none", "is-add 14 + 더한 줄 more"], ["12 b", "15 b"]]);
    expect(html).toContain('<span aria-hidden="true">-</span>');
    expect(html).toContain('aria-label="src/a.ts diff, 수정 전 10번 줄부터"');
    expect(html).not.toContain("<pre");
  });

  it("R255: without the room for it, or before that is known, it is one column", () => {
    expect(draw([change(10)])).not.toContain("<table");
  });

  it("R252, R255: a cause stands at the left, below its line, and a next step at the right", () => {
    const card = findCard(buildFlowModel(shopGraph(), null), 8)!;
    const html = wide([hunk(10, "-old", "+new", " a")], { causeLines: [10, 11], after: [{ kind: "next", line: 11, card, verdict: { confirmed: true }, why: null }] });
    expect(rows(html)).toEqual([["is-del 10 - 지운 줄 old 원인 비교 오류", "is-add 10 + 더한 줄 new"], ["11 a 원인 비교 오류", "11 a 다음 단계 OrderService.pay"]]);
  });

  it("R255: the numbers of a hunk have the width of its highest one", () => {
    expect(wide([hunkAt(98, [" a", " b"], 998)])).toContain("--digits:3");
  });

  it("R255: only the first hunk shows the heads, the others have them for a screen reader; the folded ones begin anew", () => {
    const html = wide([change(10), change(50)], { rest: [change(90)] });
    const heads = [...html.matchAll(/<thead>.*?<\/thead>/g)].map(([head]) => head.includes("visually-hidden"));
    expect(heads).toEqual([false, true, false]);
  });

  const kept = (n: number) => hunk(1, ...Array.from({ length: n }, (_, i) => ` line ${1 + i}`));

  it("R256: of more than 80 rows 80 are shown, with the same buttons and the same words about cause lines", () => {
    const html = wide([kept(400)], { causeLines: [101, 300] });
    expect(rows(html)).toHaveLength(80);
    expect(rows(html)[20]).toEqual(["101 line 101 원인 비교 오류", "101 line 101"]);
    expect(buttons(html)).toEqual(["앞의 80줄 보기", "240줄 더 보기"]);
    expect(textOf(html)).toMatch(/240줄 더 보기 원인 줄\(수정 전 300번 줄\)은 지금 보이지 않는 줄에 있음$/);
  });

  it("R256: rows are counted, not lines: 60 replaced lines are 60 rows", () => {
    const replaced = hunk(1, ...Array.from({ length: 60 }, () => "-old"), ...Array.from({ length: 60 }, () => "+new"));
    expect(buttons(draw([replaced]))).toEqual(["40줄 더 보기"]);
    expect(buttons(wide([replaced]))).toEqual([]);
  });

  it("R256: what is said of an edit without lines, or with lines left out, is the same", () => {
    for (const [main, o] of [[[], {}], [[], { edit: { hunks: null, noDiff: "timed_out" } }], [[kept(5)], { causeLines: [700], edit: { omittedLines: 240, cutLines: true, shellMentionAfterLastEdit: true } }]] as [Hunk[], Parameters<typeof draw>[1]][]) {
      const notes = (html: string) => [...html.matchAll(/<p class="code-note">(.*?)<\/p>/g)].map((m) => textOf(m[1]!));
      expect(notes(wide(main, o))).toEqual(notes(draw(main, o)));
      expect(notes(wide(main, o))).not.toEqual([]);
    }
  });
});

describe("R246: leaveLines and leaveHunk", () => {
  it("R246: the block of a diff can take the focus, in both shapes", () => {
    for (const wide of [false, true]) expect(draw([hunk(1, " a")], { wide })).toMatch(/^<figure class="code" tabindex="-1">/i);
  });

  afterEach(() => vi.unstubAllGlobals());
  /** A block of code; `inside` is what it holds of a page whose focus is on `focused`. */
  function page(focused: object, inside: object[]) {
    const block = { focus: vi.fn(), contains: (el: object) => el === block || inside.includes(el) };
    vi.stubGlobal("document", { activeElement: focused });
    return block as unknown as HTMLElement & { focus: ReturnType<typeof vi.fn> };
  }

  it("R246: the focus goes from the lines of a block to the block, which does not scroll", () => {
    const line = {};
    const block = page(line, [line]);
    leaveLines(block);
    expect(block.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  });

  it("R246: a focus elsewhere stays there", () => {
    const block = page({}, []);
    leaveLines(block);
    expect(block.focus).not.toHaveBeenCalled();
  });

  it("R255: of a diff only what is in its lines gives the focus up", () => {
    const line = { closest: (selector: string) => (selector === ".hunk" ? { closest: () => block } : null) };
    const block = page(line, [line]);
    leaveHunk();
    expect(block.focus).toHaveBeenCalledOnce();
    const summary = page({ closest: () => null }, []);
    leaveHunk();
    expect(summary.focus).not.toHaveBeenCalled();
  });
});

describe("R259: showLine", () => {
  /** A body of 600px at y 100, scrolled by 50, with lines of 20px; the first one is at y `first`. */
  const body = (first: number) => {
    const box = { scrollTop: 50, getBoundingClientRect: () => ({ top: 100, bottom: 700 }) };
    const line = (i: number) => ({ getBoundingClientRect: () => ({ top: first + i * 20, bottom: first + i * 20 + 20, height: 20 }) });
    const block = { querySelectorAll: () => Array.from({ length: 100 }, (_, i) => line(i)), closest: () => box } as unknown as HTMLElement;
    return { box, block };
  };

  it("R259: a line below or above what is seen is scrolled to, three lines under the head", () => {
    const below = body(300);
    showLine(below.block, 50); // at y 1300
    expect(below.box.scrollTop).toBe(50 + 1300 - 100 - 60);
    const above = body(-500);
    showLine(above.block, 0);
    expect(above.box.scrollTop).toBe(50 - 500 - 100 - 60);
  });

  it("R259: one that is seen, or that is not there, scrolls nothing", () => {
    const { box, block } = body(300);
    showLine(block, 19); // y 680 to 700
    showLine(block, 500);
    expect(box.scrollTop).toBe(50);
    showLine(block, 20);
    expect(box.scrollTop).not.toBe(50);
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
      querySelector: found(".code-line", { isConnected: true, getBoundingClientRect: () => ({ top: top() }) }),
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
