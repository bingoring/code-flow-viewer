// A piece of code of the flow (2-5 R161): reads it and shows it, with the lines that matter marked.
import { useEffect, useRef, useState } from "react";
import type { CodeSnippetResponse, CodeStatusFile } from "../../shared/api";
import { NO_SESSION_TEXT } from "../format";
import { outOfViewText } from "./causeLines";
import { CodeLine, CodeLines, MoreLines } from "./CodeLines";
import { hasMore, lastLine, linesToCome, nextRange, NOTHING_READ, openCode, type CodeReader, type Range, type SnippetRead } from "./codeReader";
import type { ReadSnippet } from "./data";
import type { RepoFile } from "./model";

const UNAVAILABLE_LABELS: Record<Extract<CodeSnippetResponse, { content: "unavailable" }>["reason"], string> = {
  missing: "파일이 없음",
  repo_missing: "레포가 없음",
  unreadable: "파일을 읽지 못함",
  too_large_or_binary: "파일이 너무 크거나 글이 아님",
};

export interface CodeMark {
  line: number;
  /** Left out: the line is marked, and what stands above the block says why. */
  label?: string;
}

/** What stands above the lines of a part when the analyzed code and the file now may differ. */
function warningOf(snippet: CodeSnippetResponse, fileState: CodeViewProps["fileState"]): string | null {
  if (snippet.content === "current") return "지금 파일입니다. 분석 뒤에 바뀌어 줄이 다를 수 있습니다.";
  return snippet.content === "analyzed" && (fileState === "changed" || fileState === "missing") ? "분석할 때의 코드입니다. 지금 파일과 다릅니다." : null;
}

const hasCutLines = (snippet: CodeSnippetResponse): boolean => snippet.content !== "unavailable" && snippet.cutLines;

export interface CodeViewProps {
  snippet: CodeSnippetResponse;
  /** The part right above this one: what it says of its lines is not said again. */
  before?: CodeSnippetResponse;
  marks: CodeMark[];
  /** The color of a marked line: a cause is a problem, evidence is not. */
  tone: "cause" | "evidence";
  /** The lines the block is about. Those around them are muted. */
  range: Range;
  /** The last line of the block, also when it comes with a later answer: all numbers are as wide as this one. */
  last: number;
  /** What happened to the file since the analysis; null while that is not known. */
  fileState: CodeStatusFile["state"] | null;
}

/** Lines that were read, or why there are none. */
export function CodeView({ snippet, before, marks, tone, range, last, fileState }: CodeViewProps) {
  if (snippet.content === "unavailable") return <p className="code-note">{UNAVAILABLE_LABELS[snippet.reason]}</p>;
  const { path, content, from, totalLines, lines } = snippet;
  const warning = warningOf(snippet, fileState);

  // In the file as it is now the numbers of the analysis may be those of other lines.
  const isAnalyzed = content === "analyzed";
  const marked = new Map(isAnalyzed ? marks.map((m) => [m.line, m]) : []);
  const classOf = (line: number): string | undefined => {
    if (marked.has(line)) return `is-marked is-${tone}`;
    return isAnalyzed && (line < range.from || line > range.to) ? "is-context" : undefined;
  };
  return (
    <>
      {warning && !(before && warningOf(before, fileState) === warning) && <p className="code-warning">{warning}</p>}
      {lines.length === 0 ? (
        <p className="code-note">{totalLines === 0 ? "파일이 비어 있습니다." : "이 줄 번호가 파일에 없음"}</p>
      ) : (
        <CodeLines name={`${path} 코드`} last={last}>
          {lines.map((text, i) => <CodeLine key={i} className={classOf(from + i)} numbers={[from + i]} text={text} label={marked.get(from + i)?.label} />)}
        </CodeLines>
      )}
      {hasCutLines(snippet) && !(before && hasCutLines(before)) && <p className="code-note">긴 줄은 500자까지 보임</p>}
    </>
  );
}

const STATUS_TEXTS: Record<SnippetRead["status"], string | null> = {
  reading: "코드를 불러오는 중입니다.",
  read: null,
  failed: "코드를 불러오지 못했습니다.",
  no_session: NO_SESSION_TEXT,
  not_in_flow: "이 흐름의 파일 목록에 없는 파일",
};

export interface CodeBlockViewProps extends Omit<CodeViewProps, "snippet" | "before" | "last"> {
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
  const button = status === "failed" ? "다시 시도" : status === "read" && hasMore(span, parts) ? "다음 줄 더 보기" : null;
  const missing = outOfViewText(linesToCome(span, parts, view.marks.map((m) => m.line)));
  return (
    <figure className="code" ref={block} tabIndex={-1}>
      <figcaption><span className="code-name">{place}:{from === to ? from : `${from}–${to}`}</span></figcaption>
      {parts.map((snippet, i) => <CodeView key={i} snippet={snippet} before={parts[i - 1]} last={lastLine(span, parts)} {...view} />)}
      {/* As high as the lines that are on their way, so that what is below stays where it is. */}
      <p className={status === "failed" ? "code-note problem" : "code-note"} role="status" style={status === "reading" ? { minHeight: `${ask.to - ask.from + 1}lh` } : undefined}>
        {STATUS_TEXTS[status]}
        {/* There is no button that it could stand beside. */}
        {status === "no_session" && missing && <><br />{missing}</>}
      </p>
      {button && (
        <MoreLines
          label={button}
          name={status === "failed" ? `${button}: ${place} 코드` : undefined}
          missing={missing}
          onShow={() => {
            // The button disappears; keep keyboard focus on an element that stays.
            block.current?.focus({ preventScroll: true });
            onRead();
          }}
        />
      )}
    </figure>
  );
}

export interface CodeBlockProps extends Omit<CodeViewProps, "snippet" | "before" | "last"> {
  file: RepoFile;
  place: string;
  /** How many lines to show in front of the range and behind it. */
  around: number;
  readSnippet: ReadSnippet;
}

/** What a panel says about a code block; the panel itself gets the reader. */
export type CodeSource = Omit<CodeBlockProps, "readSnippet">;

export function CodeBlock({ file: { repoKey, path }, around, readSnippet, ...view }: CodeBlockProps) {
  const [read, setRead] = useState(NOTHING_READ);
  const reader = useRef<CodeReader>(null);
  const from = Math.max(1, view.range.from - around);
  const to = view.range.to + around;

  useEffect(() => {
    const opened = openCode(readSnippet, { repoKey, path }, { from, to }, setRead);
    reader.current = opened;
    return () => opened.close();
  }, [readSnippet, repoKey, path, from, to]);

  return <CodeBlockView {...view} span={{ from, to }} read={read} onRead={() => reader.current?.readNext()} />;
}
