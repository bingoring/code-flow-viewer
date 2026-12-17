import { describe, it, expect } from "vitest";
import { REASON_CODES, REASON_LABELS } from "../../src/shared/verdicts";

describe("R106: reason codes", () => {
  it("R106: has the 15 codes and a Korean label for each", () => {
    expect(REASON_CODES).toHaveLength(15);
    expect(new Set(REASON_CODES).size).toBe(15);
    for (const c of REASON_CODES) expect(REASON_LABELS[c]).toMatch(/[가-힣]/);
    expect(REASON_LABELS.file_missing).toBe("파일 없음");
    expect(REASON_LABELS.line_out_of_range).toBe("줄 범위 밖");
    expect(REASON_LABELS.edit_not_found).toBe("수정 기록에 없음");
  });
});

describe("R154: reason labels", () => {
  it("R154: the six reasons use the spec wording", () => {
    expect(REASON_LABELS.from_unconfirmed).toBe("앞 단계가 확인 안 됨");
    expect(REASON_LABELS.evidence_outside_from).toBe("근거 줄이 앞 단계의 코드 밖");
    expect(REASON_LABELS.symbol_missing).toBe("적힌 위치에 이름이 없음");
    expect(REASON_LABELS.locator_invalid).toBe("위치 표기 형식이 틀림");
    expect(REASON_LABELS.path_outside_copy).toBe("파일 경로가 레포 밖");
    expect(REASON_LABELS.link_kind_mismatch).toBe("연결 종류가 두 단계와 맞지 않음");
  });

  it("R154: no label says 노드 or 위치자", () => {
    for (const c of REASON_CODES) {
      expect(REASON_LABELS[c]).not.toContain("노드");
      expect(REASON_LABELS[c]).not.toContain("위치자");
    }
  });
});
