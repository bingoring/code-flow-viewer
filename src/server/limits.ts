/** R111, R138: lines are made only of content up to this size, from a file or from git. */
export const MAX_CONTENT_BYTES = 8 * 1024 * 1024;

/** R134, R138: a line of code in an answer is cut to this many UTF-16 units. A diff line counts the mark in front of it. */
export const MAX_LINE_LENGTH = 500;

/** The line cut to MAX_LINE_LENGTH; a character that the cut would halve is left out whole. */
export function cutLine(line: string): string {
  return line.length > MAX_LINE_LENGTH ? line.slice(0, MAX_LINE_LENGTH).replace(/[\uD800-\uDBFF]$/, "") : line;
}
