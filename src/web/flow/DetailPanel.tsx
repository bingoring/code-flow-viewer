// What is selected in the diagram or the timeline, in full (2-5 R157~R161).
import type { RefObject } from "react";
import type { StepExplanation } from "../../shared/api";
import { ActivityPanel } from "./ActivityPanel";
import type { Selection } from "./FlowScreen";
import { PanelHandle } from "./PanelHandle";
import { PANEL_TITLE_ID, type PanelProps } from "./PanelParts";
import { StepPanel } from "./StepPanel";
import { TriggerPanel } from "./TriggerPanel";
import { WirePanel } from "./WirePanel";

export interface DetailPanelProps extends PanelProps {
  selection: Selection;
  /** 2-14: of the selected step; null while it has none. */
  explanation: StepExplanation | null;
  titleRef: RefObject<HTMLHeadingElement | null>;
  /** The handle is dragged, or let go (R243). */
  onHold: (held: boolean) => void;
}

/**
 * Something else selected is a new panel: it starts at the top, and what was opened or still being read in the old one is
 * gone. The box around it stays, and with it the handle (R247).
 */
export function DetailPanel({ onHold, ...props }: DetailPanelProps) {
  return (
    <aside className="panel" aria-labelledby={PANEL_TITLE_ID}>
      {!props.full && <PanelHandle onHold={onHold} />}
      <Panel key={JSON.stringify(props.selection)} {...props} />
    </aside>
  );
}

function Panel({ selection, explanation, onRetrySessionView, ...rest }: Omit<DetailPanelProps, "onHold">) {
  const props: PanelProps = {
    ...rest,
    onRetrySessionView: () => {
      // The button disappears; keep keyboard focus on an element that stays.
      rest.titleRef.current?.focus();
      onRetrySessionView();
    },
  };
  return (
    <>
      {selection.kind === "step" && <StepPanel {...props} stepId={selection.stepId} explanation={explanation} />}
      {selection.kind === "wire" && <WirePanel {...props} wireId={selection.wireId} />}
      {selection.kind === "trigger" && <TriggerPanel {...props} stepId={selection.stepId} />}
      {selection.kind === "activity" && <ActivityPanel {...props} seq={selection.seq} />}
    </>
  );
}
