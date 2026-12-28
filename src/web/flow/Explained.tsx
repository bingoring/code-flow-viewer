// What the panel of a step says of it once it is explained (2-14 R479, R481, R482): how it works, and code away from it that helps to understand it.
import { useState } from "react";
import type { ExplainedSource, StepExplanation } from "../../shared/api";
import { HiddenComma } from "../MetaRow";
import { CodeBlock } from "./CodeBlock";
import { Icon } from "./icons";
import { stepAt } from "./nextSteps";
import { placeOf, Section, stateNow, type PanelProps } from "./PanelParts";
import { Words } from "./Words";

export const How = ({ how }: { how: string | null }) => (how === null ? null : <p className="panel-how"><Words text={how} /></p>);

type SourceProps = Pick<PanelProps, "flow" | "repoName" | "codeStatus" | "readSnippet" | "onSelect"> & {
  /** The step that is explained, and its repo: the name of another one is told. */
  stepId: number;
  lane: string;
};

export function Sources({ explanation: { sources, missing }, ...props }: SourceProps & { explanation: StepExplanation }) {
  if (sources.length + missing.length === 0) return null;
  return (
    <Section title="함께 볼 코드">
      <ul className="sources">
        {sources.map((source, i) => <Source key={i} source={source} {...props} />)}
        {missing.length > 0 && (
          <li>
            <p>등록한 레포에서 찾지 못함</p>
            <ul className="missing">{missing.map((name, i) => <li key={i}><Words text={name} /></li>)}</ul>
          </li>
        )}
      </ul>
    </Section>
  );
}

/** Lines around a place whose end is not known. */
const AROUND = 4;

/** R481: a step of the flow is gone to. Other code is read here, and not before it is opened. */
function Source({ source, flow, repoName, codeStatus, readSnippet, onSelect, stepId, lane }: SourceProps & { source: ExplainedSource }) {
  const [isOpen, setOpen] = useState(false);
  const { name, text, line, lineEnd } = source;
  const place = placeOf(source, lane, repoName);
  const step = stepAt(flow, source, stepId);
  const whose = <span className="visually-hidden">{name} </span>;
  return (
    <li>
      <p><strong className="word-code">{name}</strong><HiddenComma /> <span className="panel-note">{place}:{line}</span></p>
      <p><Words text={text} /></p>
      {step !== null ? (
        <button type="button" className="go is-words" onClick={() => onSelect({ kind: "step", stepId: step })}>{whose}흐름도에서 보기</button>
      ) : (
        <details className="code-fold" open={isOpen} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>{whose}코드 보기<Icon name="chevron" /></summary>
          {isOpen && (
            <CodeBlock
              file={source}
              place={place}
              range={{ from: line, to: lineEnd ?? line }}
              around={lineEnd === null ? AROUND : 0}
              marks={[]}
              fileState={stateNow(codeStatus, source)}
              readSnippet={readSnippet}
            />
          )}
        </details>
      )}
    </li>
  );
}
