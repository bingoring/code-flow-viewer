import { afterEach, describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { AnalysisRunDetail, FlowGraph, FlowListItem, SessionViewResponse } from "../../src/shared/api";
import { NO_EXTRAS, type FlowExtras } from "../../src/web/flow/data";
import { FlowCanvas } from "../../src/web/flow/FlowCanvas";
import { FlowScreenView, SkipButton, type State } from "../../src/web/flow/FlowScreen";
import { layoutFlow } from "../../src/web/flow/layout";
import { buildFlowModel, visibleFlow } from "../../src/web/flow/model";
import { Timeline } from "../../src/web/flow/Timeline";
import { App, UnknownPage } from "../../src/web/App";
import { entry, flowGraph, shopGraph, step } from "../helpers/flowGraph";
import { textOf } from "../helpers/html";
import { FAILED_AT } from "./readFailure";

const view = (state: State, extras: FlowExtras = NO_EXTRAS) => renderToStaticMarkup(<FlowScreenView state={state} extras={extras} onRetry={() => {}} onRetryPart={() => {}} explanationReader={{ rereadExplanations: () => {}, explainingStarted: () => {} }} />);
const never = new Promise<never>(() => {});
const loaded = (flow: FlowGraph): State => ({
  kind: "ok", graph: { flow, verdicts: { scope: "main", stepVerdicts: {}, confirmedSteps: 0, countedSteps: 0 } }, run: { kind: "error", at: FAILED_AT }, codeStatus: never, sessionView: never, explanations: never, latest: never,
});

describe("R130: FlowScreen reading states", () => {
  it("R130: loading", () => expect(view({ kind: "loading" })).toContain('<p role="status">흐름을 불러오는 중입니다.</p>'));
  it("R130: 401", () => expect(view({ kind: "no_session" })).toContain('<p role="status">화면을 열려면 열기 명령(/code-flow-viewer:open)을 실행하세요.</p>'));
  it("R130, R174: 404 has the text and the link to the session list", () => {
    const h = view({ kind: "not_found" });
    expect(h).toContain("흐름을 찾을 수 없습니다.");
    expect(h).toContain('<a href="#/">세션 목록</a>');
  });
  it("R130, R236: other failures have the text, a retry button and then the link to the session list", () => {
    const h = view({ kind: "error", at: FAILED_AT });
    expect(h).toContain("흐름을 불러오지 못했습니다.");
    expect(h).toContain('<button type="button">다시 시도</button><p><a href="#/">세션 목록</a></p>');
  });
});

describe("R130: FlowScreen with a flow", () => {
  const FAILED = "코드가 바뀌었는지 확인하지 못함";

  it("R130: the header, the diagram and the timeline, one below the other", () => {
    expect(view(loaded(shopGraph()))).toMatch(/<h1.*class="flow-canvas".*세션이 한 일/);
  });

  it("R130: a flow without steps says so instead of drawing an empty canvas", () => {
    const html = view(loaded(flowGraph({})));
    expect(textOf(html)).toContain("이 흐름에는 단계가 없습니다.");
    expect(html).not.toContain("flow-canvas");
    expect(html).toContain("<h1");
    expect(html).toContain("세션이 한 일");
  });

  it("R130: what comes later fills the header and the timeline, and nothing is claimed before", () => {
    const before = view(loaded(shopGraph()));
    expect(before).not.toMatch(/<time/);
    expect(before).not.toContain(FAILED);
    const activities: SessionViewResponse["activities"] = [{ seq: 2, at: "2026-07-03T05:02:00.000Z", actor: { kind: "main" }, toolName: "Read", inputPreview: "", result: "ok" }];
    const after = view(loaded(shopGraph()), { ...NO_EXTRAS, codeStatus: { kind: "error", at: FAILED_AT }, sessionView: { kind: "ok", value: { activities, edits: [], unmappedEdits: 2, otherActivities: 3 } } });
    expect(after).toContain(FAILED);
    expect(after).toContain('<time dateTime="2026-07-03T05:02:00.000Z">');
    expect(after).toContain("이 흐름과 이어지지 않은 작업 3개");
    expect(after).toContain("이 분석에 쓰지 않은 폴더의 수정 2개는 보이지 않음");
  });

  it("R130: the run counts as it was read last, not as it came with the flow", () => {
    const NO_RUN = "실행 정보를 불러오지 못함";
    const run = { id: "run", warnings: ["a warning"], codeState: null } as unknown as AnalysisRunDetail;
    expect(view(loaded(shopGraph()), { ...NO_EXTRAS, run: { kind: "error", at: FAILED_AT } })).toContain(NO_RUN);
    expect(view(loaded(shopGraph()))).not.toContain(NO_RUN);
    const read = view(loaded(shopGraph()), { ...NO_EXTRAS, run: { kind: "ok", value: { analysis: run } } });
    expect(read).toContain("<li>a warning</li>");
    expect(read).not.toContain(NO_RUN);
  });

  it("R132: the latest flows of the session reach the header of a superseded flow", () => {
    const latest = [{ id: 9, title: "newer flow", status: "latest" }] as FlowListItem[];
    expect(view(loaded({ ...shopGraph(), status: "superseded" }), { ...NO_EXTRAS, latest })).toContain('<a href="#/flows/9">newer flow</a>');
  });

  it("R130: a session view that failed is said in the timeline, with a button, and only there", () => {
    const html = view(loaded(shopGraph()), { ...NO_EXTRAS, sessionView: { kind: "error", at: FAILED_AT } });
    const timeline = html.slice(html.indexOf('id="timeline-title"'));
    for (const text of ["세션 기록을 불러오지 못했습니다.", "다시 시도</button>"]) {
      expect(timeline).toContain(text);
      expect(html.split(text)).toHaveLength(2);
    }
    expect(view(loaded(shopGraph()))).not.toContain("세션 기록을 불러오지 못했습니다.");
  });
});

describe("R235: no 「·」 on the flow screen", () => {
  it("R235: the header, the diagram and the timeline, also with everything that comes later", () => {
    const at = "2026-07-03T05:02:00.000Z";
    const activities = [1, 2, 3].map((seq) => ({ seq, at, actor: { kind: "main" as const }, toolName: "Read", inputPreview: "", result: "error" as const }));
    for (const flow of [shopGraph(), flowGraph({})])
      for (const extras of [NO_EXTRAS, { ...NO_EXTRAS, sessionView: { kind: "ok" as const, value: { activities, edits: [], unmappedEdits: 2, otherActivities: 3 } } }]) expect(view(loaded(flow), extras)).not.toContain("·");
  });
});

describe("R156: FlowScreen before anything is selected", () => {
  it("R156: there is no panel", () => {
    expect(view(loaded(shopGraph()))).not.toContain("<aside");
  });
});

describe("R139, R164: the flow screen puts its parts together", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("R139: the toggle of the path with the error step is on from the start, the other one is off", () => {
    const toggles = (errorStepId: number) => {
      const steps = [step(1), step(2, "r", { error: errorStepId === 2 }), step(3, "r", { error: errorStepId === 3 })];
      const html = view(loaded(flowGraph({ steps, entries: [entry(1, "main"), entry(2, "other")] })));
      return [...html.matchAll(/aria-pressed="(\w+)">(다른 진입 경로|떨어진 단계)/g)].map((m) => [m[2], m[1]]);
    };
    expect(toggles(2)).toEqual([["다른 진입 경로", "true"], ["떨어진 단계", "false"]]);
    expect(toggles(3)).toEqual([["다른 진입 경로", "false"], ["떨어진 단계", "true"]]);
  });

  it("R164: a button to the timeline stands between the header and the diagram, and it is no link", () => {
    expect(view(loaded(shopGraph()))).toMatch(/<\/header><button type="button"[^>]*>세션이 한 일로 건너뛰기<\/button><div class="flow-canvas"/);
    expect(view(loaded(flowGraph({})))).not.toContain("건너뛰기");
  });

  it("R164: a press on it moves the focus to the title of the timeline", () => {
    const focus = vi.fn();
    vi.stubGlobal("document", { getElementById: (id: string) => (id === "timeline-title" ? { focus } : null) });
    SkipButton({}).props.onClick();
    expect(focus).toHaveBeenCalledOnce();
  });

  it("R244: under a panel that is opened to the full the button, the diagram and the timeline are inert; nothing is without one", () => {
    const flow = shopGraph();
    const model = buildFlowModel(flow, null);
    const { cards, wires } = visibleFlow(model, { showOther: false, showDetached: false });
    const layout = layoutFlow(model.lanes, cards.map((c) => ({ id: c.id, lane: c.lane, scope: c.scope, height: 64 })), wires);
    const parts = (covered: boolean) => [
      renderToStaticMarkup(<SkipButton covered={covered} />),
      renderToStaticMarkup(<FlowCanvas flow={flow} model={model} layout={layout} selection={null} openGroups={new Set()} repoName={(k) => k} onSelect={() => {}} onClose={() => {}} onToggleGroup={() => {}} covered={covered} />),
      renderToStaticMarkup(<Timeline flow={flow} items={model.timeline} sessionView={null} onRetrySessionView={() => {}} selection={null} onSelect={() => {}} covered={covered} />),
    ];
    for (const html of parts(true)) expect(html).toMatch(/^<\w+[^>]* inert=""/);
    for (const html of parts(false)) expect(html).not.toContain("inert");
    expect(view(loaded(flow))).not.toContain("inert");
  });

  it("R166: the grid is inside the element its width is measured on", () => {
    expect(view(loaded(shopGraph()))).toMatch(/^<main class="flow-screen"[^>]*><div class="flow-grid">/);
  });
});

describe("R129: unknown page", () => {
  it("R129, R174: text and the link to the session list", () => {
    const h = renderToStaticMarkup(<UnknownPage />);
    expect(h).toContain('<h1 tabindex="-1">주소에 맞는 화면이 없습니다.</h1>');
    expect(h).toContain('<a href="#/">세션 목록</a>');
  });
});

describe("R174: the flow screen leads back to the session list", () => {
  it("R174: the header of a flow starts with the link 「세션 목록」, above the title", () => {
    for (const flow of [shopGraph(), flowGraph({})]) {
      expect(view(loaded(flow))).toMatch(/<header class="flow-header"><div class="flow-heading"><a class="crumb" href="#\/">세션 목록<\/a><h1 class="flow-title"/);
    }
  });
});

describe("R173, R174: the app puts a screen at each address", () => {
  afterEach(() => vi.unstubAllGlobals());
  const at = (hash: string) => {
    vi.stubGlobal("location", { hash });
    return renderToStaticMarkup(<App />);
  };
  const RUN = "0f8e2c4a-1b3d-4e5f-8a9b-c0d1e2f3a4b5";

  it("R174: the session list, the progress screen and the settings have the common header", () => {
    for (const hash of ["#/", "#/settings", `#/analyses/${RUN}`]) expect([hash, at(hash)]).toEqual([hash, expect.stringMatching(/^<header class="app-header">/)]);
  });

  it("R174: the flow screen and an unknown address keep their own page, without the common header", () => {
    for (const hash of ["#/flows/3", "#/x"]) expect([hash, at(hash)]).toEqual([hash, expect.not.stringContaining("app-header")]);
  });

  it("R175, R173: the first screen is the session list, its h1 ready for the focus and its count a status from the start", () => {
    for (const hash of ["", "#", "#/"]) {
      const html = at(hash);
      expect([hash, html]).toEqual([hash, expect.stringContaining('<main class="screen"><div class="page-head"><div><h1 tabindex="-1">세션</h1>')]);
      expect(html).toContain('<p class="count" role="status">세션을 불러오는 중입니다.</p>');
    }
  });

  it("R173, R175: the settings have their screen in place of the page of 2-1, their h1 ready for the focus", () => {
    const html = at("#/settings");
    expect(html).toContain('<main class="screen screen-mid"><h1 tabindex="-1">설정</h1>');
    expect(html).not.toContain('class="page"');
    // index.html mounts the app on <div id="root">: no element of the screen may take that id (a label would name the div).
    expect(html).not.toMatch(/\sid="root"/);
    expect(html).toMatch(/<input id="ws-root"[^>]*name="root"/);
  });

  it("R173: the progress screen has its place, with the link to the session list and its title", () => {
    const html = at(`#/analyses/${RUN}`);
    expect(html).toContain('<a class="crumb" href="#/">세션 목록</a><h1 tabindex="-1">분석</h1>');
  });
});
