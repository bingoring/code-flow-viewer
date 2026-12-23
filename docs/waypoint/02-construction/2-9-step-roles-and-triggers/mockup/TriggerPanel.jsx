// The panel of the trigger, in the frame that every panel has.
import { CodeBlock } from "../../../../../src/web/flow/CodeBlock";
import { PanelFrame, Section } from "../../../../../src/web/flow/PanelParts";
import { CLAIMS } from "./data.mjs";

export function TriggerPanel(props) {
  const { flow, readSnippet, onSelect } = props;
  const { name, stepId, saw } = CLAIMS.trigger;
  const first = flow.steps.find((s) => s.id === stepId);
  return (
    <PanelFrame {...props} title={name} facts={["코드 밖의 예약 실행", "확인 비율에 세지 않음"]}>
      <p>이 흐름을 시작하는 설정을 읽을 수 있는 레포에서 찾지 못했습니다. 분석기가 아래 줄을 보고 적은 것이라 확인할 수 없습니다.</p>
      <div className="panel-code">
        <Section title="분석기가 본 줄">
          <CodeBlock file={{ repoKey: saw.repoKey, path: saw.path }} place={saw.path} range={{ from: saw.line, to: saw.line }} around={2} marks={[]} fileState="same" readSnippet={readSnippet} onNext={() => {}} />
        </Section>
      </div>
      <div className="panel-more">
        <Section title="다음 단계">
          <ul className="panel-list"><li><button type="button" className="panel-row" onClick={() => onSelect({ kind: "step", stepId })}><span className="panel-name">{first.node.name}</span></button></li></ul>
        </Section>
      </div>
    </PanelFrame>
  );
}
