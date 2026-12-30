// The card of what starts the flow from outside the code (2-9 R282). It is no step: it has no verdict, no numbers and no repo.
import { memo } from "react";
import { CARD_H } from "./layout";
import type { FlowTrigger } from "./model";

export const TRIGGER_LABEL = "외부 트리거";
/** Where it is: the name of its lane, and what stands in place of a verdict. */
export const OUTSIDE_LABEL = "코드 밖";

export interface TriggerCardProps {
  trigger: FlowTrigger;
  /** What its name begins with when it is the first of a part (2-13 R446). */
  intro?: string;
  selected: boolean;
  /** With the data-key of the button (R164). */
  onSelect: (stepId: number, openerKey: string) => void;
}

export const TriggerCard = memo(function TriggerCard({ trigger: { stepId, trigger }, intro = "", selected, onSelect }: TriggerCardProps) {
  const key = `trigger:${stepId}`;
  return (
    <div className={selected ? "card is-outside is-selected" : "card is-outside"}>
      <button
        type="button"
        className="card-button"
        style={{ height: CARD_H }}
        data-key={key}
        aria-label={`${intro}${TRIGGER_LABEL} ${trigger.name}, ${OUTSIDE_LABEL}, 확인할 수 없음`}
        aria-pressed={selected}
        onClick={() => onSelect(stepId, key)}
      >
        <span className="card-top"><span className="card-kind">{TRIGGER_LABEL}</span></span>
        <span className="card-name">{trigger.name}</span>
      </button>
    </div>
  );
});
