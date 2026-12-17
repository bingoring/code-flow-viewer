import type { LinkKind, NodeKind } from "./analyzerSchema";

/** What a start point can register by name as its handler; a filter is the other thing it registers. */
export const HANDLER_KINDS: readonly NodeKind[] = ["function", "db_query", "external_call"];

/** R118, R158: whether a link of this kind to a node of kind `to` is judged without a line as evidence: the code of its two ends decides. */
export const usesNoEvidence = (kind: LinkKind, to: NodeKind): boolean => kind === "contain" || (kind === "register" && HANDLER_KINDS.includes(to));
