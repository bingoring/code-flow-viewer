// Pure comparison and report code of the SDK crosscheck (R81, W6). No file or SDK access here.
import { cutCodePoints } from "../../src/server/sessions/records";
import { TITLE_CODE_POINTS } from "../../src/server/sessions/summary";
import { emptyFacts, type FileFacts } from "./facts";

export type Mismatch = "not_found" | "message_order" | "subagent_ids" | "subagent_order" | "title" | "created_at";

export const MISMATCH_KINDS: Mismatch[] = ["not_found", "message_order", "subagent_ids", "subagent_order", "title", "created_at"];

export interface OursView {
  userAssistantUuids: string[];
  subagents: Map<string, string[]>;
  title: string;
  startedAt: string | null;
  customTitle: string | null;
  /** Structural facts of the main file and of each subagent file (W6 step 3). Missing means no facts. */
  facts?: FileFacts;
  subagentFacts?: Map<string, FileFacts>;
}

export interface SdkView {
  /** False when getSessionInfo returned nothing. */
  infoFound: boolean;
  messageUuids: string[];
  subagents: Map<string, string[]>;
  customTitle?: string;
  createdAt?: number;
}

/** Known differences, counted per occurrence; they are never mismatches. */
export interface KnownCounts {
  queued: number;
  compactionReorder: number;
  parallelToolOrder: number;
  snapshotStart: number;
}

export const emptyKnown = (): KnownCounts => ({ queued: 0, compactionReorder: 0, parallelToolOrder: 0, snapshotStart: 0 });

const CREATED_AT_TOLERANCE_MS = 1000;

/**
 * W6 step 3 for one file: true when the SDK list holds a uuid we do not have, or an order inversion that
 * neither a compaction boundary nor two tool-call records explains. Counts known differences into `known`.
 */
export function orderDiffers(sdkUuids: string[], ours: string[], facts: FileFacts, known: KnownCounts): boolean {
  const rest = sdkUuids.filter((u) => !facts.queuedIds.has(u));
  known.queued += sdkUuids.length - rest.length;
  const pos = new Map<string, number>();
  ours.forEach((u, i) => {
    if (!pos.has(u)) pos.set(u, i);
  });
  if (rest.some((u) => !pos.has(u))) return true;
  let differs = false;
  for (let i = 1; i < rest.length; i++) {
    const prev = rest[i - 1]!;
    const cur = rest[i]!;
    if (pos.get(cur)! >= pos.get(prev)!) continue;
    if (facts.preserved.has(prev) || facts.preserved.has(cur)) known.compactionReorder++;
    else if (facts.toolCall.has(prev) && facts.toolCall.has(cur)) known.parallelToolOrder++;
    else differs = true;
  }
  return differs;
}

export function compareSession(ours: OursView, sdk: SdkView): { mismatches: Mismatch[]; known: KnownCounts } {
  const out: Mismatch[] = [];
  const known = emptyKnown();
  // The SDK did not find the session: no info, or no messages where our main session has user/assistant records.
  if (!sdk.infoFound || (ours.userAssistantUuids.length > 0 && sdk.messageUuids.length === 0)) out.push("not_found");
  // Ours may hold more than the SDK (dropped branches, records before compaction), never less or reordered.
  if (orderDiffers(sdk.messageUuids, ours.userAssistantUuids, ours.facts ?? emptyFacts(), known)) out.push("message_order");

  const ourIds = [...ours.subagents.keys()].sort();
  const sdkIds = [...sdk.subagents.keys()].sort();
  if (ourIds.length !== sdkIds.length || ourIds.some((id, i) => id !== sdkIds[i])) out.push("subagent_ids");

  let subagentDiffers = false;
  for (const [id, sdkUuids] of sdk.subagents) {
    const mine = ours.subagents.get(id);
    // No early exit: known differences of every subagent are counted.
    if (mine && orderDiffers(sdkUuids, mine, ours.subagentFacts?.get(id) ?? emptyFacts(), known)) subagentDiffers = true;
  }
  if (subagentDiffers) out.push("subagent_order");

  if (sdk.customTitle !== undefined) {
    // Our titles are kept cut to 40 code points (R60, R61), so the SDK's is cut the same way.
    const want = cutCodePoints(sdk.customTitle, TITLE_CODE_POINTS);
    if (ours.customTitle !== want && ours.title !== want) out.push("title");
  }

  if (sdk.createdAt !== undefined) {
    const created = sdk.createdAt;
    const within = (t: number): boolean => Math.abs(t - created) <= CREATED_AT_TOLERANCE_MS;
    const started = ours.startedAt === null ? Number.NaN : Date.parse(ours.startedAt);
    if (!within(started)) {
      if ((ours.facts?.snapshotTimesBeforeStart ?? []).some((t) => within(Date.parse(t)))) known.snapshotStart++;
      else out.push("created_at");
    }
  }
  return { mismatches: out, known };
}

export interface CrosscheckReport {
  sessions: number;
  instructions: number;
  activities: number;
  fileEdits: number;
  afterKnown: number;
  afterUnknown: Record<string, number>;
  unknownTypes: Record<string, number>;
  /** Full session ids per mismatch kind; the report prints only the first 8 characters. */
  mismatches: Record<Mismatch, string[]>;
  /** Sessions skipped because the same id has a file in more than one project folder. */
  ambiguousIds: number;
  /** Sessions the SDK found only after the retry without `dir`. */
  retriedWithoutDir: number;
  known: KnownCounts;
}

export function emptyReport(): CrosscheckReport {
  return {
    sessions: 0,
    instructions: 0,
    activities: 0,
    fileEdits: 0,
    afterKnown: 0,
    afterUnknown: {},
    unknownTypes: {},
    mismatches: { not_found: [], message_order: [], subagent_ids: [], subagent_order: [], title: [], created_at: [] },
    ambiguousIds: 0,
    retriedWithoutDir: 0,
    known: emptyKnown(),
  };
}

const LABELS: Record<Mismatch, string> = {
  not_found: "찾지 못함",
  message_order: "메시지 순서",
  subagent_ids: "서브에이전트 id 집합",
  subagent_order: "서브에이전트 메시지 순서",
  title: "제목",
  created_at: "시작 시각",
};

// Keys come from record files; anything that does not look like a plain type or reason name is not printed.
const safeKey = (k: string): string => (/^[A-Za-z0-9_.-]{1,40}$/.test(k) ? k : "(other)");

function countsLine(counts: Record<string, number>): string {
  const merged = new Map<string, number>();
  for (const [k, n] of Object.entries(counts)) merged.set(safeKey(k), (merged.get(safeKey(k)) ?? 0) + n);
  const parts = [...merged].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, n]) => `${k} ${n}`);
  return parts.length ? parts.join(", ") : "없음";
}

const num = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) ? n : 0);

/** Counts and 8-character session id prefixes only; never message text or paths (R81). */
export function formatReport(r: CrosscheckReport): string {
  const unknownAfter = Object.values(r.afterUnknown).reduce((a, b) => a + num(b), 0);
  const lines = [
    `비교한 세션: ${num(r.sessions)}개`,
    `지시 ${num(r.instructions)}개, 작업 ${num(r.activities)}개, 파일 수정 ${num(r.fileEdits)}개`,
    `파일 수정의 수정 뒤 내용: 아는 것 ${num(r.afterKnown)}개, 모르는 것 ${unknownAfter}개 (이유별: ${countsLine(r.afterUnknown)})`,
    `모르는 레코드 종류별: ${countsLine(r.unknownTypes)}`,
    `SDK와 비교하지 않은 세션(같은 id가 여러 폴더에 있음): ${num(r.ambiguousIds)}개`,
    `dir 없이 다시 찾은 세션: ${num(r.retriedWithoutDir)}개`,
    `알려진 차이(다름으로 세지 않음): 대기열 메시지 ${num(r.known?.queued)}개, 압축 보존 재배치 ${num(r.known?.compactionReorder)}개, 병렬 도구 호출 순서 ${num(r.known?.parallelToolOrder)}개, 앞선 백업 기록의 시각 ${num(r.known?.snapshotStart)}개`,
    "SDK와 다른 세션 수:",
  ];
  let any = false;
  for (const kind of MISMATCH_KINDS) {
    const ids = r.mismatches[kind] ?? [];
    if (ids.length > 0) any = true;
    const shown = ids.slice(0, 20).map((id) => String(id).slice(0, 8));
    const more = ids.length > shown.length ? ` 외 ${ids.length - shown.length}개` : "";
    lines.push(`  ${LABELS[kind]}: ${ids.length}개${shown.length ? ` (${shown.join(", ")}${more})` : ""}`);
  }
  lines.push(any ? "결과: 다른 점이 있습니다." : "결과: 모두 같습니다.");
  return lines.join("\n");
}

export function hasMismatch(r: CrosscheckReport): boolean {
  return MISMATCH_KINDS.some((k) => (r.mismatches[k]?.length ?? 0) > 0);
}
