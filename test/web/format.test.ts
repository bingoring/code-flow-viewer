import { it, expect } from "vitest";
import { describeProbe, probeRequestErrorText } from "../../src/web/format";

const base = { startedAt: "s", finishedAt: "f", claudePath: "/c", claudeVersion: "2.1.330", durationMs: 1, toolCalls: 2 };
it("describes probe results in the copy from the Build Spec", () => {
  expect(describeProbe({ ...base, outcome: "ok", detail: null })).toBe("성공: 분석기가 오너의 로그인으로 실행되었습니다.");
  expect(describeProbe({ ...base, outcome: "timeout", detail: "120초" })).toBe("실패(timeout): 120초");
  expect(probeRequestErrorText(409)).toBe("이미 분석기를 점검하는 중입니다.");
  expect(probeRequestErrorText(401)).toBeNull();
  expect(probeRequestErrorText(500)).toBe("분석기 점검을 요청하지 못했습니다. 잠시 뒤 다시 누르세요.");
  expect(probeRequestErrorText(null)).toBe("분석기 점검을 요청하지 못했습니다. 잠시 뒤 다시 누르세요.");
});
