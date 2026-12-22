// The left edge of the panel, which makes it wider and narrower (2-8 R241~R243).
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clampWidth, keyWidth, narrowest, PanelDrag, usualWidth, widest, type Room } from "./panelWidth";

/** R241: the width the user gave the panel, in every flow until the page is loaded again. Null as long as nobody has. */
const chosen: { width: number | null } = { width: null };

const roomOf = (grid: HTMLElement): Room => ({ grid: grid.clientWidth, rem: parseFloat(getComputedStyle(document.documentElement).fontSize) });

/** `onHold`: a drag has begun or ended. The diagram stays where it is in between (R243). */
export function PanelHandle({ onHold }: { onHold: (held: boolean) => void }) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<PanelDrag>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [width, setWidth] = useState(chosen.width);
  const [dragging, setDragging] = useState(false);
  const shown = room && clampWidth(width ?? usualWidth(room), room);
  const gridOf = (): HTMLElement => handle.current!.closest<HTMLElement>(".flow-grid")!;

  // Straight on the grid: a drag draws nothing of the screen again but this handle. The stylesheet has the limits too.
  const set = (next: number): void => {
    chosen.width = next;
    gridOf().style.setProperty("--panel", `${next}px`);
    setWidth(next);
  };

  useLayoutEffect(() => {
    const grid = gridOf();
    if (chosen.width !== null) grid.style.setProperty("--panel", `${chosen.width}px`);
    const measure = (): void => setRoom(roomOf(grid));
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  const onEnd = (): void => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
    onHold(false);
  };
  // Esc closes the panel in the middle of a drag, and nothing else would let the diagram go.
  const end = useRef(onEnd);
  useLayoutEffect(() => {
    end.current = onEnd;
  });
  useEffect(() => () => end.current(), []);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || !e.isPrimary || shown === null) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = new PanelDrag(e.clientX, shown, room!);
    setDragging(true);
    onHold(true);
  };
  const onPointerMove = (e: PointerEvent): void => {
    const now = drag.current;
    const was = now?.width;
    if (now && now.move(e.clientX) !== was) set(now.width);
  };
  const onPointerUp = (): void => {
    if (drag.current) set(drag.current.release());
    onEnd();
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    // With one of these an arrow is a key of the browser: it goes back a page.
    if (shown === null || e.altKey || e.ctrlKey || e.metaKey) return;
    const next = keyWidth(e.key, shown, room!);
    if (next === null) return;
    e.preventDefault();
    set(next);
  };

  return (
    <div
      className={dragging ? "panel-handle is-active" : "panel-handle"}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="세부 너비"
      aria-valuemin={room ? narrowest(room) : undefined}
      aria-valuemax={room ? widest(room) : undefined}
      aria-valuenow={shown ?? undefined}
      aria-valuetext={shown === null ? undefined : `${shown}픽셀`}
      ref={handle}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onEnd}
      onLostPointerCapture={onEnd}
      onKeyDown={onKeyDown}
    />
  );
}
