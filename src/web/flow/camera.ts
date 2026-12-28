// Where the flow screen looks (2-5 R163). Pure: layout coordinates and a viewport in, a viewport out.
import type { Box } from "./layout";

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Room kept around what the camera shows; the right side keeps the zoom buttons clear. */
export const MARGIN = 24;
export const MARGIN_RIGHT = 64;
export const MIN_ZOOM = 0.7;
/** Room above the title of a part that is at the top of the canvas (2-13 R442). */
export const HEAD_MARGIN = 8;
/** Where the focus card's middle goes when the flow does not fit, as a share of the width. */
const FOCUS_AT = 0.72;
/** Moves below this many px are rounding. */
const EPSILON = 1e-6;

/**
 * R163: the first view. The whole flow when it fits at 70% or more, else the focus card (the first card without an
 * error one) at 70% or more. Call `revealViewport` on the focus card afterwards so that the zoom buttons do not cover it.
 * With `fill`, for a flow of several parts, one that is taller than the canvas leaves no more room free above and below
 * it than the margins (2-13 R441).
 */
export function startViewport(bounds: Rect, focusBox: Box | null, size: Size, fill = false): Viewport {
  const fitHeight = (size.height - MARGIN) / bounds.height;
  // The whole flow has to clear the left margin and the zoom buttons, so that revealing a card afterwards moves nothing sideways.
  const fit = Math.min(1, (size.width - MARGIN - MARGIN_RIGHT) / bounds.width, fitHeight);
  const whole = fit >= MIN_ZOOM;
  const zoom = whole ? fit : Math.min(1, Math.max(MIN_ZOOM, fitHeight));
  const leftEdge = MARGIN - bounds.x * zoom;
  const x = whole || focusBox === null ? leftEdge : Math.min(leftEdge, size.width * FOCUS_AT - (focusBox.x + focusBox.width / 2) * zoom);
  const centered = (size.height - bounds.height * zoom) / 2 - bounds.y * zoom;
  const y = zoom <= fitHeight || focusBox === null ? centered : size.height / 2 - (focusBox.y + focusBox.height / 2) * zoom;
  if (!fill || zoom <= fitHeight) return { x, y, zoom };
  const lowest = HEAD_MARGIN - bounds.y * zoom;
  const highest = size.height - MARGIN - (bounds.y + bounds.height) * zoom;
  return { x, y: Math.min(lowest, Math.max(highest, y)), zoom };
}

/** One axis: how far to move so that [from, to] lies inside [low, high]; a span wider than the room is aligned to `low`. */
function shiftOf(from: number, to: number, low: number, high: number): number {
  const shift = to - from > high - low || from < low ? low - from : to > high ? high - to : 0;
  // A box that was just revealed sits on the margin up to rounding: that is no move.
  return Math.abs(shift) < EPSILON ? 0 : shift;
}

/** Room kept above and below what the camera shows. */
export interface Room {
  top: number;
  bottom: number;
}

/**
 * R163: the viewport that brings `box` (a card, a child line or a "?") inside the margins, moved by just as much as
 * needed; null when it is inside already. The zoom stays.
 */
export function revealViewport(box: Rect, viewport: Viewport, size: Size, { top, bottom }: Room = { top: MARGIN, bottom: MARGIN }): Viewport | null {
  const { x, y, zoom } = viewport;
  const dx = shiftOf(box.x * zoom + x, (box.x + box.width) * zoom + x, MARGIN, size.width - MARGIN_RIGHT);
  const dy = shiftOf(box.y * zoom + y, (box.y + box.height) * zoom + y, top, size.height - bottom);
  return dx === 0 && dy === 0 ? null : { x: x + dx, y: y + dy, zoom };
}

/** R163: whether any part of `box` is on the canvas. */
export function isInView(box: Rect, { x, y, zoom }: Viewport, size: Size): boolean {
  const left = box.x * zoom + x;
  const top = box.y * zoom + y;
  return left < size.width && left + box.width * zoom > 0 && top < size.height && top + box.height * zoom > 0;
}
