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
