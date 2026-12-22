// Reads the static HTML of a component (renderToStaticMarkup) in tests; there is no DOM.

/** The text a reader sees: tags out, one space between the pieces. */
export const textOf = (html: string): string => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

/** The opening tag and the content of the button with the given data-key. */
export function keyedButton(html: string, key: string): { tag: string; content: string } {
  const m = new RegExp(`(<button[^>]*data-key="${key}"[^>]*>)(.*?)</button>`).exec(html);
  if (!m) throw new Error(`no button ${key}`);
  return { tag: m[1]!, content: m[2]! };
}

/** Every line of a code block or a diff: its own classes and what its ground tells, and its text with what is said below it. */
export const codeLines = (html: string): [classes: string, text: string][] =>
  html.split('<span class="line-group').slice(1).map((part) => {
    const [, tone, classes, content] = /^([^"]*)"[^>]*><span class="code-line([^"]*)">(.*)/s.exec(part.split("</pre>")[0]!)!;
    return [`${classes!}${tone!}`.trim(), textOf(content!)];
  });
