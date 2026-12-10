---
build-spec: 2-2-session-reader
stage: 02-construction/2-2-session-reader
status: DRAFT
depth: standard
updated: 2026-12-10
---

# Build Spec: 2-2 Session Reader

> 스테이지 문서: [../2-2-session-reader.md](../2-2-session-reader.md). 구현 계획: [plan.md](plan.md).
>
> 이 Build Spec은 architecture §3.1, §4.4, §5, §7과 domain-model §3, §7.1~7.4를 2-2의 범위에서 바로 구현할 수 있는 수준으로 구체화한다. 규칙 번호는 2-1의 R1~R40에 이어 R41부터 쓴다. 그래서 테스트 이름의 규칙 번호가 스테이지끼리 겹치지 않는다.

## §0. 개요와 범위

- **목표:** 작업 폴더를 등록하면 그 아래의 레포와 사본이 묶여 저장되고, 그 작업 폴더에서 일한 Claude Code 세션의 목록을 볼 수 있다. 세션 하나를 읽으면 사용자 지시, 작업(도구 호출), 파일 수정(수정 전·뒤 내용과 diff)이 나온다.
- **SoT:** architecture §3.1, §4.4(「세션의 마지막 수정 뒤 내용」), §5, §6, §7, §11, §12. prd §5, §11. domain-model §3, §7.1~7.4, §12, §13.
- **규모와 제약:** 오너 혼자 쓰는 macOS. 세션 기록 폴더는 수 GB이고 파일 하나가 수백 MB일 수 있다(architecture §5). 화면은 만들지 않는다. 세션 정보를 앱 저장소에 복사하는 일(domain-model §1의 4번)은 분석 실행이 생기는 2-3이 한다. 2-2는 읽기 결과를 돌려주는 모듈과 API까지 만든다.
- **깊이 티어:** `standard`. domain-entities, business-rules, business-logic-model을 쓴다. 화면이 없으므로 frontend-components는 만들지 않는다.

### 계획 중에 확인한 것 (실험, 2026-12-10, Claude Code 2.1.334)

1~7은 로컬 세션 12개(체크포인트 백업이 있는 세션 7개)로 확인했고, 8은 계획 리뷰를 반영한 R70·R71로 로컬 세션 148개(백업이 있는 세션 91개)에서 다시 쟀다. 숫자는 방향만 보여 준다. 실제 기록의 내용, 경로, 세션 id는 레포에 남기지 않는다.

1. **서브에이전트의 수정은 체크포인트에 남지 않는다.** 수정 도구로 고친 파일 625개 가운데 432개는 서브에이전트만 고쳤고, 서브에이전트가 고친 파일 435개 가운데 체크포인트가 추적한 것은 3개다. 서브에이전트 기록 파일에는 `file-history` 레코드도, 도구 결과의 `toolUseResult`도 없다.
2. **체크포인트 백업은 사용자 지시 경계의 스냅숏이다.** v1은 첫 수정 직전의 상태이고(`file-history-delta` 레코드에 나온다), v2부터는 다음 지시 때의 상태다. 그래서 마지막 지시에서 한 수정에는 수정 뒤 백업이 없고, 백업에는 셸 명령이나 git이 바꾼 내용도 섞인다. 파일이 없던 시점의 백업은 `backupFileName: null`이다(worktree를 지운 뒤의 백업도 그렇다).
3. **수정 도구의 입력을 백업 위에 재생하면 다음 백업과 맞는다.** 백업 사이 구간 186개 가운데, 그 구간에 파일 이름이 든 Bash 명령이 없는 113개에서 107개가 맞았다. 맞지 않은 79개 가운데 73개는 그 구간에 그 파일 이름이 든 Bash 명령이 있었다.
4. **제안한 방식으로 수정 뒤 내용을 알 수 있는 파일:** 625개 가운데 582개다. 모르는 43개 가운데 42개는 서브에이전트가 기준 내용 없이 `Edit`한 파일이다. 마지막 수정 뒤 백업(v2 이상)이 있는 파일 171개 가운데 93개가 재생 결과와 같았고, 다른 77개 가운데 69개는 그 사이에 그 파일 이름이 든 Bash 명령이 있었다.
5. **사용자 지시는 두 곳에 남는다.** 작업 중에 입력한 지시(대기열에 넣은 것) 1511개 가운데 879개는 `user` 레코드로, 518개는 `attachment` 레코드(`type: queued_command`)로 남았고, 114개는 둘 다 아니다(취소했거나 다른 모양으로 전달된 것으로 본다).
6. **모르는 레코드 종류가 실제로 생긴다.** 한 세션에서 본 종류 밖에 `relocated`, `isolation-latch`, `denial-counts`, `session-owner`가 다른 세션에서 나왔다. `session-owner`에는 계정·조직 id가 있다.
7. **수정 결과의 `originalFile`은 일부에만 있다.** 본 세션의 `Edit` 결과 53건 가운데 15건에만 수정 전 전체 내용이 있다. 실패한 수정 호출은 `tool_result.is_error: true`로 남는다(18건).

8. **표본을 넓혀 리뷰 뒤의 규칙으로 다시 쟀다(세션 148개).**
   - 수정 도구로 고친 파일 2902개 가운데 838개는 서브에이전트만 고쳤다.
   - 백업 사이 구간 가운데 그 파일 이름이 든 Bash 명령이 없는 329개에서 267개가 재생 결과와 맞았다. 맞지 않은 62개 가운데 16개는 같은 구간에 다른 세션이 같은 파일을 고쳤고, 38개는 그 구간에 파일 이름이 없는 셸 명령(git, 포매터 같은 것)이 있었다. 나머지 8개는 설명하지 못했다.
   - 수정 뒤 내용을 아는 파일은 2902개 가운데 2797개다. 모르는 105개는 기준 내용 없음 95개, `old_string`을 찾지 못함 10개다. 마지막 수정 뒤 백업(v2 이상)이 있는 1246개 가운데 657개가 재생 결과와 같았고, 다른 589개 가운데 549개는 그 사이에 그 파일 이름이 든 Bash 명령이 있었다. 같은 표본에서 리뷰 전 규칙은 2792개를 알았고 1241개 가운데 653개가 같았다.
   - v1 백업은 본 세션의 첫 수정 1847건 가운데 1838건에서 그 작업의 호출 시각과 결과 시각 사이에 찍혔고, 9건은 결과 시각 뒤였다. v1보다 먼저 끝난 수정이 있어 v1을 수정 전 내용으로 쓰지 않은 파일은 31개다. 결과가 `missing`인 수정은 없었다.
   - 세션 파일이 놓인 폴더의 이름은 148개 가운데 144개에서 첫 `cwd`를 바꾼 이름과 같았다. 다른 4개 가운데 3개는 뒤의 `cwd`와 같았다. 세션이 worktree로 들어가면 Claude Code가 파일을 그 worktree의 프로젝트 폴더로 옮기고 `relocated` 레코드(`relocatedCwd`)를 남긴다. `relocatedCwd` 3944개 가운데 3727개가 파일이 놓인 폴더와 맞았다. 첫 `cwd`가 실제 경로와 다른 세션도 2개 있었다(Claude Code가 경로를 실제 경로로 바꾸지 않고 기록한 경우).

이 결과로 architecture §4.4의 질문에 답한다(business-rules R70~R73). 「세션의 마지막 수정 뒤 내용」은 체크포인트 백업만으로는 얻을 수 없다. 수정 도구의 입력을 가장 가까운 전체 내용 기준점(백업, `Write`의 내용, `originalFile`) 위에 재생해서 얻고, 재생할 수 없으면 「모름」으로 둔다.

### 2-2가 다루는 architecture 조항과 넘기는 조항

| 조항 | 2-2 | 넘김 |
|---|---|---|
| §3.1 `workspaces` 파일(서버가 쓰고 훅이 읽는다) | 작업 폴더 등록과 파일 쓰기 | |
| §4.4 1번(사본 정하기)에 필요한 레포·사본 정보 | 레포 식별, 사본 묶기, 기본 사본 | 사본을 실제로 고르는 일은 2-3 |
| §4.4 2번의 「세션의 마지막 수정 뒤 내용」을 어디서 얻는지 | 답과 그 내용을 만드는 함수(R70~R73) | 사본과 비교하는 일과 3~6번은 2-3 |
| §5 세션 읽기(흘려 읽기, 모르는 레코드 세기, 버전 기록) | 전부 | 읽기 결과를 저장하는 일은 2-3 |
| §5 SDK 대조 검사 스크립트 | 전부 | |
| §6 저장소 | 작업 폴더, 레포, 사본, 세션 색인 표(마이그레이션 2) | 세션 정보를 복사하는 표는 2-3 |
| §7 git 호출 규칙 | 읽기 호출(인자 배열, `--no-optional-locks`) | worktree 만들기와 지우기는 2-3 |
| §11 `examples/shop/` | 예제 레포 세 개 | |
| §12 세션 읽기 테스트, 예제 레포 테스트 | 직접 만든 세션 기록과 임시 git 레포로 시험 | |

### 2-1에서 2-2 전으로 미룬 항목

2-1 스테이지 문서의 「기한이 있는 미룬 항목」 가운데 「2-2 전」 다섯 개를 작업 1에서 먼저 한다. `workspaces` 내용 보존 테스트는 이 스테이지가 그 파일에 쓰기 전에 있어야 하므로 작업 1에 둔다.

| 2-1 리뷰 행 | 항목 | 2-2의 규칙 |
|---|---|---|
| 19 | 짝이 없는 오류도 「데이터 폴더를 만들지 못했습니다」로 나온다 | R41 |
| 20 | 읽지 못하는 inbox 파일 하나가 5초마다 로그를 남긴다 | R42 |
| 16 | `startServer`가 `process.env`를 직접 읽는다 | R43 |
| 18 | 미시험 분기: `db.close()`, R10 SIGTERM, R7·W3의 10초 시간 초과, R5 시간 초과 문구 | 작업 1의 테스트 |
| (최종 리뷰 메모) | `dataDir` 테스트가 `workspaces` 내용 보존을 확인하지 않는다 | 작업 1의 테스트 |

### 의존성 (2026-12-10 npm 조회, architecture §10)

| 패키지 | 지금 메이저의 첫 배포 | 쓸 버전 | 라이선스 | 비고 |
|---|---|---|---|---|
| diff | 9.0.0, 2026-04-13 | 9.0.0 | BSD-3-Clause | 런타임 의존성(서버 묶음에 들어간다). 자체 타입(`libcjs/index.d.ts`). 파일 수정의 diff(R74) |
| @anthropic-ai/claude-agent-sdk | 0.3 계열 첫 배포(0.3.142) 2026-05-14 | 0.3.337 | `SEE LICENSE IN README.md` | 개발 의존성. 대조 검사 스크립트만 쓴다(architecture §5). 플랫폼별 CLI 바이너리가 선택 의존성으로 함께 깔린다 |

- 줄 단위 diff를 직접 짜지 않고 `diff`를 쓴다. 시간 제한(`timeout`)을 지원하고, 줄 번호가 붙은 hunk(`structuredPatch`)를 바로 낸다.

## §1. 분해 (Decomposition)

| 단위 | 파일 | 책임 | 의존 |
|---|---|---|---|
| 2-1 미룬 항목 | `src/server/cli/errors.ts`, `src/server/inbox.ts`, `src/server/serve.ts`, `src/server/cli/main.ts` | 일반 오류 문구, inbox 로그 한 번, 환경 변수를 옵션으로 | |
| 경로 | `src/server/paths.ts` | 경로 정규화, 안에 있는지 판단 | |
| git 호출 | `src/server/git/git.ts` | 읽기 전용 git 호출(R49) | 환경 변수 |
| 레포 키 | `src/server/repos/repoKey.ts` | 원격 주소 정규화, 루트 커밋 키 | |
| 레포 찾기 | `src/server/repos/scan.ts` | 작업 폴더 걷기, 레포 확인, worktree 더하기, 사본 묶기, 기본 사본 | git 호출, 레포 키, 경로 |
| 작업 폴더·레포 저장 | `src/server/store/migrations.ts`(마이그레이션 2), `src/server/store/workspaceStore.ts` | 작업 폴더, 레포, 사본 표 | 저장소 |
| 작업 폴더 등록 | `src/server/workspaces/registry.ts` | 등록 검사, `workspaces` 파일 쓰기, 검색 묶기 | 저장 모듈, 레포 찾기 |
| 줄 읽기 | `src/server/sessions/lineReader.ts` | 바이트 위치에서 줄 단위로 읽기(R58) | |
| 레코드 분류 | `src/server/sessions/records.ts` | 레코드 종류 분류, 사용자 지시 판정, 필요한 칸만 꺼내기 | |
| 세션 요약 | `src/server/sessions/summary.ts` | 이어 읽을 수 있는 요약 상태(R61) | 줄 읽기, 레코드 분류 |
| 세션 파일 찾기와 목록 | `src/server/sessions/projects.ts`, `src/server/sessions/sessionIndex.ts`, `src/server/sessions/listSessions.ts` | 후보 폴더, 색인 캐시, 작업 폴더별 목록 | 세션 요약, 저장소 |
| 세션 읽기 | `src/server/sessions/readSession.ts`, `src/server/sessions/activities.ts` | 사용자 지시, 작업, 서브에이전트 | 줄 읽기, 레코드 분류 |
| 파일 수정 | `src/server/sessions/fileEdits.ts`, `src/server/sessions/diff.ts` | 백업, 재생, 수정 전·뒤 내용, diff, 수정 뒤 줄 범위 | `diff` |
| API | `src/server/http/workspaceRoutes.ts`, `src/server/http/app.ts`, `src/shared/api.ts` | 작업 폴더, 레포, 세션 목록 경로 | 등록, 목록 |
| 서버 조립 | `src/server/serve.ts` | 새 모듈 연결, 시작할 때 `workspaces` 파일 다시 쓰기 | |
| 예제 레포 | `examples/shop/example-web/`, `example-api/`, `example-worker/` | domain-model §12의 예제 코드 | |
| 테스트 도구 | `test/helpers/exampleRepos.ts`, `test/helpers/sessionBuilder.ts` | 예제 레포를 임시 git 레포로 만들기, 세션 기록 만들기 | |
| 대조 검사 | `scripts/crosscheck.mjs`, `scripts/crosscheck/main.ts` | SDK 결과와 읽기 결과 대조, 실제 세션 요약 보고 | SDK(개발 의존성) |

`examples/`는 타입 검사와 테스트 대상이 아니다. 예제 레포는 실행하지 않고 읽기만 하는 코드이므로 의존성을 설치하지 않는다.

## §2. 아티팩트 인덱스 (Manifest)

| 아티팩트 | 상태 | 링크 / N/A 사유 |
|---|---|---|
| domain-entities | ✅ | [domain-entities.md](domain-entities.md) |
| business-rules | ✅ | [business-rules.md](business-rules.md) |
| business-logic-model | ✅ | [business-logic-model.md](business-logic-model.md) |
| frontend-components | N/A | 화면이 없다. 세션 목록 화면과 설정 화면은 2-6에서 쓴다 |

## §3. 미해결 질문 (Open Questions)

없다. 오너 확인이 필요한 판단은 스테이지 문서의 「정해야 할 것」에 모았고, 계획 승인과 함께 답을 받는다.

## §4. 구현 체크리스트

구현 단위는 [plan.md](plan.md)의 작업 1~10이다. 작업을 마칠 때마다 여기에 표시한다.

- [ ] 작업 1: 2-1에서 미룬 항목
- [ ] 작업 2: 경로, git 호출, 레포 키
- [ ] 작업 3: 예제 레포와 레포 찾기
- [ ] 작업 4: 작업 폴더 저장과 등록, `workspaces` 파일, API
- [ ] 작업 5: 줄 읽기, 레코드 분류, 세션 요약
- [ ] 작업 6: 세션 색인과 세션 목록 API
- [ ] 작업 7: 세션 읽기(사용자 지시, 작업, 서브에이전트)
- [ ] 작업 8: 파일 수정(수정 전·뒤 내용, diff)
- [ ] 작업 9: SDK 대조 검사 스크립트
- [ ] 작업 10: 전체 검사와 문서 정리

## §5. 검증 계획

- [ ] `scripts/check`가 통과한다(타입 검사, `vitest run`, 빌드, `claude plugin validate`).
- [ ] PR 브랜치에 base merge 커밋이 없다: `git log --merges origin/main..HEAD`가 비어 있다.
- [ ] 단위·통합 테스트: business-rules의 규칙마다 plan.md의 테스트가 있다. 세션 읽기 테스트는 테스트 HOME 안에 직접 만든 세션 기록만 쓰고, 진짜 `~/.claude`를 읽지 않는다(R80).
- [ ] 오너 단계(결과 검토 때, 실제 HOME에서):
  1. 레포에서 `pnpm install`을 실행한다(SDK 개발 의존성이 깔린다).
  2. `pnpm crosscheck --workspace <작업 폴더로 쓸 상위 폴더>`를 실행한다. 통과 기준: 세션 수, 사용자 지시·작업·파일 수정 수, 모르는 레코드 종류가 출력되고, SDK와 다른 점이 있으면 종류별 개수로 나온다. 결과는 채팅으로만 알려 주고 레포에 남기지 않는다.

## §6. NFR · 성능

- 세션 목록은 바뀌지 않은 세션 파일을 다시 읽지 않는다(크기와 수정 시각만 본다). 커진 파일은 앞부분이 같으면 늘어난 부분만 읽는다(R62).
- 세션 파일은 줄 단위로 흘려 읽고, 파일 전체를 메모리에 올리지 않는다. 줄 하나가 64MiB를 넘으면 건너뛴다(R58).
- 레포 찾기는 깊이 4, 폴더 2만 개까지만 걷고, 폴더 목록은 비동기로 읽는다(R52).
- diff 계산은 파일마다 2초, 세션 하나에 합쳐 5초를 넘기지 않고, 파일 사이에서 이벤트 루프에 양보한다(R74). diff는 동기 계산이라 서버의 다른 요청(`/cli/health` 포함)을 오래 막지 않게 한다.
- 세션 하나를 읽을 때 남기는 `originalFile`은 합쳐 64MiB까지다(R68).
- 세션 목록의 새로 고침은 한 번에 하나만 돌고, 색인 행은 파일 100개마다 트랜잭션 한 번으로 쓴다(R62).

## §7. 편차 로그 (Deviations)

계획 단계에서 정한 편차다. 승인되면 DECISIONS에 「2-2 계약 확장」으로 적고, domain-model과 architecture의 해당 절에 한 줄 링크를 단다.

| SoT | 실제 구현 | 사유 |
|---|---|---|
| domain-model §7.4 「diff: 수정 전 줄 번호와 수정 뒤 줄 번호를 함께 담는다」 | 수정 전 내용을 모르는 파일은 diff 없이 수정 뒤 줄 범위만 담는다(R73, R75) | 서브에이전트의 수정은 체크포인트에 남지 않아, 기준 내용 없이 `Edit`한 파일은 수정 전 내용을 알 수 없다(계획 중 실험 1) |
| domain-model §13 「체크포인트는 Claude의 파일 수정 도구가 만든 변경만 추적한다」 | 본 세션의 수정 도구만 추적하고 서브에이전트의 수정은 추적하지 않는다는 관찰을 더한다 | 계획 중 실험 1(직접 확인, 표본이 작다) |
| architecture §4.4 「체크포인트 백업과 수정 도구의 입력 가운데 어디서 얻는지는 첫 구현 스테이지에서 확인한다」 | 수정 도구의 입력을 기준점 위에 재생한다(R70~R72) | 계획 중 실험 2~4 |
| domain-model §6.1, §9의 「사용자 지시의 순번」 | 사용자 지시에 대기열 지시(`queued_command`)를 넣는다(R65) | 계획 중 실험 5. 빼면 작업 중에 입력한 지시의 3분의 1이 빠진다 |
| domain-model §7.4의 출처 「파일 수정 이력(체크포인트 백업)」 | `source: checkpoint`는 수정 전 내용을 백업에서 얻었다는 뜻이고, 수정 뒤 내용은 수정 도구의 입력을 재생해 얻는다(R73) | 마지막 지시에서 한 수정에는 수정 뒤 백업이 없다(계획 중 실험 2) |
| domain-model §7.1의 세션 「작업 폴더 id: 세션의 작업 폴더가 들어 있는 등록 작업 폴더」, prd §5 「작업 폴더 안의 같은 레포 사본」 | 작업 폴더 밖에 있는 worktree도 그 레포의 사본으로 넣고, 그 사본에서 시작한 세션도 그 작업 폴더의 세션으로 본다(R53, R57, R63) | Claude Code와 waypoint가 만드는 세션용 worktree는 작업 폴더 밖에 있을 수 있다. 빼면 그 세션들이 어느 작업 폴더에도 나오지 않는다 |
