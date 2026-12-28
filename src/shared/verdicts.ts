// Verdicts and reason codes (2-4 domain-entities §2.1). Only the verifier writes verdicts.

export const REASON_CODES = [
  "file_missing",
  "line_out_of_range",
  "symbol_missing",
  "string_missing",
  "evidence_outside_from",
  "from_unconfirmed",
  "registration_misplaced",
  "not_in_registration",
  "repo_missing",
  "no_evidence",
  "locator_invalid",
  "path_outside_copy",
  "file_unreadable",
  "edit_not_found",
  "link_kind_mismatch",
  "file_changed",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

/** R161: with these reasons a step has no place in a repo, so there is no code to ask for. */
export const NO_CODE: readonly ReasonCode[] = ["path_outside_copy", "locator_invalid", "repo_missing"];

export type Verdict = { confirmed: true } | { confirmed: false; reason: ReasonCode };

export const REASON_LABELS: Record<ReasonCode, string> = {
  file_missing: "파일 없음",
  line_out_of_range: "줄 범위 밖",
  symbol_missing: "적힌 위치에 이름이 없음",
  string_missing: "근거 줄에 문자열 없음",
  evidence_outside_from: "근거 줄이 앞 단계의 코드 밖",
  from_unconfirmed: "앞 단계가 확인 안 됨",
  registration_misplaced: "등록 줄의 자리가 맞지 않음",
  not_in_registration: "등록 문장에 없음",
  repo_missing: "레포를 찾을 수 없음",
  no_evidence: "분석기가 근거를 대지 않음",
  locator_invalid: "위치 표기 형식이 틀림",
  path_outside_copy: "파일 경로가 레포 밖",
  file_unreadable: "파일을 읽지 못함",
  edit_not_found: "수정 기록에 없음",
  link_kind_mismatch: "연결 종류가 두 단계와 맞지 않음",
  file_changed: "분석을 시작한 뒤 파일이 바뀜",
};
