# 세션 인수인계: 2-4 Verifier and Map 구현 (2026-12-16)

> 이 문서는 2-4 구현을 다른 세션에서 이어 가기 위한 인수인계다. 스테이지의 원본 기록은 작업 브랜치의 스테이지 문서와 Build Spec이고, 이 문서는 그 사이의 진행 상태와 다음 할 일을 정리한다.

## 1. 지금 상태

- **STATUS:** 2-4 `IN_PROGRESS`, 「구현: 작업 1~11 서브에이전트 방식」. 계획은 오너가 2026-12-16에 승인했다(「추천안대로 승인」, DECISIONS에 계획 승인과 이유 코드 5개 계약 확장 항목이 있다).
- **작업 위치:** 메인 체크아웃 옆 worktree `../code-flow-viewer-2-4`, 브랜치 `feature/2-4-verifier-and-map`, 초안 PR #20(본문 `Refs #13`), 스테이지 이슈 #13.
- **문서(작업 브랜치):**
  - 스테이지 문서 `docs/waypoint/02-construction/2-4-verifier-and-map.md`: 검토 요약, 「정해야 할 것」 1~8(승인됨), 계획 독립 리뷰 1차 23건·2차 17건 표, 계획 승인 결과, 진행 기록
  - Build Spec `docs/waypoint/02-construction/2-4-verifier-and-map/`: `index.md`, `domain-entities.md`, `business-rules.md`(R106~R128), `business-logic-model.md`, `plan.md`(작업 1~11). 상태는 모두 `READY`.

## 2. 구현 진행 (서브에이전트 방식)

| 작업 | 내용 | 상태 | 커밋 |
|---|---|---|---|
| 1 | 공유 타입(이유 코드 15개, 위치자 해석, 찾기, API 타입, `verifying`), 프롬프트 강화, `ANALYZER_VERSION` `2.4.0-v1` | 완료, 리뷰 통과(Minor 5) | `84a6628` |
| 2 | `computeStepVerdicts`(`src/shared/flowVerdicts.ts`) | 완료, 리뷰 통과(Minor 3) | `1131b1d` |
| 3 | 흐름 출력 검사 `sanitizeFlows`, `resolveInCopy`(`src/server/verify/sanitize.ts`) | 완료, 수정 1회 뒤 재리뷰 통과 | `0fe06e3`, `e8328fe` |
| 4 | 코드 읽기와 blob 해시(`src/server/verify/codeReader.ts`) | **구현 서브에이전트가 도는 중이었다(인수인계 시점)** | 확인 필요 |
| 5~11 | 노드 판정, 연결 판정, 진입·대응·원인, 마이그레이션 4와 저장소, 실행기 `verifying`, 흐름·코드 상태 API, 통합 테스트와 문서 확정 | 대기 | |

- `e8328fe`까지 push했다. 작업 4의 커밋이 생겼다면 아직 push하지 않은 상태다.
- `sh scripts/check`는 작업 3 기준 553 passed, 1 skipped다(plugin directory 경고 2건은 원래 있던 것).

## 3. 이어 가는 순서

1. worktree에서 `git log --oneline -5`와 `git status`로 작업 4 커밋이 있는지 본다.
   - 커밋이 있고 `.superpowers/sdd/plan/task-4-report.md`가 있으면, 그 보고를 읽고 작업 4 리뷰부터 이어 간다(`review-package`로 `e8328fe..HEAD` diff를 만들어 리뷰어에게 넘긴다).
   - 커밋이 없거나 작업 트리에 반쯤 고친 파일이 남아 있으면, 남은 변경을 확인한 뒤 버리고(`git stash` 또는 확인 후 되돌리기) 작업 4를 새 구현자에게 다시 맡긴다.
2. 원장 `.superpowers/sdd/plan/progress.md`(git이 무시한다, worktree 안에만 있다)를 읽는다. 사전 점검 표, 작업별 완료 기록, 판정(Ruling), 미룬 Minor 목록이 있다. compact나 세션 교체 뒤에는 기억보다 원장과 `git log`를 믿는다.
3. 작업마다 같은 고리를 돈다: `task-brief`로 브리프 추출 → 구현 서브에이전트(대개 sonnet) → `review-package` → 리뷰 서브에이전트 → Important 이상은 구현자에게 되돌려 고치고 재리뷰 → 원장에 완료 기록 → push.
   - 스크립트: superpowers 플러그인의 `skills/subagent-driven-development/scripts/`(`sdd-workspace`, `task-brief`, `review-package`). 경로 인자는 `plan.md`의 절대 경로다.
   - 구현자에게는 브리프와 `.superpowers/sdd/plan/common-context.md`(스펙 경로, 전역 제약, 스택)를 읽게 하고, 앞 작업이 만든 인터페이스와 판정을 덧붙인다.
4. 작업 11이 끝나면 전체 브랜치 최종 리뷰(가장 강한 모델) → 원장의 미룬 Minor 정리 → 결과 독립 리뷰(waypoint review-gate) → 스테이지 문서 「구현 중 판정」·「독립 리뷰」·검토 요약 갱신, Build Spec `IMPLEMENTED` → STATUS `AI_PROPOSED`(결과 검토), 이슈 #13 본문 갱신, `gh pr ready`.

## 4. 작업별로 넘겨줄 판정 (원장에도 있다)

- `AnalysisRunSummary.verified`는 작업 9에서 더한다(작업 1에서 더하면 기존 코드가 타입 오류로 검사를 깬다).
- `StepVerdicts`는 `src/shared/flowVerdicts.ts`에 있고 `api.ts`가 다시 내보낸다.
- 보내는 쪽 GET의 대체 경로 조각은 마지막 매개변수 바로 앞의 연속된 정적 조각이다(`/a/:x/b/:id` → `/b`). 송신 줄에 떨어진 조각을 이은 글자가 나오지 않기 때문이다.
- 작업 4 구현자에게 준 판정: 해시는 크기와 상관없이 파일 전체를 스트림으로 계산한다. 줄 내용은 8 MiB 이하이고 NUL이 없는 파일만 만든다(초과·이진은 `file_unreadable`이지만 파일 상태는 `ok`와 해시). 권한 오류는 `unreadable`(해시 없음), 없는 파일은 `missing`, 사본 밖은 파일 상태 없음. 결과는 (레포 키, 경로)마다 캐시한다.
- 작업 5는 `examples/shop`에 `reports.ts`, `reports/repo.ts`를 더하고 `app.ts`에 `/reports` 마운트를 더한다. 기존 §12 노드의 줄 번호를 바꾸지 않는다. `materializeShop`을 쓰는 다른 테스트가 깨지지 않는지 확인한다.
- 미룬 Minor(최종 리뷰에서 고칠지 정한다): 작업 3의 가리키는 대상이 없는 심볼릭 링크(2-2 `realPathWithMissingTail`이 사본 안으로 본다, 지금은 읽으면 ENOENT), 경로의 NUL 바이트 거부, 테스트 보강 몇 건.

## 5. 지켜야 할 규칙

- 공개 레포다. 문서, 예시, 테스트 데이터에 회사 내부 정보와 실제 레포 이름·경로를 쓰지 않는다. 실측 결과는 집계 수치만 적는다.
- 커밋 메시지에 공동작업 트레일러를 넣지 않는다. 체크포인트마다 커밋하고 바로 push한다. 테스트가 실패한 상태는 커밋하지 않는다.
- STATUS·DECISIONS·핸드오프는 메인 체크아웃에서 기본 브랜치로 커밋한다. 스테이지 문서와 Build Spec은 작업 브랜치에 커밋한다.
- PR 브랜치를 main에 맞출 때는 rebase만 한다.
- 작업 11의 실측(실제 세션 분석, `claude -p` 호출 2회)은 오너 승인 아래에서 한다. 작업 수가 큰 세션을 다시 돌리려면 오너가 새로 승인해야 한다.
