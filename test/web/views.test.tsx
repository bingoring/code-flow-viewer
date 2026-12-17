import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { FlowScreenView } from "../../src/web/flow/FlowScreen";
import { UnknownPage } from "../../src/web/App";

const view = (state: Parameters<typeof FlowScreenView>[0]["state"]) => renderToStaticMarkup(<FlowScreenView state={state} onRetry={() => {}} />);

describe("R130: FlowScreen reading states", () => {
  it("R130: loading", () => expect(view({ kind: "loading" })).toContain('<p role="status">흐름을 불러오는 중입니다.</p>'));
  it("R130: 401", () => expect(view({ kind: "no_session" })).toContain("화면을 열려면 열기 명령을 실행하세요."));
  it("R130: 404 has the text and the link to the first page", () => {
    const h = view({ kind: "not_found" });
    expect(h).toContain("흐름을 찾을 수 없습니다.");
    expect(h).toContain('<a href="#/">첫 화면</a>');
  });
  it("R130: other failures have the text and a retry button", () => {
    const h = view({ kind: "error" });
    expect(h).toContain("흐름을 불러오지 못했습니다.");
    expect(h).toContain('<button type="button">다시 시도</button>');
  });
});

describe("R129: unknown page", () => {
  it("R129: text and the link to the first page", () => {
    const h = renderToStaticMarkup(<UnknownPage />);
    expect(h).toContain("주소에 맞는 화면이 없습니다.");
    expect(h).toContain('<a href="#/">첫 화면</a>');
  });
});
