// What starts the flow from outside the code: what the analyzer says of it, and that nobody can check that (2-9 R284).
import { TRIGGER_KIND_LABELS } from "../../shared/labels";
import { HiddenComma } from "../MetaRow";
import { CodeBlock } from "./CodeBlock";
import { findCard } from "./model";
import { PanelFrame, Section, type PanelProps } from "./PanelParts";
import { linkCode } from "./WirePanel";

export function TriggerPanel({ stepId, ...props }: PanelProps & { stepId: number }) {
  const { flow, model, repoName, codeStatus, readSnippet, onSelect } = props;
  const { kind, name, line } = model.triggers.find((t) => t.stepId === stepId)!.trigger;
  const first = findCard(model, stepId)!;
  // As for the line of a link that is no evidence: it is marked, without a word.
  const code = linkCode({ evidence: null, claimed: line }, { flow, homeRepo: first.lane, repoName, codeStatus });
  return (
    <PanelFrame {...props} title={name} facts={[kind === "unknown" ? "코드 밖에서 시작" : `코드 밖의 ${TRIGGER_KIND_LABELS[kind]}`, "확인 비율에 세지 않음"]}>
      <p className="panel-role">
        이 흐름을 시작하는 코드나 설정을 읽을 수 있는 레포에서 찾지 못했습니다. {code ? "분석기가 아래 줄을 보고 적은 것이라 확인할 수 없습니다." : "분석기가 적은 것이라 확인할 수 없습니다."}
      </p>
      {code && (
        <div className="panel-code">
          <Section title="분석기가 본 줄"><CodeBlock {...code} readSnippet={readSnippet} /></Section>
        </div>
      )}
      <div className="panel-more">
        <Section title="다음 단계">
          <ul className="panel-list">
            <li>
              <button type="button" className="panel-row" onClick={() => onSelect({ kind: "step", stepId })}>
                <span className="panel-name">{first.name}</span><HiddenComma /><span className="panel-note">{repoName(first.lane)}</span>
              </button>
            </li>
          </ul>
        </Section>
      </div>
    </PanelFrame>
  );
}
