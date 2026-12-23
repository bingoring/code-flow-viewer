import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { JsonOutcome } from "../../src/web/api";
import { failedAtOf, triedAt } from "../../src/web/api";
import { formatClockSeconds } from "../../src/web/format";
import { ReadFailed } from "../../src/web/ReadFailed";
import { FAILED_AT } from "./readFailure";

describe("R323: a read that failed", () => {
  const draw = (at: number | null) => renderToStaticMarkup(<ReadFailed text="세션을 불러오지 못했습니다." at={at} timeZone="Asia/Seoul" />);

  it("R323: says when it was tried, to the second; a second failure of the same read is another text", () => {
    expect(draw(FAILED_AT)).toBe('세션을 불러오지 못했습니다. <span class="tried">마지막 시도 16:05:12</span>');
    expect(draw(FAILED_AT + 1_000)).toBe('세션을 불러오지 못했습니다. <span class="tried">마지막 시도 16:05:13</span>');
    // Midnight is 00, not 24.
    expect(formatClockSeconds(Date.UTC(2026, 11, 16, 15, 0, 5), "Asia/Seoul")).toBe("00:00:05");
  });

  it("R323: without a failure to time it is the sentence alone", () => {
    expect(draw(null)).toBe("세션을 불러오지 못했습니다.");
  });

  it("R323: the time is that of the first read that failed; now for reads that brought nothing for another reason", () => {
    const failed = (at: number): JsonOutcome<never> => ({ kind: "error", at });
    const gone: JsonOutcome<never> = { kind: "not_found" };
    expect([failedAtOf(failed(5)), failedAtOf(gone), failedAtOf(null)]).toEqual([5, null, null]);
    vi.useFakeTimers({ now: 9_000 });
    expect([triedAt(gone, failed(5), failed(7)), triedAt(gone)]).toEqual([5, 9_000]);
    vi.useRealTimers();
  });
});
