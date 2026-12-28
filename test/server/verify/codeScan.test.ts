import { describe, expect, it } from "vitest";
import { bodyEnd } from "../../../src/server/verify/bodyEnd";
import { afterTypes, scanFile, scanSource, scanText, type Language } from "../../../src/server/verify/codeScan";

const words = (text: string, language: Language = "js"): string[] => scanText(text, language).tokens.map((t) => (t.kind === "string" ? `"${t.text}"` : t.text));

describe("scanText (R287)", () => {
  it("tells code from comments, strings and regular expressions", () => {
    expect(words("a('x // y') // b('z')\n/* c( */ d")).toEqual(["a", "(", '"x // y"', ")", "d"]);
    expect(words("s.replace(/['\"(]/g, '') / 2")).toEqual(["s", ".", "replace", "(", ",", '""', ")", "/", "2"]);
    expect(words("if (a) /`/.test(b); while (f(a)) /'/.test(b)")).toEqual(["if", "(", "a", ")", ".", "test", "(", "b", ")", ";", "while", "(", "f", "(", "a", ")", ")", ".", "test", "(", "b", ")"]);
    expect(words("f(a) / b / c; o.if(a) / b / c")).toEqual(["f", "(", "a", ")", "/", "b", "/", "c", ";", "o", ".", "if", "(", "a", ")", "/", "b", "/", "c"]);
    expect(words("return /[/}]/.test(a)")).toEqual(["return", ".", "test", "(", "a", ")"]);
    expect(words("<b>{a}</b>")).toEqual(["<", "b", ">", "{", "a", "}", "<", "/", "b", ">"]);
    expect(words("<A x={y} />")).toEqual(["<", "A", "x", "=", "{", "y", "}", "/", ">"]);
    expect(words("#!/usr/bin/env node\na")).toEqual(["a"]);
  });

  it("keeps the text of a template and drops what it evaluates", () => {
    expect(words("f(`/a/${g(`${h('}')}`, { b: '`' })}/c`, 1)")).toEqual(["f", "(", '"/a/${}/c"', ",", "1", ")"]);
    expect(words("`a\\`b`")).toEqual(['"a\\`b"']);
  });

  it("reads the strings of Java and Kotlin", () => {
    expect(words('val a = """\n "{ \n"""; b(\'{\', "\\"")', "kotlin")).toEqual(["val", "a", "=", '"\n "{ \n"', ";", "b", "(", '"{"', ",", '"\\""', ")"]);
    expect(words("fun `it's fine`() {}", "kotlin")).toEqual(["fun", "it's fine", "(", ")", "{", "}"]);
  });

  it("numbers lines, also after text over several lines", () => {
    const { tokens } = scanText("a\n/* \n */ b `\n\n` c\r\nd", "js", 10);
    expect(tokens.map((t) => [t.text.trim(), t.line])).toEqual([["a", 10], ["b", 12], ["", 12], ["c", 14], ["d", 15]]);
  });

  it("is not sure of a quote, a comment or a template that stays open", () => {
    for (const text of ["a = 'b\nc", "<p>Don't</p>", "/* a", "`a", "`${a", "`${'}`", "`${".repeat(200)]) expect([text.slice(0, 20), scanText(text, "js").sure]).toEqual([text.slice(0, 20), false]);
  });

  it("the text of an element is no code (R364)", () => {
    const jsx = (text: string, path = "a.tsx"): string => scanSource(path, "js", text).tokens.map((t) => (t.kind === "string" ? `"${t.text}"` : t.text)).join(" ");
    expect(jsx("a = <p class='x'>Don't {b('c')} <br/> stop; d()</p>; e()")).toBe('a = < p class = "x" > { b ( "c" ) } < br / > < / p > ; e ( )');
    expect(jsx("return <>a // b\n</>")).toBe("return < > < / >");
    expect(jsx("a = <A b={<C>x</C>} {...d} e-f:g='h\ni' // j\n k />")).toBe('a = < A b = { < C > < / C > } { . . . d } e - f : g = "h\ni" k / >');
    expect(jsx("export default <a.b>x</a.b>")).toBe("export default < a . b > < / a . b >");
    expect(jsx("a = <p>it's</p>", "a.js")).toBe("a = < p > < / p >");
    // No elements: types, comparisons, casts, and what does not close.
    expect(jsx("a = <T,>(b: T) => c; d = <T extends U>(b: T) => c")).toBe("a = < T , > ( b : T ) => c ; d = < T extends U > ( b : T ) => c");
    expect(jsx("if (a < b && c > d) e(f < g, h > i)")).toBe("if ( a < b && c > d ) e ( f < g , h > i )");
    expect(jsx("a = <B>c; d = <E>f", "a.ts")).toBe("a = < B > c ; d = < E > f");
    expect(jsx("a = <T = b>(c) => d; e()")).toBe("a = < T = b > ( c ) => d ; e ( )");
    expect(scanSource("a.tsx", "js", "a = <p>Don't</b>").sure).toBe(false);
    expect(scanSource("a.tsx", "js", "a = <p>Don't -> b</p>").sure).toBe(false);
  });

  it("a sign that ends a value and a member are followed by a division (R364)", () => {
    expect(words("a! / b / c; d++ / e / f; g-- / h / i")).toEqual(["a", "!", "/", "b", "/", "c", ";", "d", "+", "+", "/", "e", "/", "f", ";", "g", "-", "-", "/", "h", "/", "i"]);
    expect(words("a.in / b / c")).toEqual(["a", ".", "in", "/", "b", "/", "c"]);
    expect(words("!/a/.test(b); c + /d/.source; return !/e/.test(f)")).toEqual(["!", ".", "test", "(", "b", ")", ";", "c", "+", ".", "source", ";", "return", "!", ".", "test", "(", "f", ")"]);
  });

  it("keeps the code of a template, and reads the patterns in it (R364)", () => {
    const { tokens, sure } = scanText('a(`"${b.replace(/"/g, \'""\')}" ${(c = d)}`); e', "js");
    expect([sure, tokens.length, tokens[2]!.text, tokens[2]!.inside]).toEqual([true, 6, '"${}" ${}', "b.replace(/\"/g, '\"\"')\n(c = d)\n"]);
    expect(words("`${/}`/.test(a) ? b / c : /`/}` + d")).toEqual(['"${}"', "+", "d"]);
  });

  it("knows whether the brackets pair", () => {
    for (const [text, balanced] of [["a({ b: [1] })", true], ["a(", false], ["a)", false], ["a(]", false], ["", true]] as const) expect([text, scanText(text, "js").balanced]).toEqual([text, balanced]);
    expect(scanFile("a.ts", ["a("])).toBeNull();
    expect(scanFile("a.py", ["a()"])).toBeNull();
    expect(scanFile("./src/a.mts", ["a()"])?.tokens).toHaveLength(3);
  });

  it("a method named like a statement is followed by a division", () => {
    for (const call of ["a.with(o)", "a?.with(o)", "this.#with(o)"]) expect([call, scanText(`${call} / f(1000 / 2)`, "js").tokens.some((t) => t.text === "f")]).toEqual([call, true]);
    expect(scanText("with (o) / f(1000 /.test(a)", "js").tokens.map((t) => t.text)).toEqual(["with", "(", "o", ")", ".", "test", "(", "a", ")"]);
  });

  it("reads type arguments, and takes no comparison for them", () => {
    const end = (text: string): number => afterTypes(scanText(text, "js").tokens, 1);
    expect(end("a<B>(c)")).toBe(4);
    expect(end("a<B<C>, { d: string; e?: F }, (g) => H>(c)")).toBe(24);
    for (const text of ["a < b; c > (d)", "a < b || c > (d)", "a < b && c > (d)", "a < b ? c : d > (e)", "a < b) > (c)", "a < b", "a + b"]) expect([text, end(text)]).toEqual([text, 1]);
  });

  it("takes time in line with the length of the text", () => {
    const n = 100_000;
    for (const text of ["(".repeat(n), "'a' ".repeat(n), "=/[".repeat(n), "/*".repeat(n), "`${`".repeat(n), "a<".repeat(n), "\n".repeat(n), "<!--".repeat(n)]) {
      const start = performance.now();
      scanText(text, "js");
      expect([text.slice(0, 6), performance.now() - start < 3000]).toEqual([text.slice(0, 6), true]);
    }
  });
});

describe("bodyEnd (R296)", () => {
  /** The last line of what begins on the first line; `after` stands below it. */
  const end = (lines: string[], after: string[] = ["const next = 1;"], file = "src/a.ts"): number | null => bodyEnd(file, [...lines, ...after], 1);

  it("finds the end of a function in the ways it is written", () => {
    for (const lines of [
      ["function a() {", "  b();", "}"],
      ["export const a = (x) => {", "  b(x);", "};"],
      ["export const a = async (x) =>", "  b(x);"],
      ["const a = (x) => b(x);"],
      ["const a = (x) => b(x)"],
      ["const a = useCallback(async () => {", "  b();", "}, [b]);"],
      ["const a = wrap(", "  function () {", "    b();", "  },", ");"],
      ["async a(id: string): Promise<{ ok: boolean }> {", "  b();", "}"],
      ["a(id: string): Promise<Map<string, B>> {", "  b();", "}"],
      ["a(", "  id: string,", "  { b, c }: D = {},", "): {", "  ok: boolean;", "} {", "  b();", "}"],
      ["function a()", "{", "  b();", "}"],
      ["a: function () {", "  b();", "},"],
      ["a: (x) => b(x),"],
      ["export default {", "  name: 'A',", "  b() {", "  },", "};"],
      ["class A extends B {", "  c = 1;", "}"],
      ["const a = { b: 1 } as const;"],
      ["router.post<{ Params: A }, { Body: B }>('/a', async (req, res) => {", "  b();", "});"],
      ["const a = (x) => x"],
      ["const a = () =>", "  b ||", "  c"],
      ["@Post('/a')", "@Use({ b: 1 })", "a(@Body() body: B) {", "  b();", "}"],
      ["const a = (x) => (y) => {", "  b(`}${x}`, /}/, '}'); // }", "};"],
    ]) expect([lines[0], end(lines)]).toEqual([lines[0], lines.length]);
    for (const lines of [["fun a(id: String): B {", "  c()", "}"], ["fun a(id: String) = b(id)"], ["fun a() = run {", "  b()", "}"], ["public B a(String id) throws C, D {", "  return b;", "}"], ["fun a(x: B) = if (x.y) {", "  b()", "}", "else {", "  c()", "}"], ["fun a(x: B) =", "  b.c(x)", "    .d()"]]) {
      expect([lines[0], end(lines, ["fun next() {}"], "src/A.kt")]).toEqual([lines[0], lines.length]);
    }
  });

  it("ends where the block around it closes", () => {
    expect(bodyEnd("src/a.ts", ["class A {", "  a() {", "    b();", "  }", "}"], 2)).toBe(4);
    expect(bodyEnd("src/a.ts", ["run(() => {", "    function a() {", "      b();", "    }", "", "});"], 2)).toBe(4);
    expect(end(["function a() {", "  b();", "}"], [])).toBe(3);
  });

  it("the names of a function in front of its body are a part of it (R398)", () => {
    expect(end(["function a(x: string): void;", "function a(x: number): void;", "function a(x) {", "}"])).toBe(4);
    expect(end(["function a(x: string);", "function a(x) {", "}"])).toBe(3);
    expect(end(["function a(x: string): { ok: true }", "function a(x) {", "}"])).toBe(3);
    expect(end(["function a(x: string): Promise<{ ok: true }>;", "function a(x) {", "}"])).toBe(3);
    expect(end(["function a(x: string): B | { ok: true }", "function a(x) {", "}"])).toBe(3);
    expect(end(["export", "function a() {", "}"])).toBe(3);
  });

  it("a declaration without a body ends itself (R398)", () => {
    expect(end(["@POST(\"/a\")", "suspend fun a(", "  @Body b: B", "): C", "", "fun next() {", "}"], [], "src/A.kt")).toBe(4);
    expect(end(["interface A {", "  fun a(): B", "  fun b() {", "  }", "}"].slice(1), [], "src/A.kt")).toBeNull(); // the brackets do not pair
    expect(bodyEnd("src/A.kt", ["interface A {", "  fun a(): B", "  fun b() {", "  }", "}"], 2)).toBe(2);
    expect(bodyEnd("src/a.ts", ["abstract class A {", "  abstract a(): void", "  b() {", "  }", "}"], 2)).toBe(2);
  });

  it("does not know the end of what is no function", () => {
    expect(end(["name: 'A',", "data() {", "},"])).toBeNull();
    expect(end(["router.post('/a', check, save);"])).toBeNull();
    expect(end(["a,"])).toBeNull();
  });

  it("goes by the brackets where the lines say something else (R398)", () => {
    expect(end(["a() {", "}", "  b();"])).toBe(2);
    expect(end(["function a() {", "  b();", "}"], ["  c();"])).toBe(3);
  });

  it("does not know the end in a file that is not read for sure", () => {
    expect(end(["const a = () => {", "}"], ["} // of another block"])).toBeNull();
    expect(end(["function a() {", "  return <p>Don't -> b</p>;", "}"], undefined, "src/a.tsx")).toBeNull();
    expect(end(["function a() {", "}"], ["b(;"])).toBeNull();
    expect(end(["def a():", "  b()"], undefined, "a.py")).toBeNull();
    expect(end(["<Route path='/a' element={<A/>}", "/>"], undefined, "src/a.tsx")).toBeNull();
    expect(end(["", "function a() {", "}"])).toBeNull();
  });
});
