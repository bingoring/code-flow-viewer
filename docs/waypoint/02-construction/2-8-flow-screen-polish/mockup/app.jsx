// 2-8 mockup: the header, diagram and timeline are the real components of src/web; only the panel is new.
// ?flow=a|b &step=<id> &view=side|full &w=<panel px> &drag=1 (the handle as while it is dragged)
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../../../../../src/web/app.css";
import { FlowCanvas } from "../../../../../src/web/flow/FlowCanvas";
import { FlowHeader } from "../../../../../src/web/flow/FlowHeader";
import { Icon } from "../../../../../src/web/flow/icons";
import { cardHeight, layoutFlow } from "../../../../../src/web/flow/layout";
import { buildFlowModel, findCard, isSameFile, repoNameOf, visibleFlow } from "../../../../../src/web/flow/model";
import { initialScreen, screenReducer } from "../../../../../src/web/flow/screenState";
import { kindOf, Mark, MARK_LABELS, seenText } from "../../../../../src/web/flow/StepCard";
import { Timeline } from "../../../../../src/web/flow/Timeline";
import { NODE_KIND_LABELS } from "../../../../../src/shared/labels";
import { REASON_LABELS } from "../../../../../src/shared/verdicts";
import { editsForStep } from "../../../../../src/web/flow/edits";
import { FLOWS, OUTSIDE, TRIGGER_ID } from "./data/index.mjs";
import "./polish.css";

const q = new URLSearchParams(location.search);
const DATA = FLOWS[q.get("flow") ?? "a"];
const IS_B = q.get("flow") === "b";
if (IS_B) NODE_KIND_LABELS.cron = "외부 트리거";

const REM = 16;
const SPLIT_FROM = 720; // the code column is this wide or wider: before and after stand side by side
const NEXT_ROWS = 3; // calls named under one line

const SHAPES = {
  expand: <path d="M9.5 3H13v3.5M13 3 9 7M6.5 13H3V9.5M3 13l4-4" />,
  collapse: <path d="M13 6.5H9.5V3M9.5 6.5 13.5 2.5M3 9.5h3.5V13M6.5 9.5l-4 4" />,
  next: <path d="M3 8h9.5M9 4.5 12.5 8 9 11.5" />,
};
const MockIcon = ({ name }) => <svg className="icon" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{SHAPES[name]}</svg>;

/** Facts in a row, kept apart by space. A screen reader hears commas (2-6 Meta). */
const Facts = ({ className, items }) => (
  <p className={className}>{items.filter(Boolean).map((it, i) => <span key={i}>{i > 0 && <span className="visually-hidden">, </span>}{it}</span>)}</p>
);

// ---------- what a step leads to ----------
/** Request 4: the links out of a step with the line they stand on. A contained send has no evidence: its own first line is taken. */
function nextOf(flow, model, stepId) {
  const step = flow.steps.find((s) => s.id === stepId);
  if (!step?.node) return [];
  return flow.links.filter((l) => l.fromStepId === stepId).map((l) => {
    const to = flow.steps.find((s) => s.id === l.toStepId);
    const at = l.evidence ?? l.claimed ?? (l.kind === "contain" ? { ...to.node, line: to.node.lineStart } : l.kind === "register" ? { ...step.node, line: step.node.lineStart } : null);
    const line = at && isSameFile(at, step.node) ? at.line : null;
    return { id: to.id, name: to.node?.name ?? to.group.name, repoKey: to.node?.repoKey, kind: l.kind, line, verdict: l.verdict, why: DATA.claims.why[`${l.fromStepId}-${l.toStepId}`] ?? null };
  });
}

/** The notes between the lines: causes, calls and what the analyzer says of a line. They start where the code of the line starts. */
function Notes({ notes, text, onGo }) {
  const style = { "--indent": Math.min(12, text.length - text.trimStart().length) };
  return notes.map((n, i) => (
    <span key={i} className={`line-note is-${n.kind}${n.kind === "next" && !n.verdict.confirmed ? " is-unsure" : ""}`} style={style}>
      <span className="note-body">
        {n.kind === "cause" && <><Icon name="error" /><strong>원인</strong><span>{n.text}</span></>}
        {n.kind === "say" && <span>{n.text}</span>}
        {n.kind === "next" && (
          <>
            {n.verdict.confirmed ? <MockIcon name="next" /> : <Icon name="question" />}
            <button type="button" className="go" onClick={() => onGo(n.id)}><span className="visually-hidden">다음 단계 </span>{n.name}</button>
            {!n.verdict.confirmed ? <span>확인 안 됨: {REASON_LABELS[n.verdict.reason]}</span> : n.why && <span>{n.why}</span>}
          </>
        )}
      </span>
    </span>
  ));
}

function notesFor({ next, say, causes }, line, side = "after") {
  const out = [];
  if (side !== "after") return causes.filter((c) => c.before === line).map((c) => ({ kind: "cause", text: c.name }));
  out.push(...causes.filter((c) => c.line === line).map((c) => ({ kind: "cause", text: c.name })));
  out.push(...next.filter((n) => n.line === line).slice(0, NEXT_ROWS).map((n) => ({ ...n, link: n.kind, kind: "next" })));
  out.push(...say.filter((n) => n.line === line).map((n) => ({ kind: "say", text: n.text })));
  return out;
}

const lineClass = (notes) => [notes.some((n) => n.kind === "cause") ? "is-cause" : notes.some((n) => n.kind === "next" && n.verdict.confirmed) ? "is-next" : ""].join(" ");
/** One confirmed call on a line: the line itself is a place to press as well. The button below it is for the keyboard. */
const goOf = (notes, onGo) => {
  const calls = notes.filter((n) => n.kind === "next");
  return calls.length === 1 ? () => { if (getSelection().isCollapsed) onGo(calls[0].id); } : undefined;
};

function Code({ place, from, to, lines, range, marks, onGo, scrollTo }) {
  const box = useRef(null);
  const digits = String(to).length;
  useLayoutEffect(() => { if (scrollTo) box.current.querySelector(`[data-line="${scrollTo}"]`)?.scrollIntoView({ block: "center" }); }, [scrollTo]);
  return (
    <figure className="code">
      <figcaption><span className="code-name">{place}</span><span>{range.from === range.to ? range.from : `${range.from}–${range.to}`}번 줄</span></figcaption>
      <pre className="code-lines" role="group" tabIndex={0} aria-label={`${place} 코드`} style={{ "--digits": digits }} ref={box}>
        <code>
          {lines.map((text, i) => {
            const n = from + i;
            const notes = notesFor(marks, n);
            const go = goOf(notes, onGo);
            return (
              <span key={n} data-line={n} className={`line-group ${lineClass(notes)}`}>
                <span className={`code-line${n < range.from || n > range.to ? " is-context" : ""}${go ? " can-press" : ""}`} onClick={go}>
                  <span className="line-number">{n}</span><span className="line-text">{text}</span>
                </span>
                <Notes notes={notes} text={text} onGo={onGo} />
              </span>
            );
          })}
        </code>
      </pre>
    </figure>
  );
}

// ---------- diff ----------
/** Request 3: the lines of a hunk as rows of before and after. In a run of changes the n-th removed line stands beside the n-th added one. */
export function pairs(hunk) {
  const rows = [];
  let before = hunk.oldStart, after = hunk.newStart, del = [], add = [];
  const flush = () => {
    for (let i = 0; i < Math.max(del.length, add.length); i++) rows.push({ before: del[i] ?? null, after: add[i] ?? null, changed: true });
    del = []; add = [];
  };
  for (const l of hunk.lines) {
    const text = l.slice(1);
    if (l[0] === "-") del.push({ n: before++, text });
    else if (l[0] === "+") add.push({ n: after++, text });
    else { flush(); rows.push({ before: { n: before++, text }, after: { n: after++, text }, changed: false }); }
  }
  flush();
  return rows;
}

function SplitDiff({ place, hunks, marks, onGo }) {
  const digits = String(Math.max(...hunks.map((h) => Math.max(h.oldStart + h.oldLines, h.newStart + h.newLines)))).length;
  const Side = ({ cell, sign, row }) => {
    const notes = cell ? notesFor(marks, cell.n, sign === "-" ? "before" : "after") : [];
    const go = goOf(notes, onGo);
    const tone = !cell ? "is-none" : row.changed ? (sign === "-" ? "is-del" : "is-add") : "";
    return (
      <div className={`split-side line-group ${cell && !row.changed ? lineClass(notes) : ""}`}>
        <span className={`code-line ${tone}${go ? " can-press" : ""}`} onClick={go}>
          <span className="line-number">{cell?.n}</span>
          <span className="line-sign">{cell && row.changed && <><span aria-hidden="true">{sign}</span><span className="visually-hidden">{sign === "-" ? "지운 줄 " : "더한 줄 "}</span></>}</span>
          <span className="line-text">{cell?.text}</span>
        </span>
        {cell && <Notes notes={notes} text={cell.text} onGo={onGo} />}
      </div>
    );
  };
  return (
    <figure className="code is-split" style={{ "--digits": digits }}>
      <figcaption><span className="code-name">{place}</span></figcaption>
      <div className="split-head"><h4>수정 전</h4><h4>수정 뒤</h4></div>
      {hunks.map((h, i) => (
        <div key={i} className="hunk split-rows" role="group" tabIndex={0} aria-label={`${place} 수정 전과 뒤`}>
          {pairs(h).map((row, k) => <div key={k} className="split-row"><Side cell={row.before} sign="-" row={row} /><Side cell={row.after} sign="+" row={row} /></div>)}
        </div>
      ))}
    </figure>
  );
}

function UnifiedDiff({ place, hunks, marks, onGo }) {
  const digits = String(Math.max(...hunks.map((h) => h.newStart + h.newLines))).length;
  return (
    <figure className="code">
      <figcaption><span className="code-name">{place}</span></figcaption>
      {hunks.map((h, i) => {
        let before = h.oldStart, after = h.newStart;
        return (
          <pre key={i} className="code-lines hunk" role="group" tabIndex={0} aria-label={`${place} diff`} style={{ "--digits": digits }}>
            <code>
              {h.lines.map((l, k) => {
                const s = l[0], b = s === "+" ? null : before++, a = s === "-" ? null : after++;
                const notes = [...(b ? notesFor(marks, b, "before") : []), ...(a ? notesFor(marks, a) : [])];
                const go = goOf(notes, onGo);
                return (
                  <span key={k} className={`line-group is-diff ${s === " " ? lineClass(notes) : ""}`}>
                    <span className={`code-line ${s === "+" ? "is-add" : s === "-" ? "is-del" : ""}${go ? " can-press" : ""}`} onClick={go}>
                      <span className="line-number">{b}</span><span className="line-number">{a}</span><span className="line-sign">{s}</span><span className="line-text">{l.slice(1)}</span>
                    </span>
                    <Notes notes={notes} text={l.slice(1)} onGo={onGo} />
                  </span>
                );
              })}
            </code>
          </pre>
        );
      })}
    </figure>
  );
}

// ---------- panel ----------
const Section = ({ title, children }) => <section><h3>{title}</h3>{children}</section>;
const Chips = ({ values }) => <ul className="chips">{values.map((v) => <li key={v} className="code-name">{v}</li>)}</ul>;

function StepRows({ title, rows, home, repoName, onGo }) {
  if (rows.length === 0) return null;
  return (
    <Section title={title}>
      <ul className="step-rows">
        {rows.map((r) => (
          <li key={r.id}>
            <button type="button" className="step-row" onClick={() => onGo(r.id)}>
              <span className={r.repoKey === OUTSIDE ? "panel-name is-words" : "panel-name"}>{r.name}</span>
              {r.repoKey !== home && <span className="panel-note">{repoName(r.repoKey)}</span>}
              {r.line && <span className="panel-note"><span className="visually-hidden">, </span>{r.line}번 줄</span>}
              {!r.verdict.confirmed && <Mark mark="unconfirmed" />}
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function PanelTools({ full, onFull, onClose }) {
  return (
    <div className="panel-tools">
      <button type="button" className="tool" title={full ? "작게 보기" : "크게 보기"} onClick={() => onFull(!full)}><MockIcon name={full ? "collapse" : "expand"} /><span className="tool-text">{full ? "작게 보기" : "크게 보기"}</span></button>
      <button type="button" className="tool is-icon" aria-label="세부 닫기" onClick={onClose}><Icon name="close" /></button>
    </div>
  );
}

function StepPanel({ flow, model, repoName, stepId, full, onFull, onClose, onGo }) {
  const step = flow.steps.find((s) => s.id === stepId);
  const card = findCard(model, stepId);
  const { node } = step;
  const claims = DATA.claims;
  const next = nextOf(flow, model, stepId);
  const before = flow.links.filter((l) => l.toStepId === stepId).map((l) => { const s = flow.steps.find((x) => x.id === l.fromStepId); return { id: s.id, name: s.node.name, repoKey: s.node.repoKey, verdict: l.verdict }; });
  const flowCauses = flow.debug?.causes.filter((c) => c.stepId === stepId) ?? [];
  const causes = flowCauses.map((c) => ({ name: c.name, line: c.line.kind === "state" ? c.line.line : null, before: c.line.kind === "edit" ? c.line.beforeLine : null }));
  const marks = { next, say: claims.notes[stepId] ?? [], causes };
  const view = DATA.view.value;
  const matchedSeqs = flow.activities.filter((a) => a.stepId === stepId && a.verdict === "match").map((a) => a.seq);
  const edits = editsForStep({ step, causes: flowCauses, view, matchedSeqs, codeBasis: flow.codeBasis }).filter((e) => e.main.length > 0);
  const file = DATA.code[`${node.repoKey}:${node.path}`];
  const range = { from: node.lineStart, to: node.lineEnd };
  const span = full ? { from: 1, to: file?.totalLines ?? 1 } : { from: Math.max(1, range.from - 1), to: Math.min(file?.totalLines ?? 1, range.to + 1) };
  const codeCol = useRef(null);
  const [split, setSplit] = useState(false);
  useLayoutEffect(() => {
    const o = new ResizeObserver(([e]) => setSplit(e.contentRect.width >= SPLIT_FROM));
    o.observe(codeCol.current);
    return () => o.disconnect();
  }, []);
  const isError = flow.debug?.errorStepId === stepId;
  const seen = model.timeline.filter((t) => t.stepId === stepId);
  const code = file && <Code place={node.path} from={span.from} to={span.to} range={range} lines={file.lines.slice(span.from - 1, span.to)} marks={edits.length ? { ...marks, causes: [] } : marks} onGo={onGo} />;
  const Diff = split ? SplitDiff : UnifiedDiff;
  return (
    <>
      <header className="panel-head">
        <div>
          <h2 className="panel-title code-name" id="panel-title" tabIndex={-1}>{node.name}</h2>
          <Facts className="panel-facts-row" items={[`${repoName(card.lane)}의 ${kindOf(card)}`, <span className={card.mark === "confirmed" ? "fact" : "fact is-unsure"}><Icon name={card.mark === "confirmed" ? "check" : "question"} />{MARK_LABELS[card.mark]}</span>, seenText(card)]} />
        </div>
        <PanelTools full={full} onFull={onFull} onClose={onClose} />
      </header>
      {claims.roles[stepId] && <p className="panel-role">{claims.roles[stepId]}</p>}
      <div className="panel-code" ref={codeCol}>
        {isError && (
          <section className="error-box">
            <h3>에러</h3>
            <p><strong>{flow.debug.symptom.errorType}</strong> {flow.debug.symptom.message}</p>
            <p className="error-facts"><span>{flow.debug.symptom.count}회</span><span>{flow.debug.symptom.source}</span><span>{flow.debug.symptom.requestPath}</span></p>
          </section>
        )}
        {edits.length > 0 && <Section title="수정">{edits.map((e) => <Diff key={e.edit.index} place={e.edit.path} hunks={e.main} marks={marks} onGo={onGo} />)}</Section>}
        {edits.length > 0 ? <details className="whole"><summary>{full ? "파일 전체 보기" : "이 단계의 코드 보기"}<Icon name="chevron" /></summary>{code}</details> : <Section title="코드">{code ?? <p className="code-note">목업에 없는 파일</p>}</Section>}
      </div>
      <div className="panel-more">
        <StepRows title="다음 단계" rows={next} home={node.repoKey} repoName={repoName} onGo={onGo} />
        <StepRows title="앞 단계" rows={before} home={node.repoKey} repoName={repoName} onGo={onGo} />
        {node.inputs.length > 0 && <Section title="입력"><Chips values={node.inputs} /></Section>}
        {node.outputs.length > 0 && <Section title={node.kind === "send" ? "보내는 값" : "출력"}><Chips values={node.outputs} /></Section>}
        {seen.length > 0 && (
          <Section title="세션이 본 순서">
            <ul className="step-rows">{seen.map((t) => <li key={t.seq}><button type="button" className="step-row"><span className="dot">{t.number}</span><span>{t.summary}</span></button></li>)}</ul>
          </Section>
        )}
        <p className="panel-note">역할과 줄 사이의 설명, 입력과 출력은 분석기가 적은 글이며 코드와 대조하지 않았습니다.</p>
      </div>
    </>
  );
}

function TriggerPanel({ flow, full, onFull, onClose, onGo }) {
  const { trigger } = DATA.claims;
  const first = flow.steps.find((s) => s.id === trigger.stepId);
  const { basis } = trigger;
  const file = DATA.code[`${basis.repoKey}:${basis.path}`];
  return (
    <>
      <header className="panel-head">
        <div>
          <h2 className="panel-title" id="panel-title" tabIndex={-1}>{trigger.name}</h2>
          <Facts className="panel-facts-row" items={["코드 밖의 예약 실행", "확인 비율에 세지 않음"]} />
        </div>
        <PanelTools full={full} onFull={onFull} onClose={onClose} />
      </header>
      <p className="panel-role">이 흐름을 시작하는 설정을 읽을 수 있는 레포에서 찾지 못했습니다. 분석기가 아래 줄을 보고 적은 것이라 확인할 수 없습니다.</p>
      <div className="panel-code">
        <Section title="분석기가 본 줄"><Code place={basis.path} from={7} to={10} range={{ from: 8, to: 8 }} lines={file.lines.slice(6, 10)} marks={{ next: [], say: [], causes: [] }} onGo={onGo} /></Section>
      </div>
      <div className="panel-more">
        <Section title="다음 단계"><ul className="step-rows"><li><button type="button" className="step-row" onClick={() => onGo(first.id)}><span className="panel-name">{first.node.name}</span><span className="panel-note">example-worker</span></button></li></ul></Section>
      </div>
    </>
  );
}

/** Request 2: drag, arrow keys, or a press without a drag, which goes between the usual width and half of the screen (WCAG 2.5.7). */
function Handle({ width, max, onWidth, active }) {
  const [drag, setDrag] = useState(false);
  const start = useRef(null);
  const clamp = (w) => Math.round(Math.min(max, Math.max(20 * REM, w)));
  return (
    <div
      className={drag || active ? "panel-handle is-active" : "panel-handle"} role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label="세부 너비" aria-valuemin={320} aria-valuemax={max} aria-valuenow={width} aria-valuetext={`${width}픽셀`}
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); start.current = { x: e.clientX, width, moved: false }; setDrag(true); }}
      onPointerMove={(e) => { const s = start.current; if (!s) return; if (Math.abs(e.clientX - s.x) > 3) s.moved = true; if (s.moved) onWidth(clamp(s.width + s.x - e.clientX)); }}
      onPointerUp={() => { const s = start.current; start.current = null; setDrag(false); if (s && !s.moved) onWidth(width > 24 * REM ? 24 * REM : clamp(innerWidth / 2)); }}
      onKeyDown={(e) => {
        const to = { ArrowLeft: width + 16, ArrowRight: width - 16, Home: 320, End: max }[e.key];
        if (to !== undefined) { e.preventDefault(); onWidth(clamp(to)); }
      }}
    />
  );
}

function Screen() {
  const { flow } = DATA.graph;
  const run = DATA.run.value.analysis;
  const names = useMemo(() => repoNameOf(run), [run]);
  const repoName = useCallback((key) => (key === OUTSIDE ? "코드 밖" : names(key)), [names]);
  const model = useMemo(() => {
    const m = buildFlowModel(flow, DATA.status.value);
    return IS_B ? { ...m, ratio: { confirmed: m.ratio.confirmed - 1, counted: m.ratio.counted - 1 } } : m;
  }, [flow]);
  const [state, dispatch] = useReducer((s, a) => screenReducer(s, a, model), null, () => initialScreen(flow, model));
  const { selection, openGroups, showOther, showDetached } = state;
  const [full, setFull] = useState(q.get("view") === "full");
  const [width, setWidth] = useState(Number(q.get("w")) || 24 * REM);
  const [legend, setLegend] = useState(false);
  const select = useCallback((sel) => dispatch({ kind: "select", selection: sel }), []);
  const go = useCallback((stepId) => select({ kind: "step", stepId }), [select]);
  const close = useCallback(() => { setFull(false); select(null); }, [select]);
  // The step of the address is chosen after the first look, so the camera follows it like a press on a card (R163).
  useEffect(() => { const id = Number(q.get("step")); if (id) setTimeout(() => go(id), 150); }, [go]);
  useEffect(() => {
    const esc = (e) => { if (e.key !== "Escape" || e.repeat) return; if (legend) setLegend(false); else if (full) setFull(false); else close(); };
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [legend, full, close]);
  const layout = useMemo(() => {
    const { cards, wires } = visibleFlow(model, { showOther, showDetached });
    const l = layoutFlow(model.lanes, cards.map((c) => ({ id: c.id, lane: c.lane, scope: c.scope, height: cardHeight(c.children.length, openGroups.has(c.id)) })), wires);
    return { ...l, routes: l.routes.map((r) => (r.from === TRIGGER_ID ? { ...r, points: r.points.map(([x, y]) => [x + 100, y]) } : r)) };
  }, [model, openGroups, showOther, showDetached]);
  const stepId = selection?.kind === "step" ? selection.stepId : null;
  // R164: the title takes the focus when the panel opens or goes to another step.
  useEffect(() => { if (stepId !== null) document.getElementById("panel-title")?.focus({ preventScroll: true }); }, [stepId]);
  const panel = { flow, model, repoName, full, onFull: setFull, onClose: close, onGo: go };
  const max = Math.max(320, innerWidth - 320);
  return (
    <main className="flow-screen" tabIndex={-1}>
      <div className={full ? "flow-grid is-full" : "flow-grid"} style={{ "--panel": `${width}px` }}>
        <FlowHeader flow={flow} run={DATA.run} model={model} codeStatus={DATA.status} latestFlows={null} showOther={showOther} showDetached={showDetached} onShow={(scope, show) => dispatch({ kind: "showScope", scope, show })} onRetry={() => {}} legendOpen={legend} onLegendOpen={setLegend} />
        <div className="under" inert={full}>
          <FlowCanvas flow={flow} model={model} layout={layout} selection={selection} openGroups={openGroups} repoName={repoName} onSelect={select} onClose={close} onToggleGroup={(groupId) => dispatch({ kind: "toggleGroup", groupId })} />
        </div>
        {stepId !== null && (
          <aside className="panel" aria-labelledby="panel-title" key={stepId}>
            {!full && <Handle width={width} max={max} onWidth={setWidth} active={q.has("drag")} />}
            <div className="panel-body">{stepId === TRIGGER_ID ? <TriggerPanel {...panel} /> : <StepPanel {...panel} stepId={stepId} />}</div>
          </aside>
        )}
        <div className="under" inert={full}><Timeline flow={flow} items={model.timeline} sessionView={DATA.view} onRetrySessionView={() => {}} selection={selection} onSelect={select} /></div>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")).render(<Screen />);
