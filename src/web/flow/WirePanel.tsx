// One line of the diagram: the links on it, why each is or is not confirmed, and the code that shows it (2-5 R158).
import type { NodeKind } from "../../shared/analyzerSchema";
import type { FlowGraphLink } from "../../shared/api";
import { LINK_KIND_LABELS } from "../../shared/labels";
import { CodeBlock } from "./CodeBlock";
import { findCard, isFlowFile, type FlowCard } from "./model";
import { PanelHead, placeOf, stateNow, VerdictLine, verdictOf, type PanelProps } from "./PanelParts";
import { kindOf, titleOf } from "./StepCard";

/** The verifier looks at no line for a `contain` link and for a `register` link to one of these (R158, 2-4 R113). */
const HANDLER_KINDS: readonly NodeKind[] = ["function", "db_query", "external_call"];

/** How many lines of code stand before the evidence and after it. */
const AROUND = 2;

const cardText = (card: FlowCard): string => `${kindOf(card)} ${titleOf(card)}`;
const pathText = (from: FlowCard, to: FlowCard): string => `${cardText(from)} → ${cardText(to)}`;

export function WirePanel({ wireId, ...props }: PanelProps & { wireId: string }) {
  const { flow, model, onSelect, onClose, titleRef } = props;
  const wire = model.wires.find((w) => w.id === wireId)!;
  const cardOf = (stepId: number): FlowCard => findCard(model, stepId)!;
  const links = wire.links.map((i) => flow.links[i]!).sort((a, b) => Number(a.verdict.confirmed) - Number(b.verdict.confirmed));
  const [only] = links;
  const head = { onClose, titleRef };

  if (!only) {
    // R140: a line from an owner to its group that no link is on.
    const [from, to] = [cardOf(wire.from), cardOf(wire.to)];
    return (
      <>
        <PanelHead overline="연결" title={pathText(from, to)} {...head} />
        <VerdictLine {...verdictOf({ confirmed: false, reason: "no_evidence" })} />
        <EndButtons from={from} to={to} onSelect={onSelect} />
      </>
    );
  }
  if (links.length === 1) {
    return (
      <>
        <PanelHead overline={`연결 · ${LINK_KIND_LABELS[only.kind]}`} title={pathText(cardOf(only.fromStepId), cardOf(only.toStepId))} {...head} />
        <VerdictLine {...verdictOf(only.verdict)} />
        <LinkDetail {...props} link={only} heading="h3" />
      </>
    );
  }
  return (
    <>
      <PanelHead overline={`연결 ${links.length}개`} title={pathText(cardOf(wire.from), cardOf(wire.to))} {...head} />
      {links.map((link, i) => (
        <section key={i} className="panel-link">
          <div>
            <h3>{pathText(cardOf(link.fromStepId), cardOf(link.toStepId))}</h3>
            <p className="panel-note">{LINK_KIND_LABELS[link.kind]}</p>
            <VerdictLine {...verdictOf(link.verdict)} />
          </div>
          <LinkDetail {...props} link={link} heading="h4" />
        </section>
      ))}
    </>
  );
}

type LinkProps = Pick<PanelProps, "flow" | "model" | "repoName" | "codeStatus" | "readSnippet" | "onSelect"> & { link: FlowGraphLink };

/** The link value, the evidence and the two ends of a link. */
function LinkDetail({ heading: Heading, ...props }: LinkProps & { heading: "h3" | "h4" }) {
  const { model, link, onSelect } = props;
  return (
    <>
      {link.linkKey && (
        <section>
          <Heading>연결 값</Heading>
          <ul className="chips"><li>{link.linkKey.value}</li></ul>
        </section>
      )}
      <section>
        <Heading>{link.evidence === null && link.claimed !== null ? "분석기가 근거로 댄 줄" : "근거 줄"}</Heading>
        <Evidence {...props} />
      </section>
      <EndButtons from={findCard(model, link.fromStepId)!} to={findCard(model, link.toStepId)!} onSelect={onSelect} />
    </>
  );
}

function Evidence({ flow, model, repoName, codeStatus, readSnippet, link }: LinkProps) {
  const at = link.evidence ?? link.claimed;
  if (at === null) {
    // By kind and not by what is stored: an unconfirmed link has no evidence either.
    const usesNone = link.kind === "contain" || (link.kind === "register" && HANDLER_KINDS.includes(findCard(model, link.toStepId)!.kind as NodeKind));
    return <p>{usesNone ? "근거 줄을 쓰지 않는 연결" : "저장된 근거 줄이 없음"}</p>;
  }
  const place = placeOf(at, findCard(model, link.fromStepId)!.lane, repoName);
  if (!isFlowFile(flow, at)) {
    return (
      <>
        <p className="panel-place">{place}:{at.line}</p>
        <p>이 흐름의 파일이 아니어서 코드를 보이지 않음</p>
      </>
    );
  }
  return (
    <CodeBlock
      file={at}
      place={place}
      range={{ from: at.line, to: at.line }}
      around={AROUND}
      marks={[{ line: at.line, label: "근거" }]}
      tone="evidence"
      fileState={stateNow(codeStatus, at)}
      readSnippet={readSnippet}
    />
  );
}

function EndButtons({ from, to, onSelect }: { from: FlowCard; to: FlowCard } & Pick<PanelProps, "onSelect">) {
  return (
    <div className="panel-buttons">
      <button type="button" className="flow-button" aria-label={`앞 단계 보기: ${cardText(from)}`} onClick={() => onSelect({ kind: "step", stepId: from.id })}>앞 단계 보기</button>
      <button type="button" className="flow-button" aria-label={`다음 단계 보기: ${cardText(to)}`} onClick={() => onSelect({ kind: "step", stepId: to.id })}>다음 단계 보기</button>
    </div>
  );
}
