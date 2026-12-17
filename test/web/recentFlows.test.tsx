import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RecentFlowsView } from "../../src/web/RecentFlows";

const flow = { flowId: 12, title: "Pay <b>now</b>", workspaceName: "shop", finishedAt: "2026-12-01T00:01:00Z", confirmedSteps: 3, countedSteps: 4 };
const html = (state: Parameters<typeof RecentFlowsView>[0]["state"]) => renderToStaticMarkup(<RecentFlowsView state={state} onRetry={() => {}} />);

describe("R131: RecentFlows", () => {
  it("R131: a flow is a link to its hash route with workspace name and N/M text, escaped", () => {
    const h = html({ kind: "ok", flows: [flow] });
    expect(h).toContain('href="#/flows/12"');
    expect(h).toContain("Pay &lt;b&gt;now&lt;/b&gt;");
    expect(h).toContain("shop");
    expect(h).toContain("3/4 단계 확인됨");
    expect(h).toContain("<h2");
    expect(h).toContain("최근 흐름");
  });
  it("R131: loading, empty, error and no session wording", () => {
    expect(html({ kind: "loading" })).toContain("최근 흐름을 불러오는 중입니다.");
    expect(html({ kind: "ok", flows: [] })).toContain("아직 분석한 흐름이 없습니다.");
    const e = html({ kind: "error" });
    expect(e).toContain("최근 흐름을 불러오지 못했습니다.");
    expect(e).toContain("다시 시도");
    expect(html({ kind: "no_session" })).toContain("화면을 열려면 열기 명령");
  });
});
