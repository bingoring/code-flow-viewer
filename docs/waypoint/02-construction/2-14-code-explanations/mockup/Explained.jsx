// What 2-14 would add to the panel of a step and to the header.
import { useState } from "react";
import { CodeBlock } from "../../../../../src/web/flow/CodeBlock";
import { Icon } from "../../../../../src/web/flow/icons";
import { placeOf, Section, stateNow } from "../../../../../src/web/flow/PanelParts";
import { HiddenComma } from "../../../../../src/web/MetaRow";
import { CODE } from "./code.mjs";
import { Q } from "./data.mjs";

/** Names between backticks are shown in the font of code. */
export const Words = ({ text }) => text.split("`").map((part, i) => (i % 2 ? <span key={i} className="word-code">{part}</span> : part));

export const explainedMarks = (node) => node.explained.notes.map(({ line, text }) => ({ kind: "text", line, text }));

export function How({ node }) {
  return node.explained ? <p className="panel-how"><Words text={node.explained.how} /></p> : null;
}

const endOf = ({ repoKey, path, line }) => {
  const lines = CODE[`${repoKey}:${path}`].split("\n");
  const indent = /^\s*/.exec(lines[line - 1])[0];
  return lines.findIndex((l, i) => i >= line && l.startsWith(`${indent}}`)) + 1;
};

function Source({ source, node, repoName, codeStatus, readSnippet, onSelect }) {
  const [open, setOpen] = useState(Q.get("open") === source.name);
  const place = placeOf(source, node.repoKey, repoName);
  return (
    <li className="source">
      <p><strong className="word-code">{source.name}</strong><HiddenComma /> <span className="panel-note">{place}:{source.line}</span></p>
      <p><Words text={source.text} /></p>
      {source.stepId !== null ? (
        <button type="button" className="go source-go" onClick={() => onSelect({ kind: "step", stepId: source.stepId })}>흐름도에서 보기</button>
      ) : (
        <details className="code-fold" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary><span className="visually-hidden">{source.name} </span>코드 보기<Icon name="chevron" /></summary>
          {open && <CodeBlock file={source} place={place} range={{ from: source.line, to: endOf(source) }} around={0} marks={[]} fileState={stateNow(codeStatus, source) === "unknown" ? "same" : null} readSnippet={readSnippet} />}
        </details>
      )}
    </li>
  );
}

export function Sources(props) {
  const { sources = [], missing = [] } = props.node.explained ?? {};
  if (sources.length + missing.length === 0) return null;
  return (
    <Section title="함께 볼 코드">
      <ul className="sources">
        {sources.map((s) => <Source key={s.name} source={s} {...props} />)}
        {missing.length > 0 && <li className="source"><p>등록한 레포에서 찾지 못함</p><ul className="missing">{missing.map((m) => <li key={m}><Words text={m} /></li>)}</ul></li>}
      </ul>
    </Section>
  );
}

export function ExplainState() {
  const state = Q.get("state");
  if (state === "none") return <button type="button" className="flow-button">코드 설명 만들기</button>;
  return state === "running" ? <span className="flow-note" role="status">코드 설명을 쓰는 중: 단계 13개 가운데 6개</span> : null;
}
