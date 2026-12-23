import { describe, it, expect } from "vitest";
import { focusOnReturn, linkPressed } from "../../src/web/sessions/useListPlace";
import { ListPlaceKeeper, newListMemory, placeAt, scrollFor, type ListView, type RowBox } from "../../src/web/sessions/listPlace";

/** Rows of 100px, one below the other, from the top of a page of its own, as they stand in the window when it is scrolled to `y`. */
const rowsAt = (y: number, names = ["a", "b", "c", "d"], heights: Record<string, number> = {}): RowBox[] => {
  let from = 200 - y;
  return names.map((row) => {
    const top = from;
    from += heights[row] ?? 100;
    return { row, top, bottom: from };
  });
};
const EDGE = 50;

describe("R238: where the list is", () => {
  it("R238: the first row seen below the header, and how far its top is from the top of the window", () => {
    expect(placeAt(rowsAt(200), EDGE, 200)).toEqual({ row: "a", top: 0, y: 200 });
    expect(placeAt(rowsAt(320), EDGE, 320)).toEqual({ row: "b", top: -20, y: 320 }); // a ends at -20
    expect(placeAt(rowsAt(250), EDGE, 250)).toEqual({ row: "b", top: 50, y: 250 }); // a ends right at the header
  });

  it("R238: the top of the page is no row but the top", () => {
    expect(placeAt(rowsAt(0), EDGE, 0)).toEqual({ row: null, top: 0, y: 0 });
    expect(placeAt(rowsAt(-30), EDGE, -30)).toEqual({ row: null, top: 0, y: 0 }); // Safari pulls the page past its top
  });

  it("R238: below the last row it is the last one", () => {
    expect(placeAt(rowsAt(700), EDGE, 700)).toEqual({ row: "d", top: -200, y: 700 });
  });

  it("R238: without a row nothing is known", () => {
    expect(placeAt([], EDGE, 0)).toBeNull();
    expect(placeAt([], EDGE, 300)).toBeNull();
  });

  it("R238: no row after the one that is found is measured", () => {
    let measured = 0;
    const rows = function* () {
      for (const row of rowsAt(200)) {
        measured++;
        yield row;
      }
    };
    placeAt(rows(), EDGE, 200);
    expect(measured).toBe(1);
  });
});

describe("R239: back to that place", () => {
  it("R239: the row stands where it stood, also with more or fewer rows in front of it", () => {
    const place = { row: "b", top: -20, y: 320 };
    expect(scrollFor(place, rowsAt(0), 0)).toBe(320);
    expect(scrollFor(place, rowsAt(0, ["new", "a", "b", "c"]), 0)).toBe(420);
    expect(scrollFor(place, rowsAt(0, ["b", "c"]), 0)).toBe(220);
    expect(scrollFor(place, rowsAt(320), 320)).toBe(320);
  });

  it("R239: without the row the same number of pixels, and the top stays the top", () => {
    expect(scrollFor({ row: "gone", top: -20, y: 320 }, rowsAt(0), 0)).toBe(320);
    expect(scrollFor({ row: null, top: 0, y: 0 }, rowsAt(90), 90)).toBe(0);
  });
});

/** A page that scrolls: what it holds, and no further than its end. */
function fakePage(o: { rows?: string[]; heights?: Record<string, number>; window?: number } = {}) {
  const page = {
    rows: o.rows ?? ["a", "b", "c", "d", "e", "f"],
    heights: o.heights ?? ({} as Record<string, number>),
    y: 0,
    anchoring: true,
    get end() {
      return Math.max(0, 200 + this.rows.reduce((sum, r) => sum + (this.heights[r] ?? 100), 0) - (o.window ?? 300));
    },
  };
  const view: ListView = {
    rows: () => rowsAt(page.y, page.rows, page.heights),
    edge: () => EDGE,
    end: () => o.window ?? 300,
    y: () => page.y,
    scrollTo: (y) => void (page.y = Math.max(0, Math.min(page.end, y))),
    anchoring: (on) => void (page.anchoring = on),
  };
  return { page, view };
}

describe("R237, R239: the keeper of the place", () => {
  /** The list was left at row b, by its link to flow 3, and is drawn again. */
  const left = (memory = newListMemory()) => {
    const { page, view } = fakePage();
    const keeper = new ListPlaceKeeper(view, memory);
    page.y = 320;
    keeper.scrolled();
    keeper.pressed({ row: "b", href: "#/flows/3" });
    return memory;
  };

  it("R238: a scroll and a press are noted", () => {
    const memory = left();
    expect(memory.place).toEqual({ row: "b", top: -20, y: 320 });
    expect(memory.pressed).toEqual({ row: "b", href: "#/flows/3" });
  });

  it("R238: a press without a scroll before it notes the top", () => {
    const memory = newListMemory();
    new ListPlaceKeeper(fakePage().view, memory).pressed({ row: "a", href: "#/flows/3" });
    expect(memory.place).toEqual({ row: null, top: 0, y: 0 });
  });

  it("R238: what the browser does to the empty page while the list is read changes nothing", () => {
    const memory = left();
    const before = { ...memory };
    const { page, view } = fakePage({ rows: [] });
    const keeper = new ListPlaceKeeper(view, memory);
    page.y = 0;
    keeper.scrolled();
    expect(memory).toEqual(before);
  });

  it("R239: the place comes back, and drawing it twice forgets nothing (StrictMode)", () => {
    const memory = left();
    for (let i = 0; i < 2; i++) {
      const { page, view } = fakePage();
      new ListPlaceKeeper(view, memory).restore();
      expect(page.y).toBe(320);
    }
    expect(memory.pressed).toEqual({ row: "b", href: "#/flows/3" });
  });

  it("R239, R240: it tells the row it stands at: the same one, or the one that is there when that went", () => {
    const at = (rows: string[], memory = left()) => new ListPlaceKeeper(fakePage({ rows }).view, memory).restore()?.row;
    expect(at(["a", "b", "c", "d", "e", "f"])).toBe("b");
    expect(at(["a", "x", "c", "d", "e", "f"])).toBe("x");
    expect(at(["a", "b"])).toBe("b"); // not there yet, but on the way
    expect(at([])).toBeNull();
    const top = newListMemory();
    new ListPlaceKeeper(fakePage().view, top).pressed(null);
    expect(at(["a", "b", "c", "d"], top)).toBeNull();
  });

  it("R239: a list that is still too short is followed as it grows, and the note stays that of the place", () => {
    const memory = left();
    const { page, view } = fakePage({ rows: ["a", "b"] });
    const keeper = new ListPlaceKeeper(view, memory);
    keeper.restore();
    expect(page.y).toBe(100); // as far as it goes
    keeper.scrolled(); // the event of our own scroll
    expect(memory.place).toEqual({ row: "b", top: -20, y: 320 });
    page.heights = { b: 500 };
    expect(keeper.resized()).toBe(true);
    expect(page.y).toBe(320);
  });

  it("R239: a flow list that opens above the place does not push it away", () => {
    const memory = left();
    const { page, view } = fakePage();
    const keeper = new ListPlaceKeeper(view, memory);
    keeper.restore();
    page.heights = { a: 180 };
    keeper.resized();
    expect(page.y).toBe(400);
  });

  it("R239: once the user scrolls the list stays where it is put, and that is the new place", () => {
    const memory = left();
    const { page, view } = fakePage();
    const keeper = new ListPlaceKeeper(view, memory);
    keeper.restore();
    page.y = 420;
    keeper.scrolled();
    page.heights = { a: 180 };
    expect(keeper.resized()).toBe(false); // R240: nor does the focus go on to a link that is read late
    expect(page.y).toBe(420);
    expect(memory.place).toEqual({ row: "c", top: -20, y: 420 });
    expect(memory.pressed).toBeNull(); // R240: the row that was pressed may be far away by now
  });

  it("R239: the browser does not keep the place too: it is held by the one or by the other", () => {
    const { page, view } = fakePage();
    const keeper = new ListPlaceKeeper(view, left());
    expect(page.anchoring).toBe(true);
    keeper.restore();
    expect(page.anchoring).toBe(false);
    keeper.resized();
    keeper.scrolled(); // the event of our own scroll
    expect(page.anchoring).toBe(false);
    page.y = 420;
    keeper.scrolled();
    expect(page.anchoring).toBe(true);
    keeper.restore();
    keeper.release(); // also what the list does when it goes: the next screen is as it was
    expect(page.anchoring).toBe(true);
  });

  it("R239: a press or a key lets go too, before anything has moved", () => {
    const { page, view } = fakePage();
    const keeper = new ListPlaceKeeper(view, left());
    keeper.restore();
    keeper.release();
    page.heights = { a: 180 };
    keeper.resized();
    expect(page.y).toBe(320);
  });

  it("R238: a press right after a scroll notes the new place, before the event of the scroll has come", () => {
    const memory = left();
    const { page, view } = fakePage();
    const keeper = new ListPlaceKeeper(view, memory);
    keeper.restore();
    page.y = 420;
    keeper.pressed({ row: "c", href: "#/flows/4" });
    expect(memory.place).toEqual({ row: "c", top: -20, y: 420 });
  });

  it("R240: a link that is in no row leaves no row", () => {
    const memory = left();
    new ListPlaceKeeper(fakePage().view, memory).pressed(null);
    expect(memory.pressed).toBeNull();
  });

  it("R238, R239: the row that was pressed is the one that comes back to its place, wherever it and the first row have gone", () => {
    const memory = newListMemory();
    const { page, view } = fakePage();
    const keeper = new ListPlaceKeeper(view, memory);
    page.y = 320;
    keeper.scrolled();
    keeper.pressed({ row: "d", href: "#/flows/3" });
    expect(memory.place).toEqual({ row: "d", top: 180, y: 320 });
    const back = (rows: string[]) => {
      const { page, view } = fakePage({ rows });
      expect(new ListPlaceKeeper(view, memory).restore()?.row).toBe("d");
      const { top, bottom } = [...view.rows()].find(({ row }) => row === "d")!;
      return { y: page.y, seen: top >= EDGE && bottom <= 300 };
    };
    expect(back(["a", "b", "c", "d", "e", "f"])).toEqual({ y: 320, seen: true });
    // b, the first row seen, was used meanwhile and went to the top: the list does not go up with it.
    expect(back(["b", "a", "c", "d", "e", "f"])).toEqual({ y: 320, seen: true });
    // So was d itself.
    expect(back(["d", "a", "b", "c", "e", "f"])).toEqual({ y: 20, seen: true });
  });

  it("R238, R239: pressed at the top, the list comes back at the top, and only as far down as it takes to see that row", () => {
    const memory = newListMemory();
    new ListPlaceKeeper(fakePage().view, memory).pressed({ row: "a", href: "#/flows/3" });
    const back = (rows: string[], heights: Record<string, number> = {}) => {
      const { page, view } = fakePage({ rows, heights });
      const keeper = new ListPlaceKeeper(view, memory);
      keeper.restore();
      const { top, bottom } = [...view.rows()].find(({ row }) => row === "a") ?? { top: NaN, bottom: NaN };
      return { page, keeper, at: { y: page.y, top, bottom } };
    };
    expect(back(["a", "b", "c", "d", "e", "f"]).at).toEqual({ y: 0, top: 200, bottom: 300 });
    // Three others were used meanwhile and went above it: it would be below the window, which ends at 300.
    const down = back(["b", "c", "d", "a", "e", "f"]);
    expect(down.at).toEqual({ y: 300, top: 200, bottom: 300 });
    // Its flows are read late: it is followed as it grows, and its title does not go under the header.
    down.page.heights = { a: 200 };
    down.keeper.resized();
    expect(down.page.y).toBe(400);
    down.page.heights = { a: 900 };
    down.keeper.resized();
    expect(down.page.y).toBe(450);
    expect(back(["b", "c", "d"]).page.y).toBe(0); // the row is gone
  });

  it("R238: a press at the top of the page is still the top", () => {
    const memory = newListMemory();
    new ListPlaceKeeper(fakePage().view, memory).pressed({ row: "a", href: "#/flows/3" });
    expect(memory.place).toEqual({ row: null, top: 0, y: 0 });
  });

  it("R239: a first visit has no place to go back to", () => {
    const { page, view } = fakePage();
    page.y = 40;
    expect(new ListPlaceKeeper(view, newListMemory()).restore()).toBeNull();
    expect(page.y).toBe(40);
  });
});

describe("R237: what else is kept", () => {
  it("R237: the filter, the pages and the open flow lists start empty, without an open confirm", () => {
    expect(newListMemory()).toEqual({ filter: { workspaceId: null, query: "" }, pages: 1, openFlows: new Set(), place: null, pressed: null });
  });
});

describe("R240: which link was pressed, and what takes the focus on the way back", () => {
  const link = (href: string, fold: object | null = null) => ({ getAttribute: (name: string) => (name === "href" ? href : null), href, closest: () => fold });
  const row = (o: { links?: string[]; button?: boolean } = {}) => {
    const title = { name: "title" };
    const button = o.button ? { name: "button" } : null;
    const el = { querySelectorAll: () => (o.links ?? []).map((href) => link(href)), querySelector: (s: string) => (s === "h3" ? title : button) };
    return { el, title, button };
  };
  const rootOf = (rows: Record<string, ReturnType<typeof row>>) => ({ getElementById: (id: string) => (rows[id] ? { ...rows[id].title, closest: () => rows[id]!.el } : null) }) as unknown as Document;

  it("R240: a plain press on a link in a row; none for a press that opens another tab or is on no link", () => {
    const inRow = { closest: () => ({ ...link("#/flows/3"), closest: () => ({ querySelector: () => ({ id: "session-1-x" }) }) }) };
    const event = (o: object = {}) => ({ button: 0, target: inRow, ...o }) as unknown as MouseEvent;
    expect(linkPressed(event())).toEqual({ row: "session-1-x", href: "#/flows/3" });
    expect(linkPressed(event({ target: { closest: () => ({ ...link("#/settings"), closest: () => null }) } }))).toBeNull();
    for (const o of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { target: { closest: () => null } }]) expect(linkPressed(event(o))).toBeUndefined();
  });

  it("R240: the same link, else the button of the flows, else the title of the row", () => {
    const pressed = { row: "r", href: "#/flows/3" };
    const has = (o: Parameters<typeof row>[0]) => {
      const r = row(o);
      return { r, found: focusOnReturn(rootOf({ r }), pressed, "other") };
    };
    expect(has({ links: ["#/analyses/1", "#/flows/3"], button: true }).found).toMatchObject({ href: "#/flows/3" });
    const flows = has({ links: ["#/analyses/1"], button: true });
    expect(flows.found).toBe(flows.r.button);
    const bare = has({});
    expect(bare.found).toBe(bare.r.title);
  });

  it("R240: the fold around the link that was pressed is opened, and no other", () => {
    const opened: string[] = [];
    const foldOf = (name: string) => ({ setAttribute: (attribute: string) => opened.push(`${name} ${attribute}`) });
    const el = { querySelectorAll: () => [link("#/flows/1", foldOf("first")), link("#/flows/3", foldOf("second"))], querySelector: () => null };
    const root = { getElementById: () => ({ closest: () => el }) } as unknown as Document;
    expect(focusOnReturn(root, { row: "r", href: "#/flows/3" }, null)).toMatchObject({ href: "#/flows/3" });
    expect(opened).toEqual(["second open"]);
  });

  it("R240: without the row that was pressed the title of the row the list stands at, and nothing at the top", () => {
    const at = row();
    expect(focusOnReturn(rootOf({ at }), { row: "gone", href: "#/flows/3" }, "at")).toMatchObject({ name: "title" });
    expect(focusOnReturn(rootOf({ at }), null, "at")).toMatchObject({ name: "title" });
    expect(focusOnReturn(rootOf({ at }), null, null)).toBeNull();
  });
});
