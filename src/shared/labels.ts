import type { ActivityKind, LinkKind, NodeKind } from "./analyzerSchema";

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
