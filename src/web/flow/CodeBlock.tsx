// A piece of code of the flow (2-5 R161): reads it and shows it, with the lines that matter marked.
import { useEffect, useRef, useState } from "react";
import type { CodeSnippetResponse, CodeStatusFile } from "../../shared/api";
import type { JsonOutcome } from "../api";
import { CodeLine, CodeLines } from "./CodeLines";
import type { ReadSnippet } from "./data";
import type { RepoFile } from "./model";

/** At most this many lines come with one answer (R136). */
const MAX_LINES = 400;

const UNAVAILABLE_LABELS: Record<Extract<CodeSnippetResponse, { content: "unavailable" }>["reason"], string> = {
  missing: "파일이 없음",
  repo_missing: "레포가 없음",
  unreadable: "파일을 읽지 못함",
  too_large_or_binary: "파일이 너무 크거나 글이 아님",
};

export interface Range {
  from: number;
  to: number;
}

export interface CodeMark {
  line: number;
  label: string;
}

export interface CodeViewProps {
  snippet: CodeSnippetResponse;
  marks: CodeMark[];
  /** The color of a marked line: a cause is a problem, evidence is not. */
  tone: "cause" | "evidence";
  /** The lines the block is about. Those around them are muted. */
  range: Range;
  /** What happened to the file since the analysis; null while that is not known. */
  fileState: CodeStatusFile["state"] | null;
}

/** Lines that were read, or why there are none. */
export function CodeView({ snippet, marks, tone, range, fileState }: CodeViewProps) {
  if (snippet.content === "unavailable") return <p className="code-note">{UNAVAILABLE_LABELS[snippet.reason]}</p>;
  const { path, content, from, totalLines, lines, cutLines } = snippet;
  if (totalLines === 0) return <p className="code-note">파일이 비어 있습니다.</p>;
  if (lines.length === 0) return <p className="code-note">줄 범위 밖</p>;

  // In the file as it is now the numbers of the analysis may be those of other lines.
  const isAnalyzed = content === "analyzed";
  const labels = new Map(isAnalyzed ? marks.map((m) => [m.line, m.label]) : []);
  const classOf = (line: number): string | undefined => {
    if (labels.has(line)) return `is-marked is-${tone}`;
    return isAnalyzed && (line < range.from || line > range.to) ? "is-context" : undefined;
  };
  return (
    <>
      {isAnalyzed && (fileState === "changed" || fileState === "missing") && <p className="code-warning">분석할 때의 코드입니다. 지금 파일과 다릅니다.</p>}
      {!isAnalyzed && <p className="code-warning">지금 파일입니다. 분석 뒤에 바뀌어 줄이 다를 수 있습니다.</p>}
      <CodeLines name={`${path} 코드`} last={from + lines.length - 1}>
        {lines.map((text, i) => <CodeLine key={i} className={classOf(from + i)} numbers={[from + i]} text={text} label={labels.get(from + i)} />)}
      </CodeLines>
      {cutLines && <p className="code-note">긴 줄은 500자까지 보임</p>}
    </>
  );
}

export interface SnippetRead {
  status: "reading" | "read" | "failed" | "not_in_flow";
  /** The answers so far, one below the other. */
  parts: CodeSnippetResponse[];
}

/** The next lines of `span` to ask for, behind the parts that are there. */
export function nextRange(span: Range, parts: CodeSnippetResponse[]): Range {
  const last = parts.at(-1);
  const from = last && last.content !== "unavailable" ? last.from + last.lines.length : span.from;
  return { from, to: Math.min(span.to, from + MAX_LINES - 1) };
}

function hasMore(span: Range, parts: CodeSnippetResponse[]): boolean {
  const last = parts.at(-1);
  if (!last || last.content === "unavailable" || last.lines.length === 0) return false;
  return nextRange(span, parts).from <= Math.min(span.to, last.totalLines);
}

export function withAnswer(parts: CodeSnippetResponse[], answer: JsonOutcome<CodeSnippetResponse>): SnippetRead {
  if (answer.kind === "ok") return { status: "read", parts: [...parts, answer.value] };
  // The flow itself is on the screen, so what was not found is the file (R136).
  return { status: answer.kind === "not_found" ? "not_in_flow" : "failed", parts };
}

const STATUS_TEXTS: Record<SnippetRead["status"], string | null> = {
  reading: "코드를 불러오는 중입니다.",
  read: null,
  failed: "코드를 불러오지 못했습니다.",
  not_in_flow: "이 흐름의 파일 목록에 없는 파일",
};

export interface CodeBlockViewProps extends Omit<CodeViewProps, "snippet"> {
  /** Where the code is: the path, with the repo in front where it needs one. */
  place: string;
  /** The lines that are shown in all. */
  span: Range;
  read: SnippetRead;
  /** Asks for the next lines, or again for those that failed. */
  onRead: () => void;
}

export function CodeBlockView({ place, span, read: { status, parts }, onRead, ...view }: CodeBlockViewProps) {
  const block = useRef<HTMLElement>(null);
  const { from, to } = view.range;
  const ask = nextRange(span, parts);
  const askNext = (): void => {
    // The button disappears; keep keyboard focus on an element that stays.
    block.current?.focus({ preventScroll: true });
    onRead();
  };
  return (
    <figure className="code" ref={block} tabIndex={-1}>
      <figcaption>{place}:{from === to ? from : `${from}–${to}`}</figcaption>
      {parts.map((snippet, i) => <CodeView key={i} snippet={snippet} {...view} />)}
      {/* As high as the lines that are on their way, so that what is below stays where it is. */}
      <p className={status === "failed" ? "code-note problem" : "code-note"} role="status" style={status === "reading" ? { minHeight: `${ask.to - ask.from + 1}lh` } : undefined}>
        {STATUS_TEXTS[status]}
      </p>
      {status === "failed" && <button type="button" className="flow-button" onClick={askNext}>다시 시도</button>}
      {status === "read" && hasMore(span, parts) && <button type="button" className="flow-button" onClick={askNext}>다음 줄 더 보기</button>}
    </figure>
  );
}

export interface CodeBlockProps extends Omit<CodeViewProps, "snippet"> {
  file: RepoFile;
  place: string;
  /** How many lines to show in front of the range and behind it. */
  around: number;
  readSnippet: ReadSnippet;
}

export function CodeBlock({ file: { repoKey, path }, around, readSnippet, ...view }: CodeBlockProps) {
  const [read, setRead] = useState<SnippetRead>({ status: "reading", parts: [] });
  const asks = useRef(0);
  const from = Math.max(1, view.range.from - around);
  const to = view.range.to + around;
  const span = { from, to };

  const ask = (parts: CodeSnippetResponse[]): void => {
    const own = ++asks.current;
    setRead({ status: "reading", parts });
    void readSnippet({ repoKey, path, ...nextRange(span, parts) }).then((answer) => {
      if (own === asks.current) setRead(withAnswer(parts, answer));
    });
  };
  useEffect(() => {
    ask([]);
    return () => {
      asks.current++; // an answer that is still on its way belongs to nothing on the screen any more
    };
  }, [readSnippet, repoKey, path, from, to]);

  return <CodeBlockView {...view} span={span} read={read} onRead={() => ask(read.parts)} />;
}
