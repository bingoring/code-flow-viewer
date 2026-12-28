import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FlowGraph } from "../../shared/api";
import type { CodeStep } from "../store/explainStore";
import type { ReadableRepo } from "./copies";

// domain-entities §6: the files the explaining calls get, under runs/explain-<run id>/. Nothing of the session is in them.

const writePrivate = (file: string, value: unknown): Promise<void> => writeFile(file, JSON.stringify(value), { mode: 0o600 });

const placeOf = (s: { kind: string; name: string; repoKey: string; path: string; lineStart: number; lineEnd: number; role: string | null }) => ({
  kind: s.kind,
  name: s.name,
  repo: s.repoKey,
  path: s.path,
  lineStart: s.lineStart,
  lineEnd: s.lineEnd,
  ...(s.role === null ? {} : { role: s.role }),
});

/** What is known already, so that nobody looks for it again. Its texts also tell the language to write in. */
const flowOf = ({ title, steps, links }: FlowGraph) => ({
  title,
  steps: steps.map((s) => ({ step: s.id, ...(s.node === null ? { group: s.group!.name } : placeOf(s.node)) })),
  links: links.map((l) => ({ from: l.fromStepId, to: l.toStepId, ...(l.why === null ? {} : { why: l.why }) })),
});

/** Makes `dir` and writes what every call gets. */
export async function writeInputs(dir: string, o: { repos: ReadableRepo[]; flows: FlowGraph[] }): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writePrivate(join(dir, "repos.json"), o.repos);
  await writePrivate(join(dir, "flows.json"), o.flows.map(flowOf));
}

/** The steps of one call. Their ids are their places in the list, from 1. */
export const writeSteps = (dir: string, callIndex: number, steps: CodeStep[]): Promise<void> =>
  writePrivate(join(dir, `steps-${callIndex}.json`), steps.map((s, i) => ({ id: i + 1, ...placeOf(s) })));
