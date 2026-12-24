import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { UnknownPage } from "../../src/web/App";
import { ErrorBoundary } from "../../src/web/ErrorBoundary";
import { elementsOf } from "../helpers/elements";

/** What the boundary draws. The server renderer knows no boundaries, so the failed state is set here as React sets it. */
const drawn = (home: boolean, state: ErrorBoundary["state"]) => {
  const boundary = new ErrorBoundary({ home, children: <p>the screen</p> });
  boundary.state = state;
  return renderToStaticMarkup(<>{boundary.render()}</>);
};
const failed = () => ErrorBoundary.getDerivedStateFromError();

describe("R129: a screen that cannot be drawn", () => {
  it("R129: the screen is drawn as it is while nothing fails", () => {
    for (const home of [true, false]) expect(renderToStaticMarkup(<ErrorBoundary home={home}><p>the screen</p></ErrorBoundary>)).toBe("<p>the screen</p>");
  });

  it("R129, R174: a failure shows the text, the retry button and the link to the session list in place of the screen", () => {
    expect(drawn(false, failed())).toBe(
      '<main class="page"><h1 tabindex="-1">화면을 그리지 못했습니다.</h1><button type="button">다시 시도</button><p><a href="#/">세션 목록</a></p></main>',
    );
  });

  it("R129, R175: the session list, the first page, has no link to itself", () => {
    expect(drawn(true, failed())).toBe('<main class="page"><h1 tabindex="-1">화면을 그리지 못했습니다.</h1><button type="button">다시 시도</button></main>');
  });

  it("R173: its h1 takes the focus as the page comes, as on every other screen", () => {
    for (const page of [UnknownPage(), new ErrorBoundary({ home: true, children: null })]) {
      const element = page instanceof ErrorBoundary ? ((page.state = failed()), page.render()) : page;
      const h1 = elementsOf<{ ref(el: { focus(): void } | null): void }>(element, "h1")[0]!;
      let focused = 0;
      h1.props.ref({ focus: () => focused++ });
      expect(focused).toBe(1);
    }
  });

  it("R129: the retry button draws the screen again", () => {
    const boundary = new ErrorBoundary({ home: false, children: <p>the screen</p> });
    boundary.state = failed();
    boundary.setState = (next: unknown) => void (boundary.state = next as ErrorBoundary["state"]);
    boundary.retry();
    expect(renderToStaticMarkup(<>{boundary.render()}</>)).toBe("<p>the screen</p>");
  });
});
