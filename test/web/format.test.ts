import { describe, it, expect } from "vitest";
import { describeProbe, ELAPSED_TICK_MS, formatClock, formatDateTime, formatDuration, formatElapsed, probeRequestErrorText } from "../../src/web/format";

it("R230: the time gone by is computed again every 30 seconds", () => {
  expect(ELAPSED_TICK_MS).toBe(30_000);
});

describe("R177: how times and durations are written", () => {
  // 2026-12-17 16:05:09 in Seoul; the zone is given so the test does not depend on the machine.
  const AT = "2026-12-17T07:05:09.000Z";

  it("R177: a time is the month, the day and the 24-hour clock", () => {
    expect(formatDateTime(AT, "Asia/Seoul")).toBe("12월 17일 16:05");
    expect(formatDateTime("2026-03-04T00:05:00.000Z", "UTC")).toBe("3월 4일 00:05");
    expect(formatDateTime("2026-12-17T15:00:00.000Z", "Asia/Seoul")).toBe("12월 18일 00:00");
  });

  it("R177: the clock alone is the hour and minute with two digits each", () => {
    expect(formatClock(AT, "Asia/Seoul")).toBe("16:05");
    expect(formatClock("2026-12-17T00:05:00.000Z", "UTC")).toBe("00:05");
    expect(formatClock("2026-12-17T15:00:00.000Z", "Asia/Seoul")).toBe("00:00");
  });

  it("R177: without a zone the browser's own is used, and a value that is no time is shown as it came", () => {
    expect(formatDateTime(AT)).toBe(formatDateTime(AT, Intl.DateTimeFormat().resolvedOptions().timeZone));
    expect(formatClock(AT)).toBe(formatClock(AT, Intl.DateTimeFormat().resolvedOptions().timeZone));
    expect(formatDateTime("not a time")).toBe("not a time");
    expect(formatClock("not a time")).toBe("not a time");
  });

  it("R177: a duration is minutes and seconds, and seconds alone under a minute", () => {
    const table: [number, string][] = [[0, "0초"], [999, "0초"], [12_000, "12초"], [59_999, "59초"], [60_000, "1분 0초"], [72_400, "1분 12초"], [400_000, "6분 40초"], [5_430_000, "90분 30초"], [-5, "0초"]];
    for (const [ms, text] of table) expect([ms, formatDuration(ms)]).toEqual([ms, text]);
  });

  it("R177: the time gone by is whole minutes, and 「1분 안」 under a minute", () => {
    const table: [number, string][] = [[0, "1분 안"], [59_999, "1분 안"], [60_000, "1분째"], [270_000, "4분째"], [3_600_000, "60분째"], [-1, "1분 안"]];
    for (const [ms, text] of table) expect([ms, formatElapsed(ms)]).toEqual([ms, text]);
  });
});

const base = { startedAt: "s", finishedAt: "f", claudePath: "/c", claudeVersion: "2.1.330", durationMs: 1, toolCalls: 2 };
it("describes probe results in the copy from the Build Spec", () => {
  expect(describeProbe({ ...base, outcome: "ok", detail: null })).toBe("성공: 분석기가 오너의 로그인으로 실행되었습니다.");
  expect(describeProbe({ ...base, outcome: "timeout", detail: "120초" })).toBe("실패(timeout): 120초");
  expect(probeRequestErrorText(409)).toBe("이미 분석기를 점검하는 중입니다.");
  expect(probeRequestErrorText(401)).toBeNull();
  expect(probeRequestErrorText(500)).toBe("분석기 점검을 요청하지 못했습니다. 잠시 뒤 다시 누르세요.");
  expect(probeRequestErrorText(null)).toBe("분석기 점검을 요청하지 못했습니다. 잠시 뒤 다시 누르세요.");
});
