import { openRegularFile } from "./regularFile";

export type JsonLine =
  | { kind: "record"; value: Record<string, unknown>; endOffset: number; line: number }
  | { kind: "bad" | "oversized"; endOffset: number; line: number };

export interface JsonLineOptions {
  maxLineBytes?: number;
  chunkBytes?: number;
}

const DEFAULT_MAX_LINE_BYTES = 64 * 1024 * 1024;
const DEFAULT_CHUNK_BYTES = 64 * 1024;
const NEWLINE = 0x0a;

// Streams the complete lines of a JSONL file from a byte offset (R58). `endOffset` is the byte
// position after the line's "\n"; `line` counts from 1 at `offset`. An unfinished last line
// (no "\n" yet) is never yielded, so the last endOffset is the safe place to resume from. R381: only a
// regular file, as far as it went when it was opened.
export async function* readJsonLines(file: string, offset: number, opts: JsonLineOptions = {}): AsyncGenerator<JsonLine> {
  const maxLineBytes = opts.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES;
  const chunkBytes = opts.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  const { fh, size } = await openRegularFile(file);
  if (size <= offset) return await fh.close();
  const stream = fh.createReadStream({ start: offset, end: size - 1, highWaterMark: chunkBytes });

  let parts: Buffer[] = [];
  let partBytes = 0;
  let skipping = false; // the current line is over the limit; drop bytes until its "\n"
  let chunkStart = offset;
  let line = 0;

  for await (const chunk of stream as AsyncIterable<Buffer>) {
    let i = 0;
    while (i < chunk.length) {
      const nl = chunk.indexOf(NEWLINE, i);
      if (nl === -1) {
        if (!skipping) {
          partBytes += chunk.length - i;
          if (partBytes > maxLineBytes) {
            skipping = true;
            parts = [];
            partBytes = 0;
          } else {
            parts.push(chunk.subarray(i));
          }
        }
        break;
      }
      line++;
      const endOffset = chunkStart + nl + 1;
      if (skipping || partBytes + (nl - i) > maxLineBytes) {
        yield { kind: "oversized", endOffset, line };
      } else {
        parts.push(chunk.subarray(i, nl));
        const value = parseObject(Buffer.concat(parts).toString("utf8"));
        yield value ? { kind: "record", value, endOffset, line } : { kind: "bad", endOffset, line };
      }
      parts = [];
      partBytes = 0;
      skipping = false;
      i = nl + 1;
    }
    chunkStart += chunk.length;
  }
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
