import { describe, it, expect } from "vitest";
import { describeError, CliError } from "../../../src/server/cli/errors";
import { StartLockIoError, StartLockTimeoutError } from "../../../src/server/lifecycle/startLock";

describe("describeError", () => {
  it("R41: a CliError reads as its own message", () => {
    expect(describeError(new CliError("옛 서버가 멈추지 않습니다."))).toBe("옛 서버가 멈추지 않습니다.");
  });

  it("R41: unmapped errors get the generic sentence", () => {
    expect(describeError(Object.assign(new Error("x"), { code: "ENOSPC" }))).toBe("예상하지 못한 오류가 났습니다(ENOSPC).");
    expect(describeError(new TypeError("boom"))).toBe("예상하지 못한 오류가 났습니다(TypeError).");
  });

  it("R41: start lock IO errors read as a data folder failure", () => {
    const cause = Object.assign(new Error("x"), { code: "EACCES" });
    expect(describeError(new StartLockIoError(cause))).toBe("데이터 폴더를 만들지 못했습니다(EACCES).");
  });

  it("2-1 R5: the lock timeout sentence", () => {
    expect(describeError(new StartLockTimeoutError())).toBe("다른 열기 명령이 서버를 띄우는 중입니다. 잠시 뒤 다시 실행하세요.");
  });
});
