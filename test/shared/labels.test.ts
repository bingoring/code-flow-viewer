import { readdirSync, readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import * as labels from "../../src/shared/labels";
import { FailureCodeSchema } from "../../src/shared/api";
import { FAILURE_TEXT, MODEL_PATTERN, MODEL_PRESETS, PROBE_LINK_CODES, PROBE_NEXT_TEXT, RESUME_NEXT_TEXT, SKIP_REASON_TEXT, ACTIVITY_KIND_LABELS, GROUP_LABEL, LINK_KIND_LABELS, NODE_KIND_LABELS, STALE_LABELS } from "../../src/shared/labels";
import { NODE_KINDS } from "../../src/shared/analyzerSchema";
import { REASON_LABELS } from "../../src/shared/verdicts";

describe("R154: labels", () => {
  it("R154: the label tables cover every kind with the spec wording", () => {
    expect(Object.keys(NODE_KIND_LABELS).sort()).toEqual([...NODE_KINDS].sort());
    expect(NODE_KIND_LABELS).toEqual({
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
    });
    expect(LINK_KIND_LABELS).toEqual({ call: "호출", register: "등록", contain: "포함", boundary: "서비스 경계" });
    expect(ACTIVITY_KIND_LABELS).toEqual({ read: "읽기", search: "검색", run: "실행", edit: "수정", external: "외부 조회" });
    expect(GROUP_LABEL).toBe("묶음");
  });

  it("R154: no label and no other text of the screen says 노드 or 위치자", () => {
    const tables = JSON.stringify({ ...labels, REASON_LABELS });
    expect(tables).toContain(REASON_LABELS.file_missing);
    expect(tables).not.toMatch(/노드|위치자/);
    // The screen's own tables and texts are not exported; the comments in these files are in English.
    const web = new URL("../../src/web/", import.meta.url);
    const files = readdirSync(web, { recursive: true, encoding: "utf8" }).filter((f) => /\.(tsx?|html)$/.test(f));
    expect(files.length).toBeGreaterThan(30);
    expect(files.filter((f) => /노드|위치자/.test(readFileSync(new URL(f, web), "utf8")))).toEqual([]);
  });
});

describe("R151: stale labels", () => {
  it("R151: the three file states that mark a card have the spec wording, distinct from the reason of a file missing at analysis time", () => {
    expect(STALE_LABELS).toEqual({ changed: "코드 바뀜", missing: "지금 파일 없음", repo_missing: "지금 레포 없음" });
    expect(STALE_LABELS.missing).not.toBe(REASON_LABELS.file_missing);
  });
});

describe("R204: failure text", () => {
  it("R204: FAILURE_TEXT covers every failure code with the spec wording and a next step except cancelled", () => {
    expect(Object.keys(FAILURE_TEXT).sort()).toEqual([...FailureCodeSchema.options].sort());
    for (const [code, t] of Object.entries(FAILURE_TEXT)) {
      expect(t.short.length).toBeGreaterThan(0);
      expect(code === "cancelled" ? t.next === null : typeof t.next === "string" && t.next.length > 0).toBe(true);
    }
    expect(FAILURE_TEXT.auth_failed).toEqual({ short: "Claude Code에 로그인되어 있지 않습니다.", next: "터미널에서 claude를 실행해 로그인한 뒤 다시 분석하세요." });
    expect(FAILURE_TEXT.usage_limit).toEqual({ short: "사용량 한도에 걸려 분석을 멈췄습니다.", next: "한도가 풀린 뒤 다시 분석하세요." });
    expect(FAILURE_TEXT.timeout).toEqual({ short: "분석이 시간 제한을 넘었습니다.", next: "다시 분석하세요." });
    expect(FAILURE_TEXT.schema_mismatch).toEqual({ short: "분석기의 답이 정해진 형식에 맞지 않았습니다.", next: "다시 분석하세요. 되풀이되면 분석기 점검을 실행하세요." });
    expect(FAILURE_TEXT.incomplete_output).toEqual({ short: "분석기의 답이 중간에 끊겼습니다.", next: "다시 분석하세요." });
    expect(FAILURE_TEXT.process_exit).toEqual({ short: "분석기가 도중에 끝났습니다.", next: "다시 분석하세요. 되풀이되면 분석기 점검을 실행하세요." });
    expect(FAILURE_TEXT.start_check_failed).toEqual({ short: "분석기를 시작하지 못했습니다.", next: "설정에서 분석기 점검을 실행해 원인을 확인하세요." });
    expect(FAILURE_TEXT.cancelled).toEqual({ short: "분석을 취소했습니다.", next: null });
    expect(FAILURE_TEXT.server_restart).toEqual({ short: "서버가 다시 시작되어 분석이 멈췄습니다.", next: "다시 분석하세요." });
    // Said of a run that kept nothing (any more), so it does not point at 「이어서 분석」 (R317: RESUME_NEXT_TEXT does).
    expect(FAILURE_TEXT.code_changed).toEqual({ short: "이어서 분석하기 전에 코드가 더 바뀌었습니다.", next: "다시 분석하세요." });
    for (const { next } of Object.values(FAILURE_TEXT)) expect(next ?? "").not.toContain("이어서 분석");
    expect([...PROBE_LINK_CODES].sort()).toEqual(["auth_failed", "process_exit", "schema_mismatch", "start_check_failed"]);
  });

  it("R204: SKIP_REASON_TEXT names the skip reasons", () => {
    expect(SKIP_REASON_TEXT).toEqual({ no_commits: "커밋이 없음", not_toplevel: "레포의 맨 위 폴더가 아님", git_failed: "git이 읽지 못함", unreadable: "폴더를 읽지 못함" });
  });
});

describe("R220: what to do after a probe that failed", () => {
  it("R220: every failure code has the probe's own next step, R204's with 분석 as 점검; none points at the probe or at an analysis", () => {
    expect(Object.keys(PROBE_NEXT_TEXT).sort()).toEqual([...FailureCodeSchema.options].sort());
    expect(PROBE_NEXT_TEXT).toEqual({
      auth_failed: "터미널에서 claude를 실행해 로그인한 뒤 다시 점검하세요.",
      usage_limit: "한도가 풀린 뒤 다시 점검하세요.",
      timeout: "다시 점검하세요.",
      schema_mismatch: "다시 점검하세요.",
      incomplete_output: "다시 점검하세요.",
      process_exit: "다시 점검하세요.",
      start_check_failed: null,
      cancelled: null,
      server_restart: "다시 점검하세요.",
      code_changed: null, // only a resume ends with it
    });
    for (const next of Object.values(PROBE_NEXT_TEXT)) expect([next, /분석기 점검|다시 분석/.test(next ?? "")]).toEqual([next, false]);
  });
});

describe("R317: what to do after a run that failed and can be resumed", () => {
  it("R312, R317: a run stopped by changed code is resumed again, which shows the files", () => {
    expect(RESUME_NEXT_TEXT.code_changed).toBe("「이어서 분석」을 다시 눌러 바뀐 파일을 확인하세요.");
  });

  it("R317: every failure code has a next step or none, and it never says to analyze again from the start", () => {
    expect(Object.keys(RESUME_NEXT_TEXT).sort()).toEqual([...FailureCodeSchema.options].sort());
    for (const [code, next] of Object.entries(RESUME_NEXT_TEXT)) {
      // The analyzer that did not start is looked at first (the probe), and a cancelled run needs nothing.
      if (code === "start_check_failed" || code === "cancelled") expect([code, next]).toEqual([code, FAILURE_TEXT[code].next]);
      else expect([code, next?.includes("「이어서 분석」"), /다시 분석/.test(next ?? "")]).toEqual([code, true, false]);
    }
  });
});

describe("R219: model names", () => {
  it("R219: the screen checks a model name with the pattern the server takes (R104, R213): every preset, nothing that could pass as a flag", () => {
    for (const name of [...MODEL_PRESETS, "claude-opus-4-1", "us.anthropic.x:1/v2", "a"]) expect([name, MODEL_PATTERN.test(name)]).toEqual([name, true]);
    for (const name of ["", "-x", "--model", "opus[1m]", "a b", "모델", "x".repeat(129)]) expect([name, MODEL_PATTERN.test(name)]).toEqual([name, false]);
  });
});
