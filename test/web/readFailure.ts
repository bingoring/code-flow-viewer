// R323: a read that failed, and what a screen says of when it was tried.
import { formatClockSeconds } from "../../src/web/format";

/** 16:05:12 in Asia/Seoul. */
export const FAILED_AT = Date.UTC(2026, 11, 17, 7, 5, 12);

/** The words after the sentence; without a zone, in the one of the machine (as the flow screen draws it). */
export const triedText = (timeZone?: string): string => `마지막 시도 ${formatClockSeconds(FAILED_AT, timeZone)}`;
export const triedHtml = (timeZone?: string): string => ` <span class="tried">${triedText(timeZone)}</span>`;
