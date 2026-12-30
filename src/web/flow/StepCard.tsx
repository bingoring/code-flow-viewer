// One card of the flow diagram (2-5 R148, R149, R151, R152, R162, R165). It knows nothing of React Flow.
import { memo, type ReactNode } from "react";
import { GROUP_LABEL, NODE_KIND_LABELS, STALE_LABELS } from "../../shared/labels";
import { Icon } from "./icons";
import { CARD_H, CARD_W, childBox, type Box } from "./layout";
import type { FlowCard, StaleMark, StepMark } from "./model";

export const MARK_LABELS: Record<StepMark, string> = { confirmed: "확인됨", unconfirmed: "확인 안 됨", detached: "떨어진 단계" };

/** How many timeline numbers a card shows before "+N" (R152). A child line has room for one beside its name. */
const CARD_NUMBERS = 3;
const CHILD_NUMBERS = 1;

/** A card at the origin: child lines are placed relative to their own card. */
const OWN_CARD: Box = { x: 0, y: 0, width: CARD_W, height: CARD_H, col: 0, row: 0 };

export interface StepCardProps {
  card: FlowCard;
  /** What its name begins with when it is the first of a part (2-13 R446). */
  intro?: string;
  open: boolean;
  /** The selected step when it is this card or one of its children, else null. */
  selectedStepId: number | null;
  repoName: (repoKey: string) => string;
  /** With the data-key of the button that was pressed (R164). */
  onSelect: (stepId: number, openerKey: string) => void;
  onToggle: (groupId: number) => void;
}

export const kindOf = (card: FlowCard): string => (card.kind === "group" ? GROUP_LABEL : NODE_KIND_LABELS[card.kind]);
export const titleOf = (card: FlowCard): string => (card.kind === "group" ? `${card.name} ${card.children.length}개` : card.name);
const borderOf = (card: Pick<FlowCard, "seen">): string => (card.seen ? "is-seen" : "is-filled");

/** R148: the class names that draw the frame of a card. The legend shows the same frames and marks as the cards (R155). */
export const frameOf = (card: Pick<FlowCard, "seen" | "error">): string => `card ${borderOf(card)}${card.error ? " is-error" : ""}`;

/** R148: who put the step into the flow. */
export const seenText = (card: Pick<FlowCard, "seen">): string => (card.seen ? "세션이 본 단계" : "분석기가 채운 단계");

/** Timeline numbers as words: 「작업 2번, 3번」. */
export const activityWords = (numbers: number[]): string => `작업 ${numbers.map((n) => `${n}번`).join(", ")}`;

/** R165: everything a card or a child line shows, as one sentence. Symbols and cut texts are whole words here. */
export function cardLabel(card: FlowCard, repoName: StepCardProps["repoName"]): string {
  return [
    `${kindOf(card)} ${titleOf(card)}`,
    repoName(card.lane),
    MARK_LABELS[card.mark],
    seenText(card),
    ...(card.error ? ["에러"] : []),
    ...(card.stale ? [STALE_LABELS[card.stale]] : []),
    ...(card.numbers.length > 0 ? [activityWords(card.numbers)] : []),
  ].join(", ");
}

/** R148: the error symbol, with the words that belong to it. */
export function ErrorTag({ children }: { children?: ReactNode }) {
  return <span className="error-tag"><Icon name="error" />{children}</span>;
}

/** R149: the verdict of a card; a child line shows only the symbol. */
export function Mark({ mark, symbolOnly }: { mark: StepMark; symbolOnly?: boolean }) {
  if (mark === "confirmed") return <span className="mark"><Icon name="check" /></span>;
  return <span className="mark is-unsure"><Icon name="question" />{!symbolOnly && MARK_LABELS[mark]}</span>;
}

/** R151: what happened to the file since the analysis; a child line shows only the symbol. */
export function Stale({ stale, symbolOnly }: { stale: StaleMark; symbolOnly?: boolean }) {
  return symbolOnly ? <span className="stale"><Icon name="changed" /></span> : <span className="stale is-chip">{STALE_LABELS[stale]}</span>;
}

/** R152: the timeline numbers of a card. */
export function Numbers({ numbers, max }: { numbers: number[]; max: number }) {
  if (numbers.length === 0) return null;
  return (
    <span className="numbers">
      {numbers.slice(0, max).map((n) => <span key={n} className="number">{n}</span>)}
      {numbers.length > max && <span className="number">+{numbers.length - max}</span>}
    </span>
  );
}

export const StepCard = memo(function StepCard({ card, intro = "", open, selectedStepId, repoName, onSelect, onToggle }: StepCardProps) {
  const isGroup = card.kind === "group";
  const key = `card:${card.id}`;
  const classes = [frameOf(card), isGroup && "is-group", open && "is-open", selectedStepId !== null && "is-selected"];
  return (
    <div className={classes.filter(Boolean).join(" ")}>
      <button
        type="button"
        className="card-button"
        style={{ height: CARD_H }}
        data-key={key}
        aria-label={intro + cardLabel(card, repoName)}
        aria-pressed={selectedStepId === card.id}
        aria-expanded={isGroup ? open : undefined}
        onClick={() => {
          if (isGroup) onToggle(card.id);
          onSelect(card.id, key);
        }}
      >
        <span className="card-top">
          {isGroup && <Icon name="chevron" />}
          {card.error && <ErrorTag>에러</ErrorTag>}
          <span className="card-kind">{kindOf(card)}</span>
          <Mark mark={card.mark} />
        </span>
        <span className="card-name">{titleOf(card)}</span>
        <span className="card-foot">
          {card.stale && <Stale stale={card.stale} />}
          <Numbers numbers={card.numbers} max={CARD_NUMBERS} />
        </span>
      </button>
      {open && (
        <ul className="children">
          {card.children.map((c, i) => <li key={c.id}><ChildLine card={c} index={i} selected={selectedStepId === c.id} repoName={repoName} onSelect={onSelect} /></li>)}
        </ul>
      )}
    </div>
  );
});

/** R162: a child step of an opened group. Its place comes from childBox, as for the camera. */
function ChildLine({ card, index, selected, repoName, onSelect }: { card: FlowCard; index: number; selected: boolean } & Pick<StepCardProps, "repoName" | "onSelect">) {
  const { x, y, width, height } = childBox(OWN_CARD, index);
  const key = `child:${card.id}`;
  return (
    <button
      type="button"
      className={`child ${borderOf(card)}`}
      style={{ left: x, top: y, width, height }}
      data-key={key}
      aria-label={cardLabel(card, repoName)}
      aria-pressed={selected}
      onClick={() => onSelect(card.id, key)}
    >
      {card.error && <ErrorTag />}
      <span className="child-name">{card.name}</span>
      <Numbers numbers={card.numbers} max={CHILD_NUMBERS} />
      {card.stale && <Stale stale={card.stale} symbolOnly />}
      <Mark mark={card.mark} symbolOnly />
    </button>
  );
}
