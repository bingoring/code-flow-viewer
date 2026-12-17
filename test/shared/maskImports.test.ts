import { describe, expect, it } from "vitest";
import { maskImports } from "../../src/shared/locator";

const m = (t: string): string[] => maskImports(t.split("\n"));

describe("maskImports", () => {
  it("R113: masks static imports, keeping the line count", () => {
    expect(m("import a from 'a';\nimport type { B } from \"b\";\nimport './side';\nimport * as c from 'c';\nx();")).toEqual(["", "", "", "", "x();"]);
  });
  it("R113: masks multi-line imports through the module string line", () => {
    expect(m("import {\n  a,\n  b,\n} from 'x';\ny();")).toEqual(["", "", "", "", "y();"]);
  });
  it("R113: with no module string within 100 lines only the first line is masked", () => {
    const lines = ["import {", ...Array.from({ length: 120 }, (_, i) => `a${i},`)];
    const out = maskImports(lines);
    expect(out[0]).toBe("");
    expect(out[1]).toBe("a0,");
  });
  it("R113: import( and import.meta are not static imports", () => {
    expect(m("import('./x');\nimport.meta.url;\nimport ('./y');")).toEqual(["import('./x');", "import.meta.url;", "import ('./y');"]);
  });
  it("R113: masks export ... from, single and multi line, but not plain exports", () => {
    expect(m("export * from './a';\nexport {\n  b,\n} from './b';\nexport { c };\nexport const d = 1;\nexport {\n  e,\n};")).toEqual(["", "", "", "", "export { c };", "export const d = 1;", "export {", "  e,", "};"]);
  });
  it("R113: masks const|let|var = require( lines only", () => {
    expect(m("const a = require('a');\n  let b = require('b');\nvar c = 1;\nfoo(require('x'));")).toEqual(["", "", "var c = 1;", "foo(require('x'));"]);
  });
  it("R113: identifiers like importantThing are not imports", () => {
    expect(m("important();\nimportX();")).toEqual(["important();", "importX();"]);
  });
});
