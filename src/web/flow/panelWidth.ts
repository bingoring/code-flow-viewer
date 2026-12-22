// How wide the panel beside the diagram is and how its handle changes that (2-8 R241~R243). Pure.

/** The width of the screen and the size of its text, in px. */
export interface Room {
  grid: number;
  rem: number;
}

/** In rem: what the panel has at first, and the least it and the diagram keep. flow.css has the same numbers. */
const USUAL = 24;
const LEAST = 20;

/** How far an arrow key moves the edge, in px. */
const KEY_STEP = 16;

/** A pointer that moves no farther than this, in px, has pressed the handle and not dragged it. */
const PRESS = 3;

export const usualWidth = ({ rem }: Room): number => USUAL * rem;
export const narrowest = ({ rem }: Room): number => LEAST * rem;
export const widest = (room: Room): number => Math.max(narrowest(room), room.grid - LEAST * room.rem);

export const clampWidth = (width: number, room: Room): number => Math.round(Math.min(widest(room), Math.max(narrowest(room), width)));

/** R242: where a press on the handle goes from `now`: a wide panel back to the usual width, another one to half of the screen. */
export const pressedWidth = (now: number, room: Room): number => clampWidth(now > usualWidth(room) ? usualWidth(room) : room.grid / 2, room);

/** R242: where a key goes from `now`; null for a key that does nothing here. The panel is on the right: ← makes it wider. */
export function keyWidth(key: string, now: number, room: Room): number | null {
  switch (key) {
    case "ArrowLeft":
      return clampWidth(now + KEY_STEP, room);
    case "ArrowRight":
      return clampWidth(now - KEY_STEP, room);
    case "Home":
      return narrowest(room);
    case "End":
      return widest(room);
    default:
      return null;
  }
}

/** R242: one drag of the handle, from the press at `x` on a panel of the width `now` to the release. */
export class PanelDrag {
  private readonly x: number;
  private readonly start: number;
  private readonly room: Room;
  private moved = false;
  /** What the panel has now. */
  width: number;

  constructor(x: number, now: number, room: Room) {
    this.x = x;
    this.start = this.width = now;
    this.room = room;
  }

  move(x: number): number {
    const wider = this.x - x;
    if (Math.abs(wider) > PRESS) this.moved = true;
    if (this.moved) this.width = clampWidth(this.start + wider, this.room);
    return this.width;
  }

  /** What the panel has after the release. A drag that the browser breaks off keeps `width` instead. */
  release(): number {
    return this.moved ? this.width : pressedWidth(this.start, this.room);
  }
}
