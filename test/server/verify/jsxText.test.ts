import { describe, expect, it } from "vitest";
import { scanSource } from "../../../src/server/verify/codeScan";

// R364 (R-1): the text of an element is never code. What is not read for sure says so, and no text makes the reader stand still.

const read = (text: string, path = "a.tsx"): string => {
  const { sure, tokens } = scanSource(path, "js", text);
  return sure ? tokens.map((t) => (t.kind === "string" ? `"${t.text}"` : t.text)).join(" ") : "unsure";
};
const FILES = ["a.tsx", "a.jsx", "a.js", "a.mjs"];

describe("what looks like an element (R364)", () => {
  it.each([
    ["type F = <T>(a: T) => T; g()", "type F = < T > ( a : T ) => T ; g ( )"],
    ["type F = <T>(a: Array<T>) => T; g()", "type F = < T > ( a : Array < T > ) => T ; g ( )"],
    ["type F = <T>(a: Map<string, T[]>, b: 'c') => T; g()", "type F = < T > ( a : Map < string , T [ ] > , b : \"c\" ) => T ; g ( )"],
    ["interface A { <T>(a: T): Set<T>; new <T>(b: T): T; c: <T>(d: T) => T }", "interface A { < T > ( a : T ) : Set < T > ; new < T > ( b : T ) : T ; c : < T > ( d : T ) => T }"],
    ["const f = <const T extends A>(b: T) => c; g()", "const f = < const T extends A > ( b : T ) => c ; g ( )"],
    ["const f = <const T,>(b: T) => c; g()", "const f = < const T , > ( b : T ) => c ; g ( )"],
    ["const f = <T = b,>(c: T) => d; g()", "const f = < T = b , > ( c : T ) => d ; g ( )"],
  ])("%s is a type", (text, tokens) => {
    expect(read(text)).toBe(tokens);
  });

  it("many types are read, or said to be not", () => {
    const text = "type F = <T>(a: Array<T>) => T;\n";
    expect(read(text.repeat(15))).toBe(Array.from({ length: 15 }, () => "type F = < T > ( a : Array < T > ) => T ;").join(" "));
    expect(read(`${text.repeat(5000)}const a = <pre>b(c);</pre>;`)).toBe("unsure");
  }, 5000);

  it.each([
    ["const a = <A<B<C>> d={1}>b(c);</A>;", "const a = < A d = { 1 } > < / A > ;"],
    ["const a = <A<{ b: (c: d) => e; f: 'g>' }> d>b(c);</A>;", "const a = < A d > < / A > ;"],
    ["const a = <p extends='x'>b(c);</p>;", 'const a = < p extends = "x" > < / p > ;'],
    ["const a = <A b=<C>b(c);</C> d />;", "const a = < A b = < C > < / C > d / > ;"],
    ["const a = <A b=<C /> d>b(c);</A>;", "const a = < A b = < C / > d > < / A > ;"],
    ["const a = <p>(b) c(d);</p>;", "const a = < p > < / p > ;"],
  ])("%s is an element", (text, tokens) => {
    expect(read(text)).toBe(tokens);
  });
});

describe("an element that is not read (R364)", () => {
  // Some builders take a `>` and a `}` in a text.
  it.each([
    "const a = <p>x -> b(c);</p>;",
    "const a = <p>} b(c);</p>;",
    "const a = <p>b(c);</ /* d */ p>;",
    "const a = <p>b(c);</q>;",
    "const a = <p>b(c);",
    "const a = <p><b ;>c(d);</b></p>;",
    "const a = <p><b, c>d(e);</b></p>;",
    "const a = <p><b><c [>d(e);</c></b></p>;",
    "const a = <p>{b(<q>c -> d(e);</q>)}</p>;",
    "const a = <p b='c>d(e);</p>;",
    "const a = <p>x < y; b(c);</p>;",
    "const a = <p>(b) -> c(d);</p>;",
    "const a = <p>(b > c(d);</p>;",
  ])("%s leaves the file unsure", (text) => {
    for (const file of FILES) expect.soft([file, read(text, file)]).toEqual([file, "unsure"]);
  }, 5000);

  it("a file without types has none that look like an element", () => {
    const text = "const a = <p>(b) => c(d);</p>;";
    for (const file of FILES.filter((f) => f !== "a.tsx")) expect.soft([file, read(text, file)]).toEqual([file, "unsure"]);
  });

  it("ends for the start of every text", () => {
    const text = "type F = <T>(a: A<T[]>) => T; const a = <A<B<C>> b={<c d='e'>{f}<g /></c>} {...h}>i <j.k l-m:n=\"o\">p</j.k>{`q${<r />}`}<></></A>;";
    for (const file of FILES) for (let n = 0; n <= text.length; n++) for (const end of ["", ";", ">", "}", "<", "</", "'", "="]) scanSource(file, "js", text.slice(0, n) + end + text.slice(n + 1));
    expect(read(text)).not.toBe("unsure");
  }, 5000);
});
