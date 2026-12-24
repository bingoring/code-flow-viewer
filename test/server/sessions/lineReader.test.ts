import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratch } from "../../helpers/scratch";
import { readJsonLines } from "../../../src/server/sessions/lineReader";

const s = scratch();
afterEach(() => s.cleanup());

async function collect(file: string, offset = 0, opts?: { maxLineBytes?: number; chunkBytes?: number }) {
  const out = [];
  for await (const item of readJsonLines(file, offset, opts)) out.push(item);
  return out;
}

function tmpFile(content: string | Buffer): string {
  const file = join(s.dir("cfv-lines-"), "a.jsonl");
  writeFileSync(file, content);
  return file;
}

describe("readJsonLines", () => {
  it.each(["a link", "a FIFO", "a folder"])("R381: %s is refused, and does not hold the read up", async (kind) => {
    const file = join(s.dir("cfv-lines-"), "b.jsonl");
    if (kind === "a link") symlinkSync(tmpFile('{"a":1}\n'), file);
    else if (kind === "a FIFO") execFileSync("mkfifo", [file]);
    else mkdirSync(file);
    await expect(collect(file)).rejects.toThrow();
  }, 5000);

  it("R381: what is written after the file was opened is left for the next read", async () => {
    const file = tmpFile('{"a":1}\n{"b":2}\n');
    const seen: unknown[] = [];
    for await (const item of readJsonLines(file, 0, { chunkBytes: 4 })) {
      if (seen.length === 0) appendFileSync(file, '{"c":3}\n');
      seen.push(item.kind === "record" ? item.value : item.kind);
    }
    expect(seen).toEqual([{ a: 1 }, { b: 2 }]);
    expect((await collect(file, 16)).map((x) => x.kind === "record" && x.value)).toEqual([{ c: 3 }]);
    expect([await collect(file, 24), await collect(file, 99)]).toEqual([[], []]);
  });

  it("R58: a partial last line is not yielded and the last endOffset stops before it", async () => {
    const first = '{"a":1}\n';
    const file = tmpFile(first + '{"b":');
    const items = await collect(file);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "record", value: { a: 1 }, endOffset: Buffer.byteLength(first), line: 1 });
  });

  it("R58: reading again from that offset after the line is completed yields it exactly once", async () => {
    const first = '{"a":1}\n';
    const file = tmpFile(first + '{"b":');
    const before = await collect(file);
    const offset = before.at(-1)!.endOffset;
    appendFileSync(file, "2}\n");
    const again = await collect(file, offset);
    expect(again.map((i) => (i.kind === "record" ? i.value : i.kind))).toEqual([{ b: 2 }]);
    expect(again[0]!.endOffset).toBe(Buffer.byteLength(first + '{"b":2}\n'));
    expect(await collect(file, again[0]!.endOffset)).toEqual([]);
  });

  it("R58: an oversized line is skipped and reported (maxLineBytes 1024)", async () => {
    const file = tmpFile(`{"a":1}\n${"x".repeat(5000)}\n{"b":2}\n`);
    const items = await collect(file, 0, { maxLineBytes: 1024, chunkBytes: 100 });
    expect(items.map((i) => i.kind)).toEqual(["record", "oversized", "record"]);
    expect(items[1]!.endOffset).toBe(8 + 5001);
    expect(items[2]).toMatchObject({ value: { b: 2 } });
  });

  it("R58: a multibyte character split across chunks decodes intact (chunkBytes 7)", async () => {
    const file = tmpFile('{"t":"가나다라마바사"}\n');
    const items = await collect(file, 0, { chunkBytes: 7 });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "record", value: { t: "가나다라마바사" } });
  });

  it("R58: non-JSON and non-object lines are bad", async () => {
    const file = tmpFile('{x\n[1]\n3\n{"ok":true}\n');
    const items = await collect(file);
    expect(items.map((i) => i.kind)).toEqual(["bad", "bad", "bad", "record"]);
    expect(items.map((i) => i.line)).toEqual([1, 2, 3, 4]);
  });
});
