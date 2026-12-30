import type { AnalyzerLogin, FailureCode, ScanResult } from "./api";
import type { ActivityKind, LinkKind, NodeKind, TriggerKind } from "./analyzerSchema";

// Korean names of the kinds shown on the flow screen (2-5 domain-entities §2.6).
export const NODE_KIND_LABELS: Record<NodeKind, string> = {
  screen: "화면",
  send: "보냄",
  endpoint: "엔드포인트",
  filter: "필터",
  function: "함수",
  queue_action: "큐 액션",
  external_call: "외부 호출",
  socket_event: "소켓 이벤트",
  cron: "예약 작업",
  db_query: "DB 조회",
};

export const GROUP_LABEL = "묶음";

export const LINK_KIND_LABELS: Record<LinkKind, string> = {
  call: "호출",
  register: "등록",
  contain: "포함",
  boundary: "서비스 경계",
};

/** What starts a flow from outside the readable code (2-9 R284). */
export const TRIGGER_KIND_LABELS: Record<TriggerKind, string> = {
  schedule: "예약 실행",
  event: "이벤트",
  external_call: "외부 호출",
  unknown: "알 수 없음",
};

export const ACTIVITY_KIND_LABELS: Record<ActivityKind, string> = {
  read: "읽기",
  search: "검색",
  run: "실행",
  edit: "수정",
  external: "외부 조회",
};

/** Chips of a step whose file differs from the analyzed one. "missing" is about now; a file missing at analysis time has the reason label 「파일 없음」. */
export const STALE_LABELS: Record<"changed" | "missing" | "repo_missing", string> = {
  changed: "코드 바뀜",
  missing: "지금 파일 없음",
  repo_missing: "지금 레포 없음",
};

/** R204: short text and next step of each failure code. `next` is null when there is nothing to do. */
export const FAILURE_TEXT: Record<FailureCode, { short: string; next: string | null }> = {
  auth_failed: { short: "Claude Code에 로그인되어 있지 않습니다.", next: "터미널에서 claude를 실행해 로그인한 뒤 다시 분석하세요." },
  usage_limit: { short: "사용량 한도에 걸려 분석을 멈췄습니다.", next: "한도가 풀린 뒤 다시 분석하세요." },
  timeout: { short: "분석이 시간 제한을 넘었습니다.", next: "다시 분석하세요." },
  schema_mismatch: { short: "분석기의 답이 정해진 형식에 맞지 않았습니다.", next: "다시 분석하세요. 되풀이되면 분석기 점검을 실행하세요." },
  incomplete_output: { short: "분석기의 답이 중간에 끊겼습니다.", next: "다시 분석하세요." },
  process_exit: { short: "분석기가 도중에 끝났습니다.", next: "다시 분석하세요. 되풀이되면 분석기 점검을 실행하세요." },
  start_check_failed: { short: "분석기를 시작하지 못했습니다.", next: "설정에서 분석기 점검을 실행해 원인을 확인하세요." },
  cancelled: { short: "분석을 취소했습니다.", next: null },
  server_restart: { short: "서버가 다시 시작되어 분석이 멈췄습니다.", next: "다시 분석하세요." },
  code_changed: { short: "이어서 분석하기 전에 코드가 더 바뀌었습니다.", next: "다시 분석하세요." },
};

/**
 * 2-14: why explaining a flow ended early, as a phrase that goes into a sentence. A job that was stopped has no reason to
 * say; the last three never come with a failed one.
 */
export const EXPLAIN_FAILURE_TEXT: Record<FailureCode, string> = {
  auth_failed: "Claude Code에 로그인되어 있지 않음",
  usage_limit: "사용량 한도에 걸림",
  timeout: "시간 제한을 넘음",
  schema_mismatch: "분석기의 답이 형식에 맞지 않거나 끊김",
  incomplete_output: "분석기의 답이 형식에 맞지 않거나 끊김",
  process_exit: "분석기가 도중에 끝남",
  start_check_failed: "분석기를 시작하지 못함",
  cancelled: "도중에 멈춤",
  server_restart: "서버가 다시 시작됨",
  code_changed: "도중에 멈춤",
};

/**
 * R220: what to do after a probe that failed, on the screen that has the probe. R204's next step with 분석 made 점검 and
 * every pointer to the analyzer probe dropped, so schema_mismatch and process_exit keep only 「다시 점검하세요.」; none
 * points at an analysis. null where nothing is left: start_check_failed, whose R204 step only points at the probe (the
 * details say why the analyzer did not start), and cancelled, which has no step in R204 either.
 */
export const PROBE_NEXT_TEXT: Record<FailureCode, string | null> = {
  auth_failed: "터미널에서 claude를 실행해 로그인한 뒤 다시 점검하세요.",
  usage_limit: "한도가 풀린 뒤 다시 점검하세요.",
  timeout: "다시 점검하세요.",
  schema_mismatch: "다시 점검하세요.",
  incomplete_output: "다시 점검하세요.",
  process_exit: "다시 점검하세요.",
  start_check_failed: null,
  cancelled: null,
  server_restart: "다시 점검하세요.",
  code_changed: null,
};

const RESUME_NEXT = "「이어서 분석」을 누르면 마친 데서 계속합니다.";
/** R317: R204's next step of a run that kept its results: it points at 「이어서 분석」, not at starting over. */
export const RESUME_NEXT_TEXT: Record<FailureCode, string | null> = {
  auth_failed: `터미널에서 claude를 실행해 로그인하세요. 그 뒤에 ${RESUME_NEXT}`,
  usage_limit: `한도가 풀린 뒤 ${RESUME_NEXT}`,
  timeout: RESUME_NEXT,
  schema_mismatch: `${RESUME_NEXT} 되풀이되면 분석기 점검을 실행하세요.`,
  incomplete_output: RESUME_NEXT,
  process_exit: `${RESUME_NEXT} 되풀이되면 분석기 점검을 실행하세요.`,
  start_check_failed: FAILURE_TEXT.start_check_failed.next,
  cancelled: null,
  server_restart: RESUME_NEXT,
  code_changed: "「이어서 분석」을 다시 눌러 바뀐 파일을 확인하세요.",
};

/** R204: codes that add the link to the analyzer probe in settings. */
export const PROBE_LINK_CODES: ReadonlySet<FailureCode> = new Set<FailureCode>(["auth_failed", "start_check_failed", "schema_mismatch", "process_exit"]);

const PLAN_LABELS: Record<NonNullable<Extract<AnalyzerLogin, { state: "signed_in" }>["plan"]>, string> = { pro: "Pro", max: "Max", team: "Team", enterprise: "Enterprise" };

/** R315: how the analyzer is signed in; never who. */
export function loginText(login: AnalyzerLogin): string {
  switch (login.state) {
    case "signed_in":
      if (!login.subscription) return "분석기 로그인: Claude 구독이 아닌 방식";
      return login.plan === null ? "분석기 로그인: Claude 구독" : `분석기 로그인: Claude 구독(${PLAN_LABELS[login.plan]})`;
    case "signed_out":
      return "분석기가 로그인되어 있지 않습니다. 터미널에서 claude를 열어 로그인하세요.";
    case "unknown":
      return "분석기 로그인을 확인하지 못했습니다.";
  }
}

/** R217: why a folder was not taken as a repo. */
export const SKIP_REASON_TEXT: Record<ScanResult["skipped"][number]["reason"], string> = {
  no_commits: "커밋이 없음",
  not_toplevel: "레포의 맨 위 폴더가 아님",
  git_failed: "git이 읽지 못함",
  unreadable: "폴더를 읽지 못함",
};

/** R219: model names offered as presets, from the Claude Code docs (2026-12-18). */
export const MODEL_PRESETS = ["opus", "sonnet", "haiku", "fable"] as const;

/**
 * R104, R213, R219: a model name the server passes to `claude --model`: plain characters that never start like a flag.
 * The server checks the bodies with it and the settings screen the name typed in 「직접 입력」.
 */
export const MODEL_PATTERN = /^[A-Za-z0-9._:/][A-Za-z0-9._:/-]{0,127}$/;
