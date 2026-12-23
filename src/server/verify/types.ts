import type { ActivityKind, EntryBasis, LinkKey, LinkKind, NodeKind } from "../../shared/analyzerSchema";
import type { CauseLine, LineText, Symptom, Trigger } from "../../shared/api";
import type { Verdict } from "../../shared/verdicts";

// Verifier output before it is stored (2-4 domain-entities §2.3).
export type { CauseLine };

export interface VerifiedNode {
  key: string;
  repoKey: string;
  kind: NodeKind;
  locator: string;
  name: string;
  path: string;
  lineStart: number;
  lineEnd: number;
  inputs: string[];
  outputs: string[];
  /** R269, R270: the analyzer's words on the step and on lines of it. No verdict looks at them. */
  role: string | null;
  notes: LineText[];
  verdict: Verdict;
  registrationEnd: number | null;
}

export interface VerifiedLink {
  fromKey: string;
  toKey: string;
  kind: LinkKind;
  evidence: { repoKey: string; path: string; line: number } | null;
  claimedLine: number | null;
  /** R172: where the analyzer said the evidence is, whatever the verdict. null: no evidence given, a kind that uses none, or a path outside the copies. */
  claimed: { repoKey: string; path: string; line: number } | null;
  linkKey: LinkKey | null;
  /** R269: what the step it leads to is called for, in the analyzer's words. */
  why: string | null;
  verdict: Verdict;
}

export interface VerifiedFlow {
  index: number;
  title: string;
  sessionTaskIndex: number | null;
  steps: {
    ref: string;
    nodeKey: string | null;
    group: { name: string; ownerRef: string } | null;
    child: { groupRef: string; order: number } | null;
    isError: boolean;
  }[];
  links: { fromRef: string; toRef: string; linkIdx: number }[];
  entries: {
    stepRef: string;
    role: "main" | "other";
    basis: EntryBasis;
    basisActivitySeq: number | null;
    basisVerdict: "accepted" | "rejected" | null;
    trigger: Trigger | null;
  }[];
  debug: {
    symptom: Symptom;
    errorStepRef: string;
    causes: { stepRef: string; line: CauseLine; name: string; activitySeqs: number[]; verdict: Verdict }[];
  } | null;
}

export interface VerifiedActivity {
  seq: number;
  kind: ActivityKind;
  summary: string;
  targets: { repoKey: string; path: string; lineStart?: number; lineEnd?: number; mentioned: boolean }[];
  mappings: { flowIndex: number; stepRef: string | null; verdict: "match" | "guess" | null }[];
}

export interface FileStateRow {
  repoKey: string;
  path: string;
  state: "ok" | "missing" | "unreadable";
  blobSha1: string | null;
}

export interface VerifiedRun {
  nodes: VerifiedNode[];
  links: VerifiedLink[];
  flows: VerifiedFlow[];
  activities: VerifiedActivity[];
  fileStates: FileStateRow[];
  warnings: string[];
}
