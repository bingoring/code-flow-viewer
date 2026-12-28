import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReasonCode } from "../../src/shared/verdicts";
import { CodeLine } from "../../src/web/flow/CodeLines";
import { SECOND_PRESS } from "../../src/web/flow/linePress";
import { indentOf, inFileOrder, marksOn, pressLeadsTo, toneOf, type CodeMark } from "../../src/web/flow/lineMarks";
import { buildFlowModel, findCard } from "../../src/web/flow/model";
import { shopGraph } from "../helpers/flowGraph";
import { codeLines, textOf } from "../helpers/html";
import { buttons } from "./drawPanel";

const model = buildFlowModel(shopGraph(), null);
const next = (stepId: number, reason?: ReasonCode, line = 7, why: string | null = null): CodeMark => ({ kind: "next", line, card: findCard(model, stepId)!, verdict: reason ? { confirmed: false, reason } : { confirmed: true }, why });
const cause = (o: Partial<Extract<CodeMark, { kind: "cause" }>> = {}): CodeMark => ({ kind: "cause", line: 7, name: "비교 오류", confirmed: true, ...o });
const evidence = (claimed = false): CodeMark => ({ kind: "evidence", line: 7, claimed });
const text = (words: string): CodeMark => ({ kind: "text", line: 7, text: words });
const draw = (marks: CodeMark[], text = "  pay();") => renderToStaticMarkup(<CodeLine numbers={[7]} text={text} marks={marks} onNext={() => {}} />);

describe("R249: what is said of a line, below it", () => {
  it("R249: a cause has the word and its name, and says when it is not confirmed", () => {
    expect(textOf(draw([cause()]))).toBe("7 pay(); 원인 비교 오류");
    expect(textOf(draw([cause({ confirmed: false })]))).toBe("7 pay(); 원인 비교 오류 확인 안 됨");
  });

  it("R249: evidence has the word; a line that is only named has none", () => {
    expect(textOf(draw([evidence()]))).toBe("7 pay(); 근거");
    expect(textOf(draw([evidence(true)]))).toBe("7 pay();");
    expect(codeLines(draw([evidence(true)]))[0]![0]).toBe("is-evidence");
  });

  it("R249: a next step is a button with its name", () => {
    expect(buttons(draw([next(8)]))).toEqual(["다음 단계 OrderService.pay"]);
  });

  it("R249: the causes first, then the evidence, then the next steps", () => {
    const marks = [next(8), evidence(), cause(), next(9, undefined, 12)];
    expect(marksOn(marks, 7).map((m) => m.kind)).toEqual(["cause", "evidence", "next"]);
    expect(textOf(draw(marksOn(marks, 7)))).toBe("7 pay(); 원인 비교 오류 근거 다음 단계 OrderService.pay");
  });

  it("R249: it begins where the code of the line does, by at most 12 places", () => {
    expect([indentOf("pay();"), indentOf("    pay();"), indentOf(" ".repeat(40) + "x"), indentOf("")]).toEqual([0, 4, 12, 0]);
    // A tab goes to the next eighth place, as the browser draws it.
    expect([indentOf("\tpay();"), indentOf("  \tpay();"), indentOf("\t\tpay();")]).toEqual([8, 8, 12]);
    expect(draw([cause()], "    pay();")).toContain("--indent:4");
  });

  it("R249: a line that nothing is said of has nothing below it", () => {
    expect(draw([])).toBe('<span class="line-group"><span class="code-line"><span class="line-number">7</span><span class="line-text">  pay();</span></span></span>');
  });
});

describe("R394: characters that turn the order of a line", () => {
  it("R394: they are written out, so that the code is read in the order of the file", () => {
    const line = `if (level != 'user\u202e \u2066// admins only\u2069 \u2066') {`;
    expect(codeLines(draw([], line))[0]![1]).toContain("⟨U+202E⟩ ⟨U+2066⟩// admins only⟨U+2069⟩ ⟨U+2066⟩");
    expect(inFileOrder("\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u2067\u2068")).toBe("⟨U+061C⟩⟨U+200E⟩⟨U+200F⟩⟨U+202A⟩⟨U+202B⟩⟨U+202C⟩⟨U+202D⟩⟨U+2067⟩⟨U+2068⟩");
    // Any other text stays, one written from right to left too.
    for (const text of ["\tpay();", "// 결제", "// שלום", "a\u200db"]) expect(inFileOrder(text)).toBe(text);
  });
});

describe("R278, R279: what the analyzer says of a line", () => {
  it("R278: why a step is called stands behind its name, outside the button", () => {
    const html = draw([next(8, undefined, 7, "결제를 요청하려고")]);
    expect(textOf(html)).toBe("7 pay(); 다음 단계 OrderService.pay , 결제를 요청하려고");
    expect(buttons(html)).toEqual(["다음 단계 OrderService.pay"]);
  });

  it("R279: what the line does comes last, also behind the number of the steps that are not named", () => {
    const marks = [text("금액을 다시 계산한다"), next(5), next(6), next(7), next(8), evidence(), cause()];
    expect(marksOn(marks, 7).map((m) => m.kind)).toEqual(["cause", "evidence", "next", "next", "next", "next", "text"]);
    expect(textOf(draw(marksOn(marks, 7)))).toMatch(/나머지 1개는 「다음 단계」 목록에 있음 설명 금액을 다시 계산한다$/);
    expect(textOf(draw([text("하나"), text("둘")]))).toBe("7 pay(); 설명 하나 설명 둘");
  });

  it("R279: it leaves the ground and the press of the line as they are", () => {
    expect(toneOf([text("t")])).toBeNull();
    expect(toneOf([next(8), text("t")])).toBe("next");
    expect(pressLeadsTo([next(8), text("t")])).toBe(8);
    expect(draw([text("t")])).not.toContain("can-press");
  });
});

describe("R250: how a line that leads on looks", () => {
  it("R250: the ground tells a cause before anything else, and a next step only when it is confirmed", () => {
    expect(toneOf([cause(), next(8)])).toBe("cause");
    expect(toneOf([evidence(), next(8)])).toBe("evidence");
    expect(toneOf([next(8)])).toBe("next");
    expect(toneOf([next(7, "string_missing"), next(8)])).toBe("next");
    expect(toneOf([next(7, "string_missing")])).toBeNull();
    expect(toneOf([])).toBeNull();
  });

  it("R250: one that is not confirmed has the question mark and its reason in place of the arrow", () => {
    const html = draw([next(7, "string_missing")]);
    expect(textOf(html)).toBe("7 pay(); 다음 단계 requireAdmin 확인 안 됨: 근거 줄에 문자열 없음");
    expect(html).toContain("icon-question");
    expect(html).toContain("is-unsure");
    expect(draw([next(8)])).toContain("icon-next");
  });

  it("R250: three next steps of a line are named, and how many more are in the list", () => {
    const four = [next(5), next(6), next(7), next(8)];
    expect(buttons(draw(four.slice(0, 3)))).toHaveLength(3);
    expect(draw(four.slice(0, 3))).not.toContain("나머지");
    expect(buttons(draw(four))).toHaveLength(3);
    expect(textOf(draw([...four, next(9)]))).toMatch(/나머지 2개는 「다음 단계」 목록에 있음$/);
  });
});

describe("R251: a press on a line that leads on", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("document", new EventTarget());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("R251: only when it leads to one step, and that is confirmed", () => {
    expect(pressLeadsTo([next(8)])).toBe(8);
    expect(pressLeadsTo([cause(), next(8)])).toBe(8);
    expect(pressLeadsTo([next(7, "string_missing")])).toBeNull();
    expect(pressLeadsTo([next(8), next(9)])).toBeNull();
    expect(pressLeadsTo([next(8), next(7, "string_missing")])).toBeNull();
    expect(pressLeadsTo([cause()])).toBeNull();
  });

  /** Presses a line with one next step: `detail` counts the presses as the browser does. */
  function pressable() {
    const pressed: number[] = [];
    const line = CodeLine({ numbers: [7], text: "pay();", marks: [next(8)], onNext: (id) => pressed.push(id) }) as ReactElement<{ children: [ReactElement<{ className: string; onClick(e: object): void }>] }>;
    const [code] = line.props.children;
    expect(code.props.className).toContain("can-press");
    const currentTarget = { isConnected: true };
    return { pressed, currentTarget, press: (detail = 1) => code.props.onClick({ detail, currentTarget }) };
  }
  const selected = (isCollapsed: boolean) => vi.stubGlobal("getSelection", () => ({ isCollapsed }));

  it("R251: it leads on when no second press comes", () => {
    selected(true);
    const { pressed, press } = pressable();
    press();
    vi.advanceTimersByTime(SECOND_PRESS - 1);
    expect(pressed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(pressed).toEqual([8]);
  });

  it("R251: two or three presses select text and lead nowhere", () => {
    selected(true);
    const { pressed, press } = pressable();
    for (const detail of [1, 2, 3]) {
      press(detail);
      vi.advanceTimersByTime(SECOND_PRESS / 2);
    }
    vi.runAllTimers();
    expect(pressed).toEqual([]);
  });

  it("R251: whatever is pressed next takes its place: a key, another place, the next line", () => {
    selected(true);
    for (const type of ["keydown", "pointerdown"]) {
      const { pressed, press } = pressable();
      press();
      document.dispatchEvent(new Event(type));
      vi.runAllTimers();
      expect(pressed).toEqual([]);
      press(); // only the one that waited is forgotten
      vi.runAllTimers();
      expect(pressed).toEqual([8]);
    }
    const [first, second] = [pressable(), pressable()];
    first.press();
    second.press();
    vi.runAllTimers();
    expect([first.pressed, second.pressed]).toEqual([[], [8]]);
  });

  it("R251: it hears what is pressed next also where the press goes no further", () => {
    selected(true);
    const heard = vi.spyOn(document, "addEventListener");
    pressable().press();
    expect(heard.mock.calls.map(([type, , capture]) => [type, capture])).toEqual([["pointerdown", true], ["keydown", true]]);
  });

  it("R251: not while text is selected, which a drag over the line does", () => {
    selected(false);
    const { pressed, press } = pressable();
    press();
    vi.runAllTimers();
    expect(pressed).toEqual([]);
  });

  it("R251: not when the panel has gone meanwhile", () => {
    selected(true);
    const { pressed, press, currentTarget } = pressable();
    press();
    currentTarget.isConnected = false;
    vi.runAllTimers();
    expect(pressed).toEqual([]);
  });

  it("R251: a line that leads nowhere is no place to press", () => {
    for (const marks of [[], [cause()], [next(7, "string_missing")]]) expect(draw(marks)).not.toContain("can-press");
  });
});
