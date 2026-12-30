/** A text of the analyzer (2-14 R490). The names in it stand between backticks: they get the font of code and lose the backticks. */
export function Words({ text }: { text: string }) {
  const parts = text.split("`");
  // One backtick without another marks nothing.
  if (parts.length % 2 === 0) return text;
  return parts.map((part, i) => (i % 2 === 1 ? <span key={i} className="word-code">{part}</span> : part));
}
