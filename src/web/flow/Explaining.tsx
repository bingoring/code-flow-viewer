// What the header has for the explanations of a flow (2-14 R484, R485): how far they are, the way to have them written and to stop that.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from "react";
import type { FlowGraph } from "../../shared/api";
import { failedAtOf, isNoSession, requestJson } from "../api";
import { useFocusKeeper, type AroundTable } from "../focusKeeper";
import { ReadFailed } from "../ReadFailed";
import type { FlowExtras, FlowReader } from "./data";
import { explainViewOf, NOTHING_TO_SAY, type ExplainView } from "./explainState";
import { RetryButton } from "./RetryButton";

export interface Explaining {
  /** Null until they come. */
  read: FlowExtras["explanations"];
  view: ExplainView;
  /** The confirm is open. */
  isOpen: boolean;
  /** `asked`: until the job is seen to have ended. */
  stop: "none" | "asked" | "failed";
  /** Opens the confirm, or closes it when it is open. */
  onToggle(): void;
  onStop(): void;
  onBusy(busy: boolean): void;
  onStarted(): void;
  onFocus(e: FocusEvent<HTMLElement>): void;
  onBlur(e: FocusEvent<HTMLElement>): void;
  onDrawn(): void;
  statusRef: RefObject<HTMLSpanElement | null>;
  buttonRef: RefObject<HTMLButtonElement | null>;
}

/** When the button or the confirm that had the focus goes, it goes to the title of the confirm, or of the flow. */
const EXPLAIN_AROUND: AroundTable = [[".confirm", "h2"]];
const NO_TITLE = { current: null };

export function useExplaining({ runId }: Pick<FlowGraph, "runId">, read: FlowExtras["explanations"], reader: Pick<FlowReader, "rereadExplanations" | "explainingStarted">, title: RefObject<HTMLHeadingElement | null> | undefined): Explaining {
  const [isOpen, setOpen] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [stop, setStop] = useState<Explaining["stop"]>("none");
  const statusRef = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const keeper = useFocusKeeper(title ?? NO_TITLE, EXPLAIN_AROUND);
  const view = read?.kind === "ok" ? explainViewOf(read.value) : NOTHING_TO_SAY;

  useLayoutEffect(() => keeper.check());
  // Begun elsewhere, or done: there is nothing to agree to any more. One that is sent waits for its answer.
  const isOver = view.kind !== "offer" && !isBusy;
  useEffect(() => {
    if (isOver) setOpen(false);
  }, [isOver]);
  // What is told has the focus after the start. When there is nothing more to tell, the focus would be on nothing one can see.
  const isSilent = read?.kind === "ok" && view.text === null;
  useLayoutEffect(() => {
    if (isSilent && statusRef.current !== null && document.activeElement === statusRef.current) title?.current?.focus();
  }, [isSilent, title]);
  const isRunning = view.kind === "running";
  useEffect(() => {
    if (!isRunning) setStop("none");
  }, [isRunning]);

  const onToggle = useCallback(() => {
    if (isBusy) return;
    if (isOpen) buttonRef.current?.focus();
    setOpen(!isOpen);
  }, [isOpen, isBusy]);
  const onStarted = useCallback(() => {
    statusRef.current?.focus();
    setOpen(false);
    reader.explainingStarted();
  }, [reader]);
  const isAsked = stop === "asked";
  const onStop = useCallback(() => {
    if (isAsked) return;
    setStop("asked");
    void requestJson(`/api/analyses/${encodeURIComponent(runId)}/explanations/cancel`, { method: "POST" }).then((res) => {
      // 409, 404: it has ended already. Without a session nothing can be pressed again, and the header of the app says so.
      const isOver = res.ok || res.status === 409 || res.status === 404 || isNoSession(res);
      if (!isOver) setStop("failed");
      reader.rereadExplanations();
    });
  }, [isAsked, runId, reader]);

  return { read, view, isOpen: isOpen && !isOver, stop, onToggle, onStop, onBusy: setBusy, onStarted, onFocus: keeper.onFocus, onBlur: keeper.onBlur, onDrawn: keeper.check, statusRef, buttonRef };
}

/** R484: what is told and the button for it. */
export function ExplainState({ explaining, onRetry }: { explaining: Explaining; onRetry: () => void }) {
  const { read, view, isOpen, stop, onToggle, onStop, onFocus, onBlur, statusRef, buttonRef } = explaining;
  const isFailed = read !== null && read.kind !== "ok";
  return (
    <span className="flow-part" onFocus={onFocus} onBlur={onBlur}>
      {/* Always there, so that what comes into it is announced. The buttons are no part of that. */}
      <span className="flow-note" role="status" tabIndex={-1} ref={statusRef}>{isFailed ? <ReadFailed text="코드 설명을 불러오지 못함" at={failedAtOf(read)} /> : view.text}</span>
      {isFailed && <RetryButton what="코드 설명" onRetry={onRetry} />}
      {view.kind === "running" && (
        <button key="stop" type="button" className="flow-button" aria-disabled={stop === "asked" ? "true" : undefined} onClick={onStop}><span className="visually-hidden">코드 설명 </span>멈추기</button>
      )}
      {view.kind === "running" && stop === "failed" && <span className="flow-note problem" role="alert">멈추지 못했습니다. 다시 누르세요.</span>}
      {view.kind === "offer" && <button key="offer" type="button" className="flow-button" aria-expanded={isOpen} ref={buttonRef} onClick={onToggle}>{view.button}</button>}
    </span>
  );
}
