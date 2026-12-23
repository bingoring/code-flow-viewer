// A piece of code of the flow (2-5 R161): reads it and shows it, with what is to be said of its lines (2-8 R249).
import { useEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { CodeSnippetResponse, CodeStatusFile } from "../../shared/api";
import { MAX_SNIPPET_LINES } from "../../shared/limits";
import { NO_SESSION_TEXT } from "../format";
import { HiddenComma } from "../MetaRow";
import { ReadFailed } from "../ReadFailed";
import { outOfViewText } from "./causeLines";
import { CodeLine, CodeLines, MoreLines } from "./CodeLines";
import { hasMore, lastLine, linesToCome, nextRange, NOTHING_READ, openCode, rangeBefore, type CodeReader, type Range, type Side, type SnippetRead } from "./codeReader";
import type { ReadSnippet } from "./data";
import { keepPlace, leaveLines, showLine } from "./keepPlace";
import { marksOn, type CodeMark } from "./lineMarks";
import type { OnNext } from "./LineNotes";
import type { RepoFile } from "./model";

const UNAVAILABLE_LABELS: Record<Extract<CodeSnippetResponse, { content: "unavailable" }>["reason"], string> = {
  missing: "파일이 없음",
  repo_missing: "레포가 없음",
  unreadable: "파일을 읽지 못함",
  too_large_or_binary: "파일이 너무 크거나 글이 아님",
};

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
  /** Only a block with next steps needs it. */
  onNext?: OnNext;
  /** The lines the block is about. Those around them are muted. */
  range: Range;
  /** The whole file is shown, not only what the block is about. */
  whole?: boolean;
  /** The last line of the block, also when it comes with a later answer: all numbers are as wide as this one. */
  last: number;
  /** What happened to the file since the analysis; null while that is not known. */
  fileState: CodeStatusFile["state"] | null;
}

/** Lines that were read, or why there are none. */
export function CodeView({ snippet, before, marks, onNext, range, whole, last, fileState }: CodeViewProps) {
  if (snippet.content === "unavailable") return <p className="code-note">{UNAVAILABLE_LABELS[snippet.reason]}</p>;
  const { path, content, from, totalLines, lines } = snippet;
  const warning = warningOf(snippet, fileState);

  // In the file as it is now the numbers of the analysis may be those of other lines.
  const isAnalyzed = content === "analyzed";
  const said = isAnalyzed ? marks : [];
  const classOf = (line: number): string | undefined => {
    if (!isAnalyzed) return undefined;
    if (line < range.from || line > range.to) return "is-context";
    return whole ? "is-own" : undefined;
  };
  return (
    <>
      {warning && !(before && warningOf(before, fileState) === warning) && <p className="code-warning">{warning}</p>}
      {lines.length === 0 ? (
        <p className="code-note">{totalLines === 0 ? "파일이 비어 있습니다." : "이 줄 번호가 파일에 없음"}</p>
      ) : (
        <CodeLines name={`${path} 코드`} last={last}>
          {lines.map((text, i) => <CodeLine key={from + i} className={classOf(from + i)} numbers={[from + i]} text={text} marks={marksOn(said, from + i)} onNext={onNext} />)}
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

const RETRY = "다시 시도";
const MORE_LABELS: Record<Side, string> = { before: "앞 줄 더 보기", after: "다음 줄 더 보기" };

export interface CodeBlockViewProps extends Omit<CodeViewProps, "snippet" | "before" | "last"> {
  /** Where the code is: the path, with the repo in front where it needs one. */
  place: string;
  /** The lines that are shown in all. */
  span: Range;
  read: SnippetRead;
  /** Asks for more lines on this side, or again for those that failed. */
  onRead: (side: Side) => void;
  blockRef?: RefObject<HTMLElement | null>;
}

/** How many lines high the place of the lines is that are on their way. A whole file comes with more of them than the step has. */
function linesOnTheirWay({ whole, span, range, read: { parts } }: Pick<CodeBlockViewProps, "whole" | "span" | "range" | "read">): number {
  const ask = nextRange(span, parts);
  if (parts.length > 0) return Math.min(ask.to, lastLine(span, parts)) - ask.from + 1;
  return whole ? Math.min(range.to - range.from + 1, MAX_SNIPPET_LINES) : ask.to - ask.from + 1;
}

export function CodeBlockView({ place, whole, span, read, onRead, blockRef, ...view }: CodeBlockViewProps) {
  const own = useRef<HTMLElement>(null);
  const block = blockRef ?? own;
  const { status, side, parts, failedAt } = read;
  const { from, to } = view.range;
  const lines = from === to ? `${from}` : `${from}–${to}`;
  const causeLines = view.marks.filter((m) => m.kind === "cause").map((m) => m.line);
  const has: Record<Side, boolean> = { before: rangeBefore(span, parts) !== null, after: hasMore(span, parts) };
  const missing = (at: Side): number[] => linesToCome(span, parts, causeLines, at);
  /** Without a session there is no button that this could stand beside. */
  const lost = status === "no_session" ? outOfViewText([...missing("before"), ...missing("after")]) : null;

  const stateOf = (at: Side) => {
    const isReading = status === "reading" && at === side;
    const text = at === side ? STATUS_TEXTS[status] : null;
    // As high as the lines that are on their way behind the others, so that what is below stays where it is. In front it is the button that went away.
    const style = isReading && at === "after" ? { minHeight: `${linesOnTheirWay({ whole, span, range: view.range, read })}lh` } : undefined;
    const classes = ["code-note", status === "failed" && "problem", isReading && at === "before" && "for-button"].filter(Boolean).join(" ");
    return (
      <p className={classes} role="status" style={style}>
        {text !== null && <ReadFailed text={text} at={failedAt ?? null} />}
        {at === side && lost && <><br />{lost}</>}
      </p>
    );
  };
  /** The button for the lines of one side. The other side can be asked for while one is read or has failed. */
  const moreOf = (at: Side) => {
    const isHere = at === side;
    if (status === "no_session" || status === "not_in_flow" || (isHere && status === "reading")) return null;
    const failed = isHere && status === "failed";
    if (!failed && !has[at]) return null;
    return (
      <MoreLines
        label={failed ? RETRY : MORE_LABELS[at]}
        name={failed ? `${RETRY}: ${place} 코드` : undefined}
        missing={outOfViewText(missing(at))}
        onShow={() => {
          // The button disappears; keep keyboard focus on an element that stays.
          block.current?.focus({ preventScroll: true });
          onRead(at);
        }}
      />
    );
  };
  return (
    <figure className="code" ref={block} tabIndex={-1}>
      <figcaption>
        {whole ? <><span className="code-name">{place}</span><HiddenComma /> <span>이 단계는 {lines}번 줄</span></> : <span className="code-name">{place}:{lines}</span>}
      </figcaption>
      {moreOf("before")}
      {stateOf("before")}
      {parts.map((snippet, i) => (
        // By its first line: a part that comes in front must not take the place of the one that was there.
        <CodeView key={snippet.content === "unavailable" ? `none ${i > 0}` : snippet.from} snippet={snippet} before={parts[i - 1]} whole={whole} last={lastLine(span, parts)} {...view} />
      ))}
      {stateOf("after")}
      {moreOf("after")}
    </figure>
  );
}

export interface CodeBlockProps extends Omit<CodeViewProps, "snippet" | "before" | "last"> {
  file: RepoFile;
  place: string;
  /** How many lines to show in front of the range and behind it. */
  around: number;
  /** R257: shows the whole file instead, and goes to the range in it. */
  whole?: boolean;
  readSnippet: ReadSnippet;
}

/** What a panel says about a code block; the panel itself gets the reader. */
export type CodeSource = Omit<CodeBlockProps, "readSnippet">;

export function CodeBlock({ file: { repoKey, path }, around, whole = false, readSnippet, ...view }: CodeBlockProps) {
  const [read, setRead] = useState(NOTHING_READ);
  const reader = useRef<CodeReader>(null);
  const block = useRef<HTMLElement>(null);
  const { from, to } = view.range;
  const first = whole ? 1 : Math.max(1, from - around);
  const last = whole ? Infinity : to + around;

  useEffect(() => {
    leaveLines(block.current!);
    let wasShown = !whole;
    const opened = openCode(readSnippet, { repoKey, path }, { span: { from: first, to: last }, range: { from, to } }, (next) => {
      const [part] = next.parts;
      if (next.side === "before") keepPlace(block.current!, () => setRead(next));
      else if (wasShown || next.status !== "read" || part!.content === "unavailable") setRead(next);
      else {
        wasShown = true;
        flushSync(() => setRead(next));
        showLine(block.current!, from - part!.from);
      }
    });
    reader.current = opened;
    return () => opened.close();
  }, [readSnippet, repoKey, path, first, last, from, to, whole]);

  return <CodeBlockView {...view} whole={whole} span={{ from: first, to: last }} read={read} onRead={(side) => reader.current?.readMore(side)} blockRef={block} />;
}
