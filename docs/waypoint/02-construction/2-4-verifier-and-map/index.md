---
build-spec: 2-4-verifier-and-map
stage: 02-construction/2-4-verifier-and-map
status: READY
depth: comprehensive
updated: 2026-12-16
---

# Build Spec: 2-4 Verifier and Map

> 스테이지 문서: [../2-4-verifier-and-map.md](../2-4-verifier-and-map.md). 규칙 번호는 2-3의 R82~R105에 이어 R106부터 쓴다.

## §0. 개요와 범위

- **무엇을:** 2-3이 만든 분석기 출력(주장)을 검증기가 실행의 코드 상태(사본 또는 임시 worktree)에 대어 판정한다. 판정한 흐름을 작업 폴더의 서비스 지도에 합치고, 판정에 쓴 파일의 내용 해시를 남긴다. 화면이 쓸 흐름 읽기 API와 「코드 바뀜」 비교 API를 연다.
- **왜:** prd §3.2의 확인 비율과 §6.3의 「확인됨 / 확인 안 됨」 표시는 검증기 판정에서 나온다. 2-3까지는 주장만 저장했다.
- **규모와 제약:** 흐름 하나는 단계 100개 수준이다(architecture §6). 검증은 분석기를 부르지 않는 서버 안의 텍스트 확인이라 사용량이 들지 않는다. 한 실행이 읽는 파일은 판정에 쓴 파일뿐이다.

### 2-4가 다루는 domain-model 조항과 넘기는 조항

| 조항 | 2-4 | 넘김 |
|---|---|---|
| §4 코드 상태(파일 상태, 내용 해시, 「코드 바뀜」 계산, 비교할 사본) | 전부(R111~R113, R126) | 「코드 바뀜」 표시는 2-5 |
| §5.1~§5.4 지도 노드·연결·관찰·연결 고리 | 전부(R107, R122, R123) | |
| §5.3·§5.5 근거 줄 자리 규칙과 찾을 문자열 | 확정(R114~R118, R128) | |
| §5.6 이유 코드 | 5개 추가(R107, R108, R111, R118, R121, 계약 확장) | 문구 표시는 2-5 |
| §6.1~§6.2 흐름, 묶음, 진입 경로, 근거 판정, 주 경로 | 전부(R119, R123) | |
| §6.3·§6.4 세션이 본 단계, 단계 판정, 확인 비율 | 계산 함수(R127) | 실선·점선 그리기는 2-5 |
| §7.2·§7.3 작업 대상 확인, 작업 대응 판정 | 전부(R120) | |
| §7.5 디버깅 경로, 원인 줄 판정 | 전부(R121) | |
| §8 분석 실행의 `검증 중` 상태, 다시 분석, 지도에 합치기 | 전부(R122~R124) | |
| §11 불변 조건 1~8 | 테스트 기준(R128) | |

### 2-3에서 넘긴 항목의 배정

| 출처 | 항목 | 2-4 처리 |
|---|---|---|
| 2-3 「정해야 할 것」 6 | `analyzing → verifying → completed` 전이 | R124 |
| 2-3 독립 리뷰 결과 1차 5번 | 흐름 출력의 모든 경로(절대 경로, `..`, 심볼릭 링크 탈출)와 순번 존재 검사 | R108, R109 |
| 2-1 「기한이 있는 미룬 항목」 | 근거 줄 자리 규칙과 찾을 문자열 확정 | R114~R118, R128, domain-model 반영 |

### 의존성

새 npm 의존성은 없다. 내용 해시는 `node:crypto`의 SHA-1을 쓴다.

## §1. 분해 (Decomposition)

| 모듈 | 파일 | 책임 |
|---|---|---|
| 위치자 | `src/shared/locator.ts` | §5.1 문법 해석, 노드 키 만들기, 등록 문자열 만들기, 경계 찾기(R107, R113, R114) |
| 단계 판정 | `src/shared/flowVerdicts.ts` | 주 경로 부분 그래프, 단계 판정, 확인 비율(R127) |
| 프롬프트 | `src/server/analysis/prompts.ts` | §5.1 문법, 연결 규칙, 테스트 코드와 서버 액션 규칙, `ANALYZER_VERSION` 올림(R106) |
| 흐름 출력 검사 | `src/server/verify/sanitize.ts` | 경로·순번·`sessionTaskIndex` 검사, 중복과 묶음·진입 모양 정리(R108~R110) |
| 코드 읽기 | `src/server/verify/codeReader.ts` | 사본 안 파일 읽기, 줄 나누기, blob 해시, 파일 상태 기록(R111~R113) |
| 노드 판정 | `src/server/verify/nodes.ts` | 등록 문장, 위치 판정(R115, R116) |
| 연결 판정 | `src/server/verify/links.ts` | 호출·등록·포함·경계 판정, 허용 범위(R117, R118) |
| 진입·대응·원인 판정 | `src/server/verify/entries.ts`, `activities.ts`, `causes.ts` | 근거 판정과 주 경로, 작업 대응, 원인 줄(R119~R121) |
| 검증기 | `src/server/verify/verifier.ts` | 위 판정을 묶어 `VerifiedRun`을 만든다 |
| 저장 | `src/server/store/migrations.ts`(4), `src/server/store/mapStore.ts` | 지도·흐름·관찰·파일 상태 표, 한 트랜잭션 합치기, 대체됨 표시, 읽기 질의(R122, R123) |
| 실행기 | `src/server/analysis/runner.ts` | `verifying` 단계, 검증 뒤 합치기, 취소(R124) |
| HTTP | `src/server/http/flowRoutes.ts`, `analysisRoutes.ts` | 흐름 목록·흐름 그래프·코드 상태 API(R125, R126), `verified` 칸(R124) |

## §2. 아티팩트 인덱스 (Manifest)

| 아티팩트 | 파일 | 상태 |
|---|---|---|
| domain-entities | [domain-entities.md](domain-entities.md) | DRAFT |
| business-rules | [business-rules.md](business-rules.md) | DRAFT |
| business-logic-model | [business-logic-model.md](business-logic-model.md) | DRAFT |
| frontend-components | N/A: 화면은 2-5에서 만든다. 2-4는 화면이 쓸 API와 공유 계산 함수만 만든다 | N/A |
| 구현 계획 | [plan.md](plan.md) | DRAFT |

## §3. 미해결 질문 (Open Questions)

스테이지 문서의 「정해야 할 것」 1~8을 계획 검토에서 정한다. 그 밖의 미해결 질문은 없다.

## §4. 구현 체크리스트

구현 단위는 [plan.md](plan.md)의 작업 1~11이다. 작업을 마칠 때마다 여기에 표시한다.

- [x] 작업 1: 공유 타입(이유 코드, 위치자, 찾기, API 타입, `verifying`)과 프롬프트 강화, `ANALYZER_VERSION` 올림
- [x] 작업 2: 단계 판정·확인 비율 공유 함수
- [x] 작업 3: 흐름 출력 검사(경로, 순번, `sessionTaskIndex`, 중복, 묶음·진입 모양)
- [x] 작업 4: 코드 읽기와 blob 해시, 파일 상태
- [x] 작업 5: 예제 레포 보강과 노드 위치 판정
- [x] 작업 6: 연결 판정
- [x] 작업 7: 진입 경로 근거 판정과 주 경로, 작업 대응 판정, 원인 줄 판정
- [x] 작업 8: 마이그레이션 4와 지도 저장소(합치기, 대체됨, 읽기 질의)
- [x] 작업 9: 검증기 조립과 실행기 `verifying` 단계, `verified` 칸
- [x] 작업 10: 흐름 읽기 API와 코드 상태 API
- [ ] 작업 11: 예제 레포 시나리오 통합 테스트, domain-model 확정 반영, 실제 세션 실측 1회

## §5. 검증 계획

- `sh scripts/check`가 통과한다(타입 검사, `vitest run`, build, plugin validate).
- PR 브랜치에 base merge 커밋이 없다: `git log --merges origin/main..HEAD`가 비어 있다.
- 단위 테스트: R106~R128의 규칙마다 plan.md의 테스트가 있다. 테스트 이름은 규칙 번호로 시작한다.
- 통합 테스트(R128): `examples/shop`을 임시 git 레포로 만들고, 가짜 `claude`가 domain-model §12 시나리오의 분석기 출력을 내게 해 분석 → 검증 → 지도 합치기 → 흐름 API까지 돌린다. §12의 판정(주 경로, `requireAdmin` 세 경우, 원인 줄)이 그대로 나와야 한다.
- 실측(작업 11, 오너/실행 환경): 2-3 실측 3과 같은 작은 세션 1개(호출 2회)를 다시 분석해, 위치자 형식이 맞는 노드 수와 확인 비율을 집계만 기록한다.

## §6. NFR · 성능

- 검증은 실행 하나에서 파일마다 한 번만 읽는다(실행 안 파일 캐시). 판정에 쓰는 줄 내용은 8 MiB 이하 파일만 만들고, 해시는 스트림으로 계산한다(R111).
- 지도 합치기는 한 트랜잭션이다. 실패하면 아무것도 남지 않는다(R122).
- 흐름 읽기 API는 흐름 하나(단계 100개 수준)를 질의 몇 번으로 조립한다. 재귀 질의를 쓰지 않는다(architecture §6).
- 「코드 바뀜」 비교는 요청 때 계산하고 저장하지 않는다. 판정에 쓴 파일만 사본 안 경로 검사를 거쳐 스트림으로 다시 해시한다(R126).

## §7. 편차 로그 (Deviations)

1. **이유 코드 추가(domain-model §5.6 계약 확장):** `위치자 형식 틀림`, `경로가 사본 밖`, `파일을 읽지 못함`, `수정 기록에 없음`, `연결 종류가 노드와 맞지 않음`(스테이지 문서 「정해야 할 것」 1, 승인 대기).
2. **분석기 출력의 `repo`:** domain-model §9는 `repo`를 「레포 사본 경로」로 적지만, 2-3부터 프롬프트는 `repos.json`의 레포 키를 쓰게 한다. 2-4는 이 동작을 그대로 쓴다.
3. **찾을 문자열의 세부(domain-model §5.5 확정):** 이름은 식별자 경계로 찾고(R113), 엔드포인트의 경로 조각은 마지막 매개변수 뒤의 정적 조각만 쓰며, 보내는 쪽 GET은 메서드를 찾지 않는다(R114). 호출 → 보내기 연결은 도착 심볼의 마지막 이름을 찾는다(R118, §12의 2와 같음).
