// Turns a flow read from the API into cards, wires, lanes and timeline items (2-5 R139~R141, R148~R152). Pure.
import type { ActivityKind, NodeKind } from "../../shared/analyzerSchema";
import type { AnalysisRunDetail, CodeStatusResponse, FlowGraph, FlowGraphLink, FlowGraphStep, StepVerdicts, Trigger } from "../../shared/api";
import { computeStepVerdicts } from "../../shared/flowVerdicts";
import { REASON_LABELS } from "../../shared/verdicts";
import { CARD_H, cardHeight, OUTSIDE_LANE, widestGaps, wireIdOf, type CardScope, type FlowLayout, type LayoutWire, type PartTitle } from "./layout";
import { layoutParts, splitView, type ViewPart } from "./parts";

export type StepMark = "confirmed" | "unconfirmed" | "detached";
export type StaleMark = "changed" | "missing" | "repo_missing";

export interface FlowCard {
  id: number; // flow step id
  lane: string; // repo key
  scope: CardScope; // which toggle shows the card: main = always shown (R139). A child has the scope of its group card.
  kind: NodeKind | "group";
  name: string;
  mark: StepMark;
  seen: boolean; // solid border
  error: boolean;
  stale: StaleMark | null;
  /** Timeline numbers of the matching activities, ascending. */
  numbers: number[];
  /** Group cards only, in child order. */
  children: FlowCard[];
}

export interface FlowWire {
  id: string; // wireIdOf the two card ids
  from: number;
  to: number;
  /** Indexes into FlowGraph.links. */
  links: number[];
  confirmed: boolean;
}

/** What starts an entry from outside the code (2-9 R281). It is no step: no list, count or verdict of the steps has it. */
export interface FlowTrigger {
  id: number; // of its card in the diagram: no step has a negative id
  stepId: number; // the entry it starts
  cardId: number; // the card of that step
  scope: CardScope; // that of the entry
  trigger: Trigger;
}

/** Where the flow starts, for the parts of the diagram (2-13 R432). */
export interface FlowEntry {
  stepId: number;
  cardId: number; // the card of that step
  scope: CardScope; // which toggle shows what it leads to
  title: PartTitle;
}

export interface TimelineItem {
  number: number; // 1..N in this flow
  seq: number;
  kind: ActivityKind;
  summary: string;
  stepId: number | null;
  match: "match" | "guess" | null;
}

export interface FlowModel {
  lanes: string[]; // repo keys, top to bottom: those of the main cards first (R141)
  cards: FlowCard[]; // every card of the flow, in visit order
  wires: FlowWire[];
  /** For each link of the flow, in its order, the ids of the lines it runs along, from its start to its end (2-9 R261). */
  linkWires: string[][];
  triggers: FlowTrigger[];
  entries: FlowEntry[]; // the main one first
  timeline: TimelineItem[];
  otherEntries: number;
  detachedSteps: number; // steps with mark "detached", groups not counted
  ratio: { confirmed: number; counted: number };
  /** Card that shows a step: its group card for a child step, else itself. */
  cardOf: Map<number, number>;
}

export function hasMainEntry(flow: FlowGraph): boolean {
  return flow.entries.some((e) => e.role === "main");
}

/** The entries in the order that decides over cards and parts: the main one, then the others as they are stored. */
const entriesInOrder = (flow: FlowGraph): FlowGraph["entries"] => flow.entries.toSorted((a, b) => Number(b.role === "main") - Number(a.role === "main"));

/** The steps by id, the groups of an owner in flow order and the children of a group in child order. */
interface StepIndex {
  byId: Map<number, FlowGraphStep>;
  groupsOf(ownerId: number): FlowGraphStep[];
  childrenOf(groupId: number): FlowGraphStep[];
}

function indexSteps(flow: FlowGraph): StepIndex {
  const groups = Map.groupBy(flow.steps.filter((s) => s.group), (s) => s.group!.ownerStepId);
  const children = Map.groupBy(
    flow.steps.filter((s) => s.child).sort((a, b) => a.child!.order - b.child!.order),
    (s) => s.child!.groupStepId,
  );
  return {
    byId: new Map(flow.steps.map((s) => [s.id, s])),
    groupsOf: (id) => groups.get(id) ?? [],
    childrenOf: (id) => children.get(id) ?? [],
  };
}

/**
 * R141: breadth first over the links from the main entry, then from each other entry in order, then the steps left in
 * flow order. A step brings its groups and their children right behind it.
 */
export function visitOrder(flow: FlowGraph): number[] {
  const { groupsOf, childrenOf } = indexSteps(flow);
  const outgoing = Map.groupBy(flow.links, (l) => l.fromStepId);
  const seen = new Set<number>();
  const add = (id: number, queue: number[]): void => {
    if (seen.has(id)) return;
    seen.add(id);
    queue.push(id);
    for (const s of [...groupsOf(id), ...childrenOf(id)]) add(s.id, queue);
  };
  for (const e of entriesInOrder(flow)) {
    const queue: number[] = [];
    add(e.stepId, queue);
    for (const from of queue) for (const l of outgoing.get(from) ?? []) add(l.toStepId, queue);
  }
  // A group or child listed before its owner waits for it. The last pass only finds groups that own themselves.
  for (const s of flow.steps) if (s.node && !s.child) add(s.id, []);
  for (const s of flow.steps) add(s.id, []);
  return [...seen];
}

/** R139: the calculation scopes of the flow: the main path (the whole flow without one) and, beside a main path, each other entry. */
function calcScopes(flow: FlowGraph): { main: StepVerdicts; others: StepVerdicts[] } {
  const others = hasMainEntry(flow) ? flow.entries.filter((e) => e.role === "other") : [];
  return { main: computeStepVerdicts(flow), others: others.map((e) => computeStepVerdicts(flow, e.stepId)) };
}

/** The scopes a step is counted in: the main one alone when it is there, else those of the other entries that reach it. None for a detached step. */
function scopesOf({ main, others }: ReturnType<typeof calcScopes>, stepId: number): StepVerdicts[] {
  return stepId in main.stepVerdicts ? [main] : others.filter((o) => stepId in o.stepVerdicts);
}

/** R152: numbers the activities of the flow from 1 in seq order. */
function buildTimeline(flow: FlowGraph): TimelineItem[] {
  return flow.activities
    .toSorted((a, b) => a.seq - b.seq)
    .map((a, i) => ({ number: i + 1, seq: a.seq, kind: a.kind, summary: a.summary, stepId: a.stepId, match: a.verdict }));
}

/**
 * R140: the wires between cards. An owner's groups are a chain between its card and its next steps, so a link that leaves
 * the owner runs along all of the chain (2-9 R261) but is held by the last wire alone.
 */
function buildWires(flow: FlowGraph, index: StepIndex, cardOf: Map<number, number>): Pick<FlowModel, "wires" | "linkWires"> {
  const wires = new Map<string, FlowWire>();
  const put = (from: number, to: number, link?: number): void => {
    if (from === to) return;
    const id = wireIdOf({ from, to });
    let wire = wires.get(id);
    if (!wire) wires.set(id, (wire = { id, from, to, links: [], confirmed: false }));
    if (link !== undefined) wire.links.push(link);
  };

  const chains = new Map<number, number[]>(); // step id -> its card and then its groups
  const before = new Map<number, number>(); // group step id -> the card in front of it in its chain
  for (const s of flow.steps) {
    const chain = [cardOf.get(s.id)!, ...index.groupsOf(s.id).map((g) => g.id)];
    chain.slice(1).forEach((id, i) => {
      before.set(id, chain[i]!);
      put(chain[i]!, id);
    });
    chains.set(s.id, chain);
  }
  /** The cards a link goes through. A link into a group ends there, also one that starts in it. */
  const cardsAlong = (from: number, to: number): number[] => {
    const chain = chains.get(from)!;
    const groupId = index.byId.get(to)!.child?.groupStepId;
    // The next steps of a child leave from its group card, not from the groups the child owns itself.
    if (groupId === undefined) return [...(index.byId.get(from)!.child ? chain.slice(0, 1) : chain), to];
    return chain.includes(groupId) ? chain.slice(0, chain.indexOf(groupId) + 1) : [before.get(groupId)!, groupId];
  };
  const linkWires = flow.links.map((l, i): string[] => {
    if (l.fromStepId === l.toStepId) return [];
    const along = cardsAlong(l.fromStepId, l.toStepId);
    const last = along.at(-1)!;
    put(along.at(-2) ?? before.get(last)!, last, i);
    return along.slice(1).map((to, k) => wireIdOf({ from: along[k]!, to }));
  });

  for (const w of wires.values()) w.confirmed = w.links.length > 0 && w.links.every((i) => flow.links[i]!.verdict.confirmed);
  return { wires: [...wires.values()], linkWires };
}

/** R139: a card that an always-shown card leads to is always shown too. Its mark stays. */
function showReachedCards(cards: FlowCard[], wires: FlowWire[]): void {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const next = Map.groupBy(wires, (w) => w.from);
  const queue = cards.filter((c) => c.scope === "main");
  for (const from of queue) {
    for (const w of next.get(from.id) ?? []) {
      const to = byId.get(w.to)!;
      if (to.scope === "main") continue;
      for (const c of [to, ...to.children]) c.scope = "main";
      queue.push(to);
    }
  }
}

/** The lines from the triggers to the entries they start. They are no links, so no FlowWire stands for them. */
export const triggerWire = ({ id, cardId }: FlowTrigger): LayoutWire => ({ from: id, to: cardId, confirmed: false, outside: true });

export function buildFlowModel(flow: FlowGraph, codeStatus: CodeStatusResponse | null): FlowModel {
  const index = indexSteps(flow);
  const { main, others } = calcScopes(flow);
  const timeline = buildTimeline(flow);
  const numbers = Map.groupBy(timeline.filter((t) => t.match === "match"), (t) => t.stepId);
  const fileKey = (repoKey: string, path: string): string => `${repoKey}\0${path}`;
  const fileStates = new Map(codeStatus?.files.map((f) => [fileKey(f.repoKey, f.path), f.state]));

  const scopeOf = (id: number): CardScope => {
    if (id in main.stepVerdicts) return "main";
    return others.some((o) => id in o.stepVerdicts) ? "other" : "detached";
  };
  // One confirming entry is enough. A step of the main path has the main verdict in every scope (2-4 R127).
  const markOf = (id: number): StepMark => {
    const verdicts = [main, ...others].flatMap((o) => o.stepVerdicts[id] ?? []);
    if (verdicts.length === 0) return "detached";
    return verdicts.includes(true) ? "confirmed" : "unconfirmed";
  };

  const nodeCard = (s: FlowGraphStep, scope: CardScope): FlowCard => {
    const node = s.node!;
    const state = fileStates.get(fileKey(node.repoKey, node.path));
    return {
      id: s.id,
      lane: node.repoKey,
      scope,
      kind: node.kind,
      name: node.name,
      mark: markOf(s.id),
      seen: s.sessionSeen,
      error: s.isError,
      stale: state === "changed" || state === "missing" || state === "repo_missing" ? state : null,
      numbers: (numbers.get(s.id) ?? []).map((t) => t.number),
      children: [],
    };
  };
  const groupCard = (s: FlowGraphStep): FlowCard => {
    const steps = index.childrenOf(s.id);
    // A child can be an entry itself, with nothing that leads to its group.
    const scopes = [s, ...steps].map((c) => scopeOf(c.id));
    const scope = (["main", "other"] as const).find((x) => scopes.includes(x)) ?? "detached";
    const children = steps.map((c) => nodeCard(c, scope));
    const confirmed = children.length > 0 && children.every((c) => c.mark === "confirmed");
    const stale = new Set(children.flatMap((c) => c.stale ?? []));
    return {
      id: s.id,
      lane: index.byId.get(s.group!.ownerStepId)!.node!.repoKey,
      scope,
      kind: "group",
      name: s.group!.name,
      mark: scope === "detached" ? "detached" : confirmed ? "confirmed" : "unconfirmed",
      seen: children.length > 0 && children.every((c) => c.seen),
      error: children.some((c) => c.error),
      stale: stale.size > 1 ? "changed" : ([...stale][0] ?? null),
      numbers: children.flatMap((c) => c.numbers).sort((a, b) => a - b),
      children,
    };
  };

  const cards = visitOrder(flow)
    .map((id) => index.byId.get(id)!)
    .filter((s) => !s.child)
    .map((s) => (s.group ? groupCard(s) : nodeCard(s, scopeOf(s.id))));
  const cardOf = new Map(flow.steps.map((s) => [s.id, s.child?.groupStepId ?? s.id]));
  const { wires, linkWires } = buildWires(flow, index, cardOf);
  showReachedCards(cards, wires);

  const entryScope = ({ role }: FlowGraph["entries"][number]): CardScope => (role === "other" && hasMainEntry(flow) ? "other" : "main");
  const entries = entriesInOrder(flow).map((e): FlowEntry => {
    const { node, group } = index.byId.get(e.stepId)!;
    const title: PartTitle = e.trigger ? { name: e.trigger.name, kind: null } : { name: node?.name ?? group!.name, kind: node?.kind ?? null };
    return { stepId: e.stepId, cardId: cardOf.get(e.stepId)!, scope: entryScope(e), title };
  });

  const lanesOf = (list: FlowCard[]): string[] => list.map((c) => c.lane);
  const steps = cards.flatMap((c) => (c.kind === "group" ? c.children : [c]));
  return {
    lanes: [...new Set([...lanesOf(cards.filter((c) => c.scope === "main")), ...lanesOf(cards)])],
    cards,
    wires,
    linkWires,
    triggers: flow.entries.flatMap((e): FlowTrigger[] =>
      e.trigger ? [{ id: -e.stepId, stepId: e.stepId, cardId: cardOf.get(e.stepId)!, scope: entryScope(e), trigger: e.trigger }] : [],
    ),
    entries,
    timeline,
    otherEntries: others.length,
    detachedSteps: steps.filter((c) => c.mark === "detached").length,
    ratio: { confirmed: main.confirmedSteps, counted: main.countedSteps },
    cardOf,
  };
}

/**
 * R139: the cards on the screen, in visit order, and the wires between them. The cards of the main path always show, and
 * a flow without one has no others; the two toggles add the rest. A trigger and an entry show with the path they start
 * (2-9 R281, 2-13 R432).
 */
export function visibleFlow(model: FlowModel, show: { showOther: boolean; showDetached: boolean }): Pick<FlowModel, "cards" | "wires" | "triggers" | "entries"> {
  const shown: Record<CardScope, boolean> = { main: true, other: show.showOther, detached: show.showDetached };
  const cards = model.cards.filter((c) => shown[c.scope]);
  const ids = new Set(cards.map((c) => c.id));
  return { cards, wires: model.wires.filter((w) => ids.has(w.from) && ids.has(w.to)), triggers: model.triggers.filter((t) => shown[t.scope]), entries: model.entries.filter((e) => shown[e.scope]) };
}

/**
 * The places of what is on the screen, part by part (2-13 R435). The triggers lie in a lane of their own above the repos
 * of their part, which is there only with them (2-9 R281).
 */
export function layoutOf(model: FlowModel, { openGroups, ...show }: { openGroups: ReadonlySet<number>; showOther: boolean; showDetached: boolean }): FlowLayout {
  const partsAt = (setting: typeof show): ViewPart[] => {
    const { cards, wires, triggers, entries } = visibleFlow(model, setting);
    return splitView({
      laneOrder: [OUTSIDE_LANE, ...model.lanes],
      cards: [
        ...triggers.map((t) => ({ id: t.id, lane: OUTSIDE_LANE, scope: t.scope, height: CARD_H })),
        ...cards.map((c) => ({ id: c.id, lane: c.lane, scope: c.scope, height: cardHeight(c.children.length, openGroups.has(c.id)) })),
      ],
      wires: [...triggers.map(triggerWire), ...wires],
    }, entries);
  };
  const everySetting = [false, true].flatMap((showOther) => [false, true].flatMap((showDetached) => partsAt({ showOther, showDetached })));
  return layoutParts(partsAt(show), widestGaps(everySetting.map((p) => p.input)));
}

/**
 * W1 step 3: what a repo is called on the screen: its display name in the run, or the last piece of its key when the run
 * could not be read. The key of a repo without a remote is only a hash, so of that the start has to do.
 */
export function repoNameOf(run: AnalysisRunDetail | null): (repoKey: string) => string {
  const names = new Map(run?.codeState?.repos.map((r) => [r.repoKey, r.displayName]));
  const nameOfKey = (repoKey: string): string => (repoKey.startsWith("root:") ? `레포 ${repoKey.slice(5, 12)}` : repoKey.slice(repoKey.lastIndexOf("/") + 1));
  return (repoKey) => names.get(repoKey) ?? nameOfKey(repoKey);
}

/** The card of a step, or the child line of it in its group. */
export function findCard(model: FlowModel, stepId: number): FlowCard | undefined {
  const card = model.cards.find((c) => c.id === model.cardOf.get(stepId));
  return card?.id === stepId ? card : card?.children.find((c) => c.id === stepId);
}

/**
 * R150: why a step is not confirmed, as separate sentences; empty for a confirmed step. A detached step whose place is
 * unconfirmed too has the place's reason as a second sentence.
 */
export function stepReasons(flow: FlowGraph, model: FlowModel, stepId: number): string[] {
  const own = findCard(model, stepId);
  if (!own || own.mark === "confirmed") return [];

  const calc = calcScopes(flow);
  const incoming = flow.links.filter((l) => l.toStepId === stepId);
  const place = flow.steps.find((s) => s.id === stepId)!.node?.verdict;
  const placeReason = place && !place.confirmed ? [REASON_LABELS[place.reason]] : [];

  if (own.mark === "detached") {
    const behindCounted = incoming.some((l) => l.fromStepId in calc.main.stepVerdicts);
    return [behindCounted ? "앞 단계가 시작점에서 이어지지 않음" : "시작점에서 이어지지 않음", ...placeReason];
  }
  if (own.kind === "group") {
    const open = own.children.filter((c) => c.mark !== "confirmed").length;
    return [own.children.length === 0 ? "하위 단계가 없음" : `하위 단계 ${open}개가 확인 안 됨`];
  }
  if (placeReason.length > 0) return placeReason;

  const scopes = scopesOf(calc, stepId);
  const labels = new Set<string>();
  for (const l of incoming) {
    if (!l.verdict.confirmed && scopes.some((o) => l.fromStepId in o.stepVerdicts)) labels.add(REASON_LABELS[l.verdict.reason]);
  }
  return [labels.size === 0 ? "앞 단계에서 오는 연결이 없음" : `들어오는 연결: ${[...labels].join(", ")}`];
}

export interface IncomingLink {
  link: FlowGraphLink;
  /** The wire that holds the link; null for a link of a step to itself (R140). */
  wireId: string | null;
  /** The link comes from outside the scopes the step is counted in, so it does not count for its verdict. */
  outside: boolean;
}

/** R157: the links into a step, in flow order, with those from outside its scopes behind the others. */
export function incomingLinks(flow: FlowGraph, model: FlowModel, stepId: number): IncomingLink[] {
  const scopes = scopesOf(calcScopes(flow), stepId);
  return flow.links
    .flatMap((link, i): IncomingLink[] => {
      if (link.toStepId !== stepId) return [];
      const outside = scopes.length > 0 && !scopes.some((o) => link.fromStepId in o.stepVerdicts);
      return [{ link, wireId: model.wires.find((w) => w.links.includes(i))?.id ?? null, outside }];
    })
    .sort((a, b) => Number(a.outside) - Number(b.outside));
}

/** A file of a repo, as the API names it. */
export interface RepoFile {
  repoKey: string;
  path: string;
}

export const isSameFile = (a: RepoFile, b: RepoFile): boolean => a.repoKey === b.repoKey && a.path === b.path;

/** R158: whether the server hands out the code of a file for this flow (R136): files of steps, of evidence, of triggers and of causes in the code. */
export function isFlowFile(flow: FlowGraph, file: RepoFile): boolean {
  const files: (RepoFile | null)[] = [
    ...flow.steps.map((s) => s.node),
    ...flow.links.map((l) => l.evidence),
    ...flow.entries.map((e) => e.trigger?.line ?? null),
    ...(flow.debug?.causes ?? []).map((c) => (c.line.kind === "state" ? c.line : null)),
  ];
  return files.some((f) => f !== null && isSameFile(f, file));
}
