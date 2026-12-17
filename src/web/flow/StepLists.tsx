// The lists of a step's panel (2-5 R157): the steps of a group, the steps in front and what the session did here.
import { LINK_KIND_LABELS } from "../../shared/labels";
import { findCard, incomingLinks, type FlowCard } from "./model";
import { Section, SessionProblem, VerdictLine, verdictOf, type PanelProps } from "./PanelParts";
import { cardLabel, ErrorTag, kindOf, Mark, MARK_LABELS, Stale } from "./StepCard";
import { Dot, timeLabels } from "./Timeline";

/** The steps of a group. Their buttons are named as in the diagram. */
export function ChildSteps({ card, repoName, onSelect }: Pick<PanelProps, "repoName" | "onSelect"> & { card: FlowCard }) {
  if (card.children.length === 0) return null;
  return (
    <Section title="하위 단계">
      <ul className="panel-list">
        {card.children.map((c) => (
          <li key={c.id}>
            <button type="button" className="panel-row" aria-label={cardLabel(c, repoName)} onClick={() => onSelect({ kind: "step", stepId: c.id })}>
              {c.error && <ErrorTag>에러</ErrorTag>}
              <span className="panel-name">{c.name}</span>
              <span className="panel-note">{kindOf(c)}</span>
              {c.stale && <Stale stale={c.stale} />}
              <Mark mark={c.mark} />
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** R157: the links into the step, each with a way to its panel. One without a line has no panel, so its reason stands here. */
export function StepsBefore({ flow, model, onSelect, stepId }: Pick<PanelProps, "flow" | "model" | "onSelect"> & { stepId: number }) {
  const links = incomingLinks(flow, model, stepId);
  if (links.length === 0) return null;
  return (
    <Section title="앞 단계">
      <ul className="panel-list">
        {links.map(({ link, wireId, outside }, i) => {
          const { name } = findCard(model, link.fromStepId)!;
          const kind = outside ? "다른 진입 경로" : LINK_KIND_LABELS[link.kind];
          const verdict = verdictOf(link.verdict);
          const what = <><span className="panel-name">{name}</span><span className="panel-note">{kind}</span></>;
          return (
            <li key={i}>
              {wireId === null ? (
                <div className="panel-row is-text">{what}<VerdictLine {...verdict} /></div>
              ) : (
                <button type="button" className="panel-row" aria-label={`${name}, ${kind}, ${MARK_LABELS[verdict.mark]}`} onClick={() => onSelect({ kind: "wire", wireId })}>
                  {what}<Mark mark={verdict.mark} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/** R157: the activities of the step, guesses too, each with a way to its panel. */
export function SeenBy({ model, sessionView, onRetrySessionView, onSelect, stepId }: Pick<PanelProps, "model" | "sessionView" | "onRetrySessionView" | "onSelect"> & { stepId: number }) {
  const items = model.timeline.filter((t) => t.stepId === stepId);
  if (items.length === 0) return null;
  const details = sessionView?.kind === "ok" ? sessionView.value.activities : [];
  const times = timeLabels(items, details);
  return (
    <Section title="세션이 본 순서">
      <ul className="panel-list">
        {items.map(({ seq, number, summary, match }) => {
          const detail = details.find((d) => d.seq === seq);
          const time = times.get(seq);
          return (
            <li key={seq}>
              <button type="button" className="panel-row" onClick={() => onSelect({ kind: "activity", seq })}>
                <Dot number={number} guess={match === "guess"} />
                <span>{summary}</span>
                {match === "guess" && <span className="panel-note">추정</span>}
                {detail?.result === "error" && <span className="problem">실패</span>}
                {time && <time className="panel-note" dateTime={detail!.at}>{time}</time>}
              </button>
            </li>
          );
        })}
      </ul>
      {sessionView !== null && sessionView.kind !== "ok" && <SessionProblem onRetry={onRetrySessionView} />}
    </Section>
  );
}
