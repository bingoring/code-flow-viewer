// The lists of a step's panel (2-5 R157): the steps of a group, the steps in front and what the session did here.
import { HiddenComma } from "../MetaRow";
import type { CodeSource } from "./CodeBlock";
import type { FlowCard } from "./model";
import type { NextStep } from "./nextSteps";
import { Section, SessionProblem, VerdictLine, verdictOf, type PanelProps } from "./PanelParts";
import { activitiesOf, stepsBefore, stepsInside } from "./panelRows";
import { cardLabel, ErrorTag, kindOf, Mark, MARK_LABELS, Stale } from "./StepCard";
import { Dot, timeLabels } from "./Timeline";
import { OUTSIDE_LABEL } from "./TriggerCard";

/** The steps of a group. Their buttons are named as in the diagram. */
export function ChildSteps({ card, repoName, onSelect }: Pick<PanelProps, "repoName" | "onSelect"> & { card: FlowCard }) {
  if (card.children.length === 0) return null;
  return (
    <Section title="하위 단계">
      <ul className="panel-list">
        {stepsInside(card).map(({ card: c, target }) => (
          <li key={c.id}>
            <button type="button" className="panel-row" aria-label={cardLabel(c, repoName)} onClick={() => onSelect(target)}>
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

/**
 * R253: where the flow goes on, each with a way there. `lane` is the repo of this step: a name of another one is told.
 * `shown`: the lines of the code above, which tells why a step is called below its line. Without one there it stands here (R278).
 */
export function StepsAfter({ steps, lane, shown, repoName, onSelect }: Pick<PanelProps, "repoName" | "onSelect"> & { steps: NextStep[]; lane: string; shown: CodeSource["range"] | null }) {
  if (steps.length === 0) return null;
  return (
    <Section title="다음 단계">
      <ul className="panel-list">
        {steps.map(({ card, verdict, line, why }, i) => (
          <li key={i}>
            <button type="button" className="panel-row" onClick={() => onSelect({ kind: "step", stepId: card.id })}>
              <span className="panel-name">{card.name}</span>
              {card.lane !== lane && <><HiddenComma /><span className="panel-note">{repoName(card.lane)}</span></>}
              {line !== null && <><HiddenComma /><span className="panel-note">{line}번 줄</span></>}
              {!verdict.confirmed && <><HiddenComma /><Mark mark="unconfirmed" /></>}
              {why !== null && !(shown && line !== null && line >= shown.from && line <= shown.to) && <><HiddenComma /><span className="row-role">{why}</span></>}
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** R157, R253: the steps in front, each with a way there and one to the panel of the link. A link without a line has no panel, so its reason stands here. What starts the step from outside the code comes first (2-9 R285). */
export function StepsBefore({ flow, model, onSelect, stepId }: Pick<PanelProps, "flow" | "model" | "onSelect"> & { stepId: number }) {
  const rows = stepsBefore(flow, model, stepId);
  const outside = model.triggers.find((t) => t.stepId === stepId);
  if (rows.length === 0 && !outside) return null;
  return (
    <Section title="앞 단계">
      <ul className="panel-list">
        {outside && (
          <li>
            <button type="button" className="panel-row" onClick={() => onSelect({ kind: "trigger", stepId })}>
              <span className="panel-name is-outside">{outside.trigger.name}</span><HiddenComma /><span className="panel-note">{OUTSIDE_LABEL}</span>
            </button>
          </li>
        )}
        {rows.map(({ card: { id, name }, kind, verdict: v, target }, i) => {
          const verdict = verdictOf(v);
          if (target === null) {
            return (
              <li key={i}>
                <div className="panel-row is-text"><span className="panel-name">{name}</span><span className="panel-note">{kind}</span><VerdictLine {...verdict} /></div>
              </li>
            );
          }
          return (
            <li key={i} className="panel-pair">
              <button type="button" className="panel-row" onClick={() => onSelect({ kind: "step", stepId: id })}><span className="panel-name">{name}</span></button>
              <button type="button" className="panel-row" aria-label={`${kind} 연결, ${MARK_LABELS[verdict.mark]}, ${name}에서`} onClick={() => onSelect(target)}>
                <span className="link-name">{kind} 연결</span><Mark mark={verdict.mark} />
              </button>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

/** R157: the activities of the step, guesses too, each with a way to its panel. */
export function SeenBy({ model, sessionView, onRetrySessionView, onSelect, stepId }: Pick<PanelProps, "model" | "sessionView" | "onRetrySessionView" | "onSelect"> & { stepId: number }) {
  const rows = activitiesOf(model, stepId);
  if (rows.length === 0) return null;
  const details = sessionView?.kind === "ok" ? sessionView.value.activities : [];
  const times = timeLabels(rows.map((r) => r.item), details);
  return (
    <Section title="세션이 본 순서">
      <ul className="panel-list">
        {rows.map(({ item: { seq, number, summary, match }, target }) => {
          const detail = details.find((d) => d.seq === seq);
          const time = times.get(seq);
          return (
            <li key={seq}>
              <button type="button" className="panel-row" onClick={() => onSelect(target)}>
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
