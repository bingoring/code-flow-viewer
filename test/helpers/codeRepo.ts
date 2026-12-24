import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LinkKey, LinkKind, NodeKind } from "../../src/shared/analyzerSchema";
import { nodeKey } from "../../src/shared/locator";
import type { Verdict } from "../../src/shared/verdicts";
import { CodeReader } from "../../src/server/verify/codeReader";
import { verifyLink } from "../../src/server/verify/links";
import { verifyNode } from "../../src/server/verify/nodes";
import type { VerifiedNode } from "../../src/server/verify/types";
import type { scratch } from "./scratch";

/** A place in a made-up repo: `src/a.ts:3-5`, or `src/a.ts:3` for one line. */
type Place = string;

const say = (v: Verdict): string => (v.confirmed ? "confirmed" : v.reason);

function placeOf(at: Place): { path: string; lineStart: number; lineEnd: number } {
  const [, path, first, last] = /^(.+):(\d+)(?:-(\d+))?$/.exec(at)!;
  return { path: path!, lineStart: Number(first), lineEnd: Number(last ?? first) };
}

/** A repo of made-up files, and what the verifier says of steps and links in it. */
export function codeRepo(s: ReturnType<typeof scratch>, files: Record<string, string[]>) {
  const dir = s.realDir("code-");
  for (const [path, lines] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), `${lines.join("\n")}\n`);
  }
  const reader = new CodeReader(new Map([["api", dir]]));
  const node = async (kind: NodeKind, locator: string, at: Place): Promise<VerifiedNode> => ({
    key: nodeKey("api", kind, locator), repoKey: "api", kind, locator, name: locator, ...placeOf(at), inputs: [], outputs: [], role: null, notes: [],
    ...(await verifyNode({ node: { repo: "api", kind, locator, ...placeOf(at) } }, reader, new Set())),
  });
  return {
    node,
    reader,
    /** The verdict of a step. */
    step: async (kind: NodeKind, locator: string, at: Place): Promise<string> => say((await node(kind, locator, at)).verdict),
    /** The verdict of a link; `evidence` is a place of one line. */
    link: async (kind: LinkKind, from: VerifiedNode, to: VerifiedNode, evidence?: Place, linkKey?: LinkKey): Promise<string> => {
      const at = evidence === undefined ? undefined : placeOf(evidence);
      const claim = { kind, evidence: at === undefined ? [] : [{ repo: "api", path: at.path, line: at.lineStart }], ...(linkKey && { linkKey }) };
      return say((await verifyLink(claim, from, to, reader, new Set())).verdict);
    },
  };
}
