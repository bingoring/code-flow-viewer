import { describe, it, expect } from "vitest";
import { ACTIVITY_KIND_LABELS, GROUP_LABEL, LINK_KIND_LABELS, NODE_KIND_LABELS } from "../../src/shared/labels";
import { NODE_KINDS } from "../../src/shared/analyzerSchema";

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
});
