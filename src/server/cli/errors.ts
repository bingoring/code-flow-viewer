import { StartLockIoError, StartLockTimeoutError } from "../lifecycle/startLock";

/** A failure whose message is already the Korean <설명> of `code-flow-viewer 오류: <설명>` (R38). */
export class CliError extends Error {
  constructor(description: string) {
    super(description);
    this.name = "CliError";
  }
}

/** The server gave no answer, or said that it stops (R397): it may be gone in a moment. */
export class NoAnswerError extends CliError {}

/** The code shown in parentheses: an errno-style code such as ENOENT, else the error's name. */
export function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[A-Z0-9_]+$/.test(code)) return code;
  const name = (err as { name?: unknown } | null)?.name;
  return typeof name === "string" && /^[A-Za-z0-9_]+$/.test(name) ? name : "unknown";
}

export const dataDirFailure = (err: unknown): CliError => new CliError(`데이터 폴더를 만들지 못했습니다(${errorCode(err)}).`);

/**
 * R38: the Korean description for any failure of a CLI command. Every expected failure is a CliError
 * from its throw site; the start lock reports its own file failures as StartLockIoError (R41).
 */
export function describeError(err: unknown): string {
  if (err instanceof CliError) return err.message;
  if (err instanceof StartLockTimeoutError) return "다른 열기 명령이 서버를 띄우는 중입니다. 잠시 뒤 다시 실행하세요.";
  if (err instanceof StartLockIoError) return dataDirFailure(err.cause).message;
  return `예상하지 못한 오류가 났습니다(${errorCode(err)}).`;
}
