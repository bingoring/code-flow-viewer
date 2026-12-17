// What is selected in the diagram or the timeline, in full (2-5 R157~R161).
import { useRef } from "react";
import { ActivityPanel } from "./ActivityPanel";
import type { Selection } from "./FlowScreen";
import { PANEL_TITLE_ID, type PanelProps } from "./PanelParts";
import { StepPanel } from "./StepPanel";
import { WirePanel } from "./WirePanel";

export interface DetailPanelProps extends Omit<PanelProps, "titleRef"> {
  selection: Selection;
}

/** Something else selected is a new panel: it starts at the top, and what was opened or still being read in the old one is gone. */
export function DetailPanel(props: DetailPanelProps) {
  return <Panel key={JSON.stringify(props.selection)} {...props} />;
}

function Panel({ selection, onRetrySessionView, ...rest }: DetailPanelProps) {
  const title = useRef<HTMLHeadingElement>(null);
  const props: PanelProps = {
    ...rest,
    titleRef: title,
    onRetrySessionView: () => {
      // The button disappears; keep keyboard focus on an element that stays.
      title.current?.focus();
      onRetrySessionView();
    },
  };
  return (
    <aside className="panel" aria-labelledby={PANEL_TITLE_ID}>
      {selection.kind === "step" && <StepPanel {...props} stepId={selection.stepId} />}
      {selection.kind === "wire" && <WirePanel {...props} wireId={selection.wireId} />}
      {selection.kind === "activity" && <ActivityPanel {...props} seq={selection.seq} />}
    </aside>
  );
}
