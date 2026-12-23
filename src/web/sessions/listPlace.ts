// R237-R240: the session list keeps its place while another screen is shown. It lives in the memory of the page: a reload
// forgets it, and the browser's storage is not used (R133). The choices are pure and the keeper works on a ListView, so
// both are tested without a DOM; useListPlace puts them on the page.
import type { SessionFilter } from "./SessionFilters";

/** `row` is the id of the title of the first row seen below the header, or of the one with the link that was pressed, `top` its distance from the top of the window. Null: the top of the page. */
export interface ListPlace {
  row: string | null;
  top: number;
  y: number;
}

/** The link that led away, and the row it is in. */
export interface PressedLink {
  row: string;
  href: string;
}

export interface ListMemory {
  filter: SessionFilter;
  pages: number;
  openFlows: ReadonlySet<string>;
  place: ListPlace | null;
  pressed: PressedLink | null;
}

export const newListMemory = (): ListMemory => ({ filter: { workspaceId: null, query: "" }, pages: 1, openFlows: new Set(), place: null, pressed: null });

/** A row in the window. */
export interface RowBox {
  row: string;
  top: number;
  bottom: number;
}

/** R238: the place of a list scrolled to `y`, under a header that ends at `edge`. Null without a row. */
export function placeAt(rows: Iterable<RowBox>, edge: number, y: number): ListPlace | null {
  let last: RowBox | null = null;
  for (const box of rows) {
    last = box;
    if (y <= 0 || box.bottom > edge) break;
  }
  if (last === null) return null;
  return y <= 0 ? { row: null, top: 0, y: 0 } : { row: last.row, top: last.top, y };
}

/** R239: how far to scroll for `place`, from a list scrolled to `y`. */
export function scrollFor(place: ListPlace, rows: Iterable<RowBox>, y: number): number {
  if (place.row !== null) for (const { row, top } of rows) if (row === place.row) return y + top - place.top;
  return place.y;
}

/**
 * R239: how far to scroll for the top of the list, from a list scrolled to `y`. The top stays the top, but the row that was
 * pressed there may be below the window by now (R186), and the focus comes back to it (R240): then just far enough to see it.
 */
export function scrollForTop(pressed: PressedLink | null, rows: Iterable<RowBox>, edge: number, end: number, y: number): number {
  if (pressed !== null) for (const { row, top, bottom } of rows) if (row === pressed.row) return Math.max(0, Math.min(y + bottom - end, y + top - edge));
  return 0;
}

/** What the keeper needs of the page. */
export interface ListView {
  /** The rows in the window, from the first one; measured as they are asked for. */
  rows(): Iterable<RowBox>;
  /** Where the header ends. */
  edge(): number;
  /** Where the window ends. */
  end(): number;
  y(): number;
  scrollTo(y: number): void;
  /** Whether the browser may scroll by itself to keep in place what is seen (scroll anchoring). */
  anchoring(on: boolean): void;
}

export class ListPlaceKeeper {
  /** While the list is held at a place: where that put the page. A scroll to anywhere else is the user's. */
  private held: { place: ListPlace; y: number } | null = null;

  constructor(
    private readonly view: ListView,
    private readonly memory: ListMemory,
  ) {}

  /** Two of them must not keep the place at once: the browser would go by another row, and its scroll would pass for the user's. */
  private hold(held: { place: ListPlace; y: number } | null): void {
    if ((held === null) !== (this.held === null)) this.view.anchoring(held === null);
    this.held = held;
  }

  /** Not on the way out: the page may be scrolled for the next screen by then. False without a row. */
  private note(): boolean {
    const place = placeAt(this.view.rows(), this.view.edge(), this.view.y());
    if (place) this.memory.place = place;
    return place !== null;
  }

  private atHeld(): boolean {
    return this.held !== null && Math.abs(this.view.y() - this.held.y) <= 1;
  }

  scrolled(): void {
    if (this.atHeld()) return;
    this.hold(null);
    if (this.note()) this.memory.pressed = null;
  }

  /** R240: a link of the page was pressed; null when it is in no row. The event of a scroll just before it may still be on its way. */
  pressed(link: PressedLink | null): void {
    if (!this.atHeld()) this.note();
    this.memory.pressed = link;
    // R238: a session used meanwhile goes up the list (R186), be it this one or the first one seen. The focus comes back to
    // this one, so it is this one that has to be in sight.
    if (link === null || this.memory.place === null || this.memory.place.row === null) return;
    for (const { row, top } of this.view.rows()) if (row === link.row) this.memory.place = { row, top, y: this.view.y() };
  }

  /** R239: puts the list back and holds it there. What it returns names the row it stands at now (null at the top); null when there is no place to go back to. */
  restore(): Pick<ListPlace, "row"> | null {
    const { place } = this.memory;
    if (place === null) return null;
    this.hold({ place, y: 0 });
    this.resized();
    const { view } = this;
    const same = [...view.rows()].some(({ row }) => row === place.row);
    return same ? place : (placeAt(view.rows(), view.edge(), view.y()) ?? { row: null });
  }

  /** The list became higher or lower, as when a flow list is read late. False once the list is the user's. */
  resized(): boolean {
    if (this.held === null) return false;
    const { view } = this;
    const { place } = this.held;
    view.scrollTo(place.row === null ? scrollForTop(this.memory.pressed, view.rows(), view.edge(), view.end(), view.y()) : scrollFor(place, view.rows(), view.y()));
    this.held.y = view.y();
    return true;
  }

  /** The user does something, or the list goes: it is not held any more. */
  release(): void {
    this.hold(null);
  }
}
