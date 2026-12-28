import { afterAll, describe, expect, it } from "vitest";
import { codeRepo } from "../../helpers/codeRepo";
import { scratch } from "../../helpers/scratch";

// R359, R366 (R-1): a name may hold signs that mean something in a regular expression: `run-job` in a shell script.

const s = scratch();
afterAll(() => s.cleanup());

describe("a function whose name holds a sign", () => {
  it("is called in a shell script", async () => {
    const repo = codeRepo(s, { "bin/a.sh": ["main() {", "  run-job", "}", "run-job() {", "  echo", "}"] });
    const from = await repo.node("function", "bin/a.sh#main", "bin/a.sh:1-3");
    const to = await repo.node("function", "bin/a.sh#run-job", "bin/a.sh:4-6");
    expect(await repo.link("call", from, to, "bin/a.sh:2")).toBe("confirmed");
    expect(await repo.link("call", from, to, "bin/a.sh:1")).toBe("confirmed"); // the line below it
    expect(await repo.link("call", to, from, "bin/a.sh:5")).toBe("string_missing");
  });

  it("is the key of a table", async () => {
    const repo = codeRepo(s, { "src/h.ts": ["export const handlers = {", "  'order-paid': async (m) => {", "    await db.orders.update(m);", "  },", "};"] });
    expect(await repo.step("db_query", "src/h.ts#handlers.order-paid@db:orders", "src/h.ts:2-4")).toBe("confirmed");
  });

  it.each(["a-b", "a.b", "a+b", "a*b", "a?b", "a|b", "a/b", "a\\b", "(a)", "[a]", "{a}", "^a$", "a--b", "a]-[b"])("does not break the search: %s", async (name) => {
    const repo = codeRepo(s, { "b.py": ["def main():", `    dispatch('${name}')`, "", "def other():", "    pass"] });
    const from = await repo.node("function", "b.py#main", "b.py:1-2");
    const to = { ...from, locator: `b.py#${name}`, lineStart: 4, lineEnd: 5 };
    await expect(repo.link("call", from, to, "b.py:2")).resolves.toBeTypeOf("string");
  });
});
