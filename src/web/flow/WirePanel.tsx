// One line of the diagram: the links on it, why each is or is not confirmed, and the code that shows it (2-5 R158).
import type { NodeKind } from "../../shared/analyzerSchema";
import type { FlowGraphLink } from "../../shared/api";
import { usesNoEvidence } from "../../shared/evidence";
import { LINK_KIND_LABELS } from "../../shared/labels";
import { MetaRow } from "../MetaRow";
import { CodeBlock, type CodeSource } from "./CodeBlock";
import { findCard, isFlowFile, type FlowCard } from "./model";
import { CardName, Chips, PanelFrame, placeOf, Reasons, stateNow, VerdictFact, verdictOf, type PanelProps } from "./PanelParts";
import { endsOf } from "./panelRows";
import { kindOf, titleOf } from "./StepCard";

/** How many lines of code stand before the evidence and after it. */
const AROUND = 2;

/** 「앞 단계 → 다음 단계」, each with its kind. */
const Path = ({ from, to }: { from: FlowCard; to: FlowCard }) => <>{kindOf(from)} <CardName card={from} /> → {kindOf(to)} <CardName card={to} /></>;

/**
 * The code block of a link, around the line it was judged by or else the one the analyzer named; null without a line and
 * for a file that is not one of the flow. Only evidence is called so: a line that is only named is marked without a word.
 */
export function linkCode(
  { evidence, claimed }: Pick<FlowGraphLink, "evidence" | "claimed">,
  { flow, homeRepo, repoName, codeStatus }: Pick<PanelProps, "flow" | "repoName" | "codeStatus"> & { homeRepo: string },
): CodeSource | null {
  const at = evidence ?? claimed;
  if (at === null || !isFlowFile(flow, at)) return null;
  const { repoKey, path, line } = at;
  return {
    file: { repoKey, path },
    place: placeOf(at, homeRepo, repoName),
    range: { from: line, to: line },
    around: AROUND,
    marks: [{ kind: "evidence", line, claimed: evidence === null }],
    fileState: stateNow(codeStatus, at),
  };
}

/** R235: the facts of one link under its title. */
const factsOf = ({ kind, verdict }: FlowGraphLink) => [`${LINK_KIND_LABELS[kind]} 연결`, <VerdictFact mark={verdictOf(verdict).mark} />];

export function WirePanel({ wireId, ...props }: PanelProps & { wireId: string }) {
  const { flow, model, onSelect } = props;
  const wire = model.wires.find((w) => w.id === wireId)!;
  const cardOf = (stepId: number): FlowCard => findCard(model, stepId)!;
  const links = wire.links.map((i) => flow.links[i]!).sort((a, b) => Number(a.verdict.confirmed) - Number(b.verdict.confirmed));
  const [only] = links;

  if (!only) {
    // R140: a line from an owner to its group that no link is on.
    const [from, to] = [cardOf(wire.from), cardOf(wire.to)];
    const { mark, reasons } = verdictOf({ confirmed: false, reason: "no_evidence" });
    return (
      <PanelFrame {...props} title={<Path from={from} to={to} />} facts={["연결", <VerdictFact mark={mark} />]}>
        <Reasons reasons={reasons} />
        <EndButtons from={from} to={to} onSelect={onSelect} />
      </PanelFrame>
    );
  }
  if (links.length === 1) {
    return (
      <PanelFrame {...props} title={<Path from={cardOf(only.fromStepId)} to={cardOf(only.toStepId)} />} facts={factsOf(only)}>
        <Told link={only} />
        <LinkDetail {...props} link={only} heading="h3" />
        <Unchecked links={links} />
      </PanelFrame>
    );
  }
  return (
    <PanelFrame {...props} title={<Path from={cardOf(wire.from)} to={cardOf(wire.to)} />} facts={[`연결 ${links.length}개`]}>
      {links.map((link, i) => (
        <section key={i} className="panel-link">
          <div>
            <h3><Path from={cardOf(link.fromStepId)} to={cardOf(link.toStepId)} /></h3>
            <MetaRow className="fact-row" items={factsOf(link)} />
            <Told link={link} />
          </div>
          <LinkDetail {...props} link={link} heading="h4" />
        </section>
      ))}
      <Unchecked links={links} />
    </PanelFrame>
  );
}

/** R278: only of a confirmed link. */
const whyOf = ({ verdict, why }: FlowGraphLink): string | null => (verdict.confirmed ? why : null);

/** Why the link is not confirmed (R158), or what it is there for. */
function Told({ link }: { link: FlowGraphLink }) {
  const why = whyOf(link);
  return why === null ? <Reasons reasons={verdictOf(link.verdict).reasons} /> : <p className="panel-role">{why}</p>;
}

/** R280. */
const Unchecked = ({ links }: { links: FlowGraphLink[] }) =>
  links.some((l) => whyOf(l) !== null) && <p className="panel-note">연결의 설명은 분석기가 적은 글이며 코드와 대조하지 않았습니다.</p>;

type LinkProps = Pick<PanelProps, "flow" | "model" | "repoName" | "codeStatus" | "readSnippet" | "onSelect"> & { link: FlowGraphLink };

/** The link value, the evidence and the two ends of a link. */
function LinkDetail({ heading: Heading, ...props }: LinkProps & { heading: "h3" | "h4" }) {
  const { model, link, onSelect } = props;
  return (
    <>
      {link.linkKey && (
        <section>
          <Heading>연결 값</Heading>
          <Chips values={[link.linkKey.value]} />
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
    return <p>{usesNoEvidence(link.kind, findCard(model, link.toStepId)!.kind as NodeKind) ? "근거 줄을 쓰지 않는 연결" : "저장된 근거 줄이 없음"}</p>;
  }
  const homeRepo = findCard(model, link.fromStepId)!.lane;
  const code = linkCode(link, { flow, homeRepo, repoName, codeStatus });
  if (code) return <CodeBlock {...code} readSnippet={readSnippet} />;
  return (
    <>
      <p className="panel-place"><span className="code-name">{placeOf(at, homeRepo, repoName)}:{at.line}</span></p>
      <p>이 흐름의 파일이 아니어서 코드를 보이지 않음</p>
    </>
  );
}

function EndButtons({ from, to, onSelect }: { from: FlowCard; to: FlowCard } & Pick<PanelProps, "onSelect">) {
  return (
    <div className="panel-buttons">
      {endsOf(from, to).map(({ label, card, target }) => (
        <button key={label} type="button" className="flow-button" aria-label={`${label}: ${kindOf(card)} ${titleOf(card)}`} onClick={() => onSelect(target)}>{label}</button>
      ))}
    </div>
  );
}
