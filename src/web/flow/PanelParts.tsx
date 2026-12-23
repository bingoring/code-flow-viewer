// What the three panels have in common (2-5 §2 DetailPanel).
import type { ReactNode, Ref } from "react";
import type { CodeStatusFile, CodeStatusResponse, FlowGraph, SessionViewResponse } from "../../shared/api";
import { REASON_LABELS, type Verdict } from "../../shared/verdicts";
import { failedAtOf, type JsonOutcome } from "../api";
import { MetaRow } from "../MetaRow";
import { ReadFailed } from "../ReadFailed";
import type { ReadSnippet } from "./data";
import type { Selection } from "./FlowScreen";
import { Icon } from "./icons";
import { isSameFile, type FlowCard, type FlowModel, type RepoFile, type StepMark } from "./model";
import { RetryButton } from "./RetryButton";
import { Mark, MARK_LABELS, titleOf } from "./StepCard";

export interface PanelProps {
  flow: FlowGraph;
  model: FlowModel;
  repoName: (repoKey: string) => string;
  /** Null until it comes. */
  codeStatus: JsonOutcome<CodeStatusResponse> | null;
  /** Null until it comes: nothing is said about edits, times and results then. */
  sessionView: JsonOutcome<SessionViewResponse> | null;
  onRetrySessionView: () => void;
  readSnippet: ReadSnippet;
  onSelect: (selection: Selection) => void;
  onClose: () => void;
  /** Whether the panel lies on the diagram and the timeline (R244). */
  full: boolean;
  onFull: (full: boolean) => void;
  titleRef?: Ref<HTMLHeadingElement>;
}

export const PANEL_TITLE_ID = "panel-title";

/** The name of a card in the font of code; that of a group is not from the code. */
export function CardName({ card }: { card: FlowCard }) {
  return card.kind === "group" ? titleOf(card) : <span className="code-name">{card.name}</span>;
}

/** Values from the code or from the analyzer. */
export const Chips = ({ values }: { values: string[] }) => (
  <ul className="chips">{values.map((v, i) => <li key={i} className="code-name">{v}</li>)}</ul>
);

type FrameProps = { title: ReactNode; facts: ReactNode[]; children: ReactNode } & Pick<PanelProps, "onClose" | "full" | "onFull" | "titleRef">;

/**
 * R235, R245: what every panel has: the title, under it what the panel is about as facts parted by space, the two buttons,
 * and the rest. The head is not in the box that scrolls, so nothing with the focus can get behind it.
 */
export function PanelFrame({ title, facts, children, onClose, full, onFull, titleRef }: FrameProps) {
  const size = full ? "작게 보기" : "크게 보기";
  return (
    <>
      <header className="panel-head">
        <div>
          <h2 className="panel-title" id={PANEL_TITLE_ID} ref={titleRef} tabIndex={-1}>{title}</h2>
          <MetaRow className="fact-row" items={facts} />
        </div>
        <div className="panel-tools">
          <button type="button" className="tool" title={size} onClick={() => onFull(!full)}>
            <Icon name={full ? "collapse" : "expand"} />
            <span className="tool-text">{size}</span>
          </button>
          <button type="button" className="tool is-icon" aria-label="세부 닫기" title="세부 닫기" onClick={onClose}><Icon name="close" /></button>
        </div>
      </header>
      <div className="panel-body">{children}</div>
    </>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section><h3>{title}</h3>{children}</section>;
}

/** R150, R235: a verdict as one of the facts of a row. Its reasons stand below the row. */
export const VerdictFact = ({ mark }: { mark: StepMark }) => (
  <span className={mark === "confirmed" ? "fact" : "fact is-unsure"}><Icon name={mark === "confirmed" ? "check" : "question"} />{MARK_LABELS[mark]}</span>
);

/** R150: why something is not confirmed, one below the other. */
export function Reasons({ reasons }: { reasons: string[] }) {
  if (reasons.length === 0) return null;
  return <div className="panel-reasons">{reasons.map((r) => <p key={r}>{r}</p>)}</div>;
}

/** R150: a verdict in words, with the reasons one below the other. */
export function VerdictLine({ mark, reasons }: { mark: StepMark; reasons: string[] }) {
  return (
    <div className={mark === "confirmed" ? "verdict" : "verdict is-unsure"}>
      <span><Mark mark={mark} />{mark === "confirmed" && MARK_LABELS.confirmed}</span>
      {reasons.length > 0 && <span>{reasons.map((r) => <span key={r}>{r}</span>)}</span>}
    </div>
  );
}

/** The verdict of a link or a cause as the props of a VerdictLine. */
export const verdictOf = (v: Verdict): { mark: StepMark; reasons: string[] } => (v.confirmed ? { mark: "confirmed", reasons: [] } : { mark: "unconfirmed", reasons: [REASON_LABELS[v.reason]] });

/** A file as the panels name it: its path, with the repo in front when it is not the one the panel is about. */
export const placeOf = (file: RepoFile, homeRepo: string, repoName: PanelProps["repoName"]): string =>
  file.repoKey === homeRepo ? file.path : `${repoName(file.repoKey)}의 ${file.path}`;

/** R151: the state of a file now. Null until the answer comes; a file it says nothing about is as unknown as after a failure. */
export function stateNow(codeStatus: PanelProps["codeStatus"], file: RepoFile): CodeStatusFile["state"] | null {
  if (codeStatus === null) return null;
  const found = codeStatus.kind === "ok" ? codeStatus.value.files.find((f) => isSameFile(f, file)) : undefined;
  return found?.state ?? "unknown";
}

export const SESSION_FAILED_TEXT = "세션 기록을 불러오지 못했습니다.";

/** R130: stands where the session view would. The timeline has the same text as a status, so a screen reader hears it once. */
export function SessionProblem({ sessionView, onRetry }: Pick<PanelProps, "sessionView"> & { onRetry: () => void }) {
  return (
    <div className="panel-problem">
      <p className="problem"><ReadFailed text={SESSION_FAILED_TEXT} at={failedAtOf(sessionView)} /></p>
      <RetryButton what="세션 기록" onRetry={onRetry} />
    </div>
  );
}
