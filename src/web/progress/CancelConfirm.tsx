// R209, R228: the cancel confirm of the progress screen, drawn from its state (cancel.ts). It opens right under 「분석 취소」.
import { useId, type KeyboardEvent, type Ref } from "react";
import { CANCEL_FAILED_TEXT, CANCEL_TITLE, cancelBody, cancelEscape, type CancelAction, type CancelState } from "./cancel";

/** Its h4 title takes the focus; Escape and 「계속 분석」 close it, but not while it sends. */
export function CancelConfirm(props: {
  state: CancelState;
  completedCalls: number;
  titleRef?: Ref<HTMLHeadingElement>;
  onAction(a: CancelAction): void;
  onSend(): void;
}) {
  const { state, completedCalls, titleRef, onAction, onSend } = props;
  const titleId = useId();
  const sending = state.kind === "sending";
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const action = cancelEscape({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.nativeEvent.keyCode });
    if (action) onAction(action);
  };
  return (
    <section className="confirm" aria-labelledby={titleId} onKeyDown={onKeyDown}>
      <h4 id={titleId} tabIndex={-1} ref={titleRef}>
        {CANCEL_TITLE}
      </h4>
      <p>{cancelBody(completedCalls)}</p>
      {state.kind === "failed" && <p role="alert">{CANCEL_FAILED_TEXT}</p>}
      <div className="actions">
        {/* R228: sending, both keep their place and the focus; a press does nothing. */}
        <button className="danger" type="button" aria-disabled={sending ? "true" : undefined} onClick={sending ? undefined : onSend}>
          분석 취소
        </button>
        <button className="secondary" type="button" aria-disabled={sending ? "true" : undefined} onClick={() => onAction({ type: "close" })}>
          계속 분석
        </button>
      </div>
    </section>
  );
}
