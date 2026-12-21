---
build-spec: 2-6-session-list
stage: 02-construction/2-6-session-list
status: IMPLEMENTED
depth: comprehensive
updated: 2026-12-19
---

# Build Spec: 2-6 Session List and Settings

> 스테이지 문서: [../2-6-session-list.md](../2-6-session-list.md). 규칙 번호는 2-5의 R129~R172에 이어 R173~R234를 쓴다. 「결정 N」은 스테이지 문서의 「정해야 할 것」, 「판단 N」은 「AI 판단」 번호다.

## §0. 개요와 범위

- **무엇을:** prd §6.4 화면 목록의 (1) 세션 목록과 (3) 설정을 만들고, 분석을 시작해 진행을 지켜보는 진행 화면을 더한다. 서버에서 화면으로 가는 변경 알림(SSE)을 연결하고, 앞 스테이지가 「화면이 등록을 이끄는 스테이지」로 넘긴 서버 일(작업 폴더 지우기, 기본 사본 바꾸기, 레포 찾기의 멈춤과 시간 상한, 서브모듈 worktree 정리, 지워진 바깥 사본 잇기)을 마친다.
- **왜:** 지금은 흐름을 열려면 주소를 알아야 하고(2-5의 「최근 흐름」은 임시 길), 분석을 시작하거나 작업 폴더를 등록하는 화면이 없다. 2-7에서 오너가 실제 세션으로 처음 시험하려면 화면만으로 등록부터 흐름까지 갈 수 있어야 한다.
- **규모와 제약:** 오너 혼자 쓰는 macOS, 작업 폴더 몇 개, 세션 수백~수천 개. 분석은 한 번에 하나다(2-3 R99). 실제 `claude`는 부르지 않는다. 브라우저는 HTTP/1.1로 이 서버에 붙으므로 출처당 연결이 6개로 묶인다(계획 중 확인 3).

### 2-6이 다루는 조항과 넘기는 조항

| 조항 | 2-6 | 넘김 |
|---|---|---|
| prd §6.4 화면 목록 (1) 세션 목록: 최근 순, 제목·시각·첫 지시·작업 폴더, 분석 시작, 진행 상태 | 전부(R186~R198) | |
| prd §6.4 화면 목록 (3) 설정: 작업 폴더 등록, 서버 상태 | 전부(R214~R221). 지우기, 기본 사본, 모델, 점검을 더함(편차 1) | |
| prd §10 진행 표시 | 진행 화면(R202~R209) | 실제 세션의 진행은 2-7 |
| architecture §4.4의 5 사본 경고를 진행 화면에 | R207 | |
| architecture §4.5 시작 전 예상과 기준 초과 확인 | R195~R199(결정 1) | |
| architecture §4.5 실패 이유 구별의 화면 표시 | R204 | |
| architecture §5 「모르는 레코드 N개」와 Claude Code 버전을 화면에 | R191, R208 | |
| architecture §8 SSE 변경 알림 | R178~R185 | |
| domain-model §8 다시 분석과 대체된 흐름 | R192, R193, R197 | |
| domain-model §3 기본 사본(오너가 고름) | R212, R215, R216 | |

### 앞 스테이지에서 넘겨받은 항목

| 출처 | 항목 | 2-6 처리 |
|---|---|---|
| 2-1 「기한이 있는 미룬 항목」 | 자리표시 화면 버튼의 포커스와 live region | R220(버튼은 `aria-disabled`, 결과 자리는 먼저 그림), R228 |
| 2-1 같은 곳 | 409 뒤 상태 다시 읽기 | R220 |
| 2-1 같은 곳 | 로컬 결과가 새 `lastProbe`를 가림 | R220(`finishedAt`이 늦은 쪽) |
| 2-1 같은 곳 | 좁은 화면의 줄바꿈(`word-break: keep-all`) | R229. `body`의 `keep-all`과 `overflow-wrap: anywhere`(2-5)를 새 화면도 물려받고, 경로와 레포 키는 `overflow-wrap: anywhere`로 끊는다 |
| 2-1 index §0 | architecture §8 SSE | R178~R185 |
| 2-2 결정 10 | 작업 폴더 지우기와 기본 사본 바꾸기 API(R77, `defaultCopyBy` `owner`) | R210, R212, 편차 2 |
| 2-2 B4 | 서버를 멈춰도 돌고 있는 레포 찾기와 색인 새로 고침이 끊기지 않음 | R225. 「색인 새로 고침」은 바깥 사본 새로 고침(`refreshOutsideCopies`)과 찾기를 함께 끊는다. 세션 색인 읽기(`listSessions`)는 파일 읽기만 하므로 R11의 3초 대기 안에 끝난다고 보고 건드리지 않는다 |
| 2-2 B10 | 레포 찾기 전체에 시간 상한이 없음 | R226(판단 4) |
| 2-3 결과 1차 리뷰 9, 결과 승인 4 | 서브모듈·분리 git dir의 worktree 등록을 복구가 정리하지 못함 | R224. 계획 중 확인 4로 실제 남는 틈(잠긴 등록)을 좁혔다 |
| 2-3 판정 14, 결과 승인 4 | prune 뒤 지워진 바깥 사본이 레포와 이어지지 않음 | R222, R223(`outside_copies.repo_key`) |
| 2-3 index §0 | 모델 선택 UI | R213, R219(결정 2) |
| 2-3 index §0 | 진행 화면의 실패 이유 표시 | R204 |
| 2-3 domain-entities §4(150행) | 실행 중인 작업 폴더의 삭제 보호 | R201, R210 |
| 2-3 index §0, business-logic-model 통합 지점 | SSE 진행 알림 | R181 |
| 2-4 스테이지 문서 | 진행 표시와 SSE | R181, R202~R209 |
| 2-5 결정 5 | 첫 화면의 「최근 흐름」(R131)을 세션 목록으로 바꿈 | R175. 흐름 화면 주소(R129)는 그대로 쓴다 |

### 외부 사실

| 사실 | 조회·시험일 | 출처 | 확인 수준 |
|---|---|---|---|
| `EventSource`는 응답이 200이 아니거나 `text/event-stream`이 아니면 연결을 끊고 다시 붙지 않는다. 네트워크 오류나 스트림 끝이면 `retry`(ms) 뒤 다시 붙는다 | 2026-12-18 | WHATWG HTML §9.2 https://html.spec.whatwg.org/multipage/server-sent-events.html | 공식 확인. Chrome 159 헤드리스로 직접 시험(계획 중 확인 2) |
| HTTP/2가 아니면 `EventSource` 연결은 브라우저와 도메인당 6개로 모든 탭에 걸치며, Chrome과 Firefox에서 「Won't fix」다 | 2026-12-18 | MDN EventSource https://developer.mozilla.org/en-US/docs/Web/API/EventSource | 공식 확인(MDN 경고문). 두 탭에서 3개씩 열어 다른 요청이 막히는 것을 직접 시험(계획 중 확인 3) |
| Fastify 5.12.8은 `reply.send(PassThrough)`를 조각으로 흘려 보내고, onSend 헤더가 붙으며, 열린 스트림은 처리 중 요청으로 남아 `close()`를 막는다 | 2026-12-18 | 직접 시험(계획 중 확인 1) | 공식 확인(직접 시험). 구현에서 `buildApp` 테스트로 고정한다 |
| `claude --model`은 별칭(`sonnet`, `opus`, `haiku`, `fable`)이나 모델 전체 이름을 받는다. 별칭 표에는 `default`, `best`, `sonnet[1m]`, `opus[1m]`, `opusplan`도 있다 | 2026-12-18 | https://code.claude.com/docs/en/cli-reference.md, https://code.claude.com/docs/en/model-config.md | 공식 확인. 2-7 첫 시험에서 오너 계정으로 다시 확인한다 |
| 화면 디자인 지침 세 가지(impeccable, design-for-ai, ui-ux-pro-max)가 꼽는 AI 티와 도구형 화면의 원칙 | 2026-12-18 | https://impeccable.style/docs/, https://github.com/ryanthedev/design-for-ai, https://github.com/nextlevelbuilder/ui-ux-pro-max-skill | 2차 자료(디자인 지침, 문서 일부만 읽음, 검사 도구는 실행하지 않음). 값에 기대는 결정은 없다([design.md](design.md) §8) |
| git 2.54.0에서 서브모듈 worktree의 공통 git dir은 gitdir에서 두 단계 위이고, 등록된 사본에서 `worktree remove --force --force`는 잠긴 등록도 지운다 | 2026-12-18 | 직접 시험(계획 중 확인 4, 임시 HOME) | 공식 확인(직접 시험) |

### 의존성

새 패키지를 더하지 않는다. SSE는 `node:stream`의 `PassThrough`와 브라우저의 `EventSource`로 만든다.

## §1. 분해 (Decomposition)

| 모듈 | 파일 | 책임 |
|---|---|---|
| 공유 타입과 문구 | `src/shared/api.ts`, `src/shared/labels.ts` | 새 타입(R178, R199, R210, R212, R213, R227), 실패 글(R204), 건너뛴 이유(R217), 모델 프리셋(R219) |
| 저장소 | `src/server/store/migrations.ts`, `workspaceStore.ts`, `analysisStore.ts`, `settingsStore.ts`(새로) | 마이그레이션 6(R222), 개수 세기(R227), 멈춘 단계(R205, R222), 지우기(R210), 기본 사본 쓰기(R212), 설정(R213), `repo_key`(R223) |
| git과 찾기 | `src/server/git/git.ts`, `src/server/repos/scan.ts`, `src/server/repos/repoKey.ts` | `signal`(R225), 시간 상한(R226). 기본 사본은 2-2의 `chooseDefaultCopy`를 그대로 쓴다(R212) |
| 작업 폴더 목록 | `src/server/workspaces/registry.ts` | `remove`, `setDefaultCopy`, `scanning`, `shutdown`, 저장 전 확인(R210~R212, R225, R226), 알림(R181) |
| 실행기와 복구 | `src/server/analysis/runner.ts`, `src/server/analysis/prepareCode.ts`, `src/server/lifecycle/recovery.ts` | `busyWith`, `estimate`, 설정 모델, 알림(R181, R199~R201), 바깥 사본 잇기(R223), 서브모듈 복구(R224) |
| 알림 허브 | `src/server/http/events.ts` | 스트림, 하트비트, 상한, 모으기, 닫기(R178~R181) |
| HTTP | `src/server/http/app.ts`, `workspaceRoutes.ts`, `analysisRoutes.ts`, `settingsRoutes.ts`(새로) | 새 경로(R178, R199, R210, R212, R213), 시작 요청의 `expectedCalls`(R198), `status.activeRun`(R227) |
| 서버 조립 | `src/server/serve.ts`, `src/server/analyzer/probe.ts` | 허브와 알림 잇기, 멈춤 순서(R182), 점검 알림(R181) |
| 화면 기반 | `src/web/route.ts`, `src/web/serverEvents.ts`, `src/web/reload.ts`, `src/web/format.ts`, `src/web/App.tsx`, `src/web/ErrorBoundary.tsx`, `src/web/AppHeader.tsx`, `src/web/Mark.tsx`, `src/web/MetaRow.tsx`, `src/web/main.tsx`, `src/web/screens.css`, `src/web/flow/FlowScreen.tsx`(링크만) | 주소와 `key`(R173), 공통 머리와 흐름 화면의 「세션 목록」 링크(R174), 연결과 읽기 줄(R183~R185), 시각(R177), 상태 표시(R233), 메타 줄(R190), 스타일(R229, R231, R234) |
| 세션 목록 | `src/web/sessions/model.ts`, `SessionListScreen.tsx`, `SessionRow.tsx`, `SessionFlows.tsx`, `StartConfirm.tsx` | R186~R198 |
| 진행 화면 | `src/web/progress/model.ts`, `ProgressScreen.tsx`, `ProgressSteps.tsx` | R202~R209 |
| 설정 | `src/web/settings/SettingsScreen.tsx`, `RegisterForm.tsx`, `WorkspaceCard.tsx`, `DeleteConfirm.tsx`, `ModelSetting.tsx`, `ProbeSection.tsx`, `ServerSection.tsx` | R214~R221 |
| 지우는 것 | `src/web/HomePage.tsx`, `src/web/RecentFlows.tsx`, `src/web/flow/data.ts`의 `loadRecentFlows`·`RecentFlow`·`RECENT_RUN_LIMIT`, `test/web/recentFlows.test.tsx`, `test/web/data.test.ts`의 R131 묶음 | R175 |
| 데모 | `scripts/demo/main.ts` | 세션 목록 장면 더하기(§5) |

## §2. 아티팩트 인덱스 (Manifest)

| 아티팩트 | 파일 | 상태 |
|---|---|---|
| domain-entities | [domain-entities.md](domain-entities.md) | READY |
| business-rules | [business-rules.md](business-rules.md) | READY |
| business-logic-model | [business-logic-model.md](business-logic-model.md) | READY |
| frontend-components | [frontend-components.md](frontend-components.md) | READY |
| 디자인 방향과 토큰 | [design.md](design.md) | READY |
| 화면 목업 | [mockup/](mockup/)(사진 아홉 장, `screens.css`, `app.css`, `tokens.css`, `palette.mjs`, 가짜 데이터의 마크업 `app.jsx`) | READY |
| 구현 계획 | [plan.md](plan.md) | READY |

## §3. 미해결 질문 (Open Questions)

스테이지 문서의 「정해야 할 것」 1~5다. 2026-12-18 오너가 다섯 가지 모두 추천안대로 정했으므로 아래 표의 규칙은 바뀌지 않는다(`status: READY`). 추천안대로 정해지면 규칙을 바꾸지 않고 `READY`로 둔다. 다르게 정해지면 바뀌는 규칙은 다음과 같다.

| 결정 | 추천안과 다를 때 바뀌는 규칙 |
|---|---|
| 1. 시작 전 예상을 늘 보일까 | R195~R198(기준을 넘을 때만 확인하면 「분석」이 바로 시작하고 R197은 `confirmation_required`일 때만 열림. `expectedCalls`는 확인을 연 경우에만 보냄) |
| 2. 모델 설정을 어디에 둘까 | R176, R200, R213, R219, R222(`settings` 표), R185(`settings` 알림) |
| 3. 작업 폴더를 지울 때 분석과 흐름을 어떻게 할까 | R210(`expectedAnalyses`와 `analyses_changed` 포함), R218, R227(`flowCount`, `expectedAnalyses`) |
| 4. 새 색 토큰을 흐름 화면에도 적용할까 | R234(새 화면에만 쓰면 `app.css`는 그대로 두고, 새 토큰을 `screens.css`의 `.screen` 범위에 두며 머리는 두 벌이 됨), design.md §3 |
| 5. 글꼴 파일을 묶을까 | R234, R231(묶으면 `src/web/fonts/`의 woff2와 `@font-face`, 라이선스 파일, 빌드 크기 확인이 작업 8에 더해짐), design.md §5 |

## §4. 구현 체크리스트

구현 단위는 [plan.md](plan.md)의 작업 1~12다. 작업을 마칠 때마다 여기에 표시한다.

- [x] 작업 1: 공유 타입, 문구, 마이그레이션 6
- [x] 작업 2: git `signal`과 레포 찾기의 시간 상한
- [x] 작업 3: 작업 폴더 목록의 지우기, 기본 사본, 멈춤, 바깥 사본 키
- [x] 작업 4: 실행기의 작업 폴더 표시, 예상, 설정 모델, 지워진 바깥 사본 잇기
- [x] 작업 5: 시작 복구의 서브모듈 worktree
- [x] 작업 6: 알림 허브와 `GET /api/events`, 멈춤 순서
- [x] 작업 7: 새 HTTP 경로와 계약 확장
- [x] 작업 8: 화면 기반(주소, 공통 머리, 연결, 다시 읽기, 스타일), 옛 첫 화면 지우기
- [x] 작업 9: 세션 목록과 시작 확인
- [x] 작업 10: 진행 화면
- [x] 작업 11: 설정 화면
- [x] 작업 12: 데모 장면, 브라우저 확인, `better-*` 리뷰, 설계 문서와 앞 스테이지 링크 반영

## §5. 검증 계획

- `sh scripts/check`가 통과한다(타입 검사, `vitest run`, build, plugin validate).
- PR 브랜치에 base merge 커밋이 없다: `git log --merges origin/main..HEAD`가 비어 있다.
- 단위 테스트: 테스트 이름은 규칙 번호로 시작한다. 서버는 `buildApp`과 실제 HTTP(R178~R182, R199, R210, R212, R213, R227), 저장소와 마이그레이션(R222, R223), 늦게 답하는 가짜 `git`(R225, R226), 임시 서브모듈 레포(R224)로 본다. 화면은 React 밖으로 뗀 순수 함수(R173, R177, R183~R185의 전이와 `reloadPlanOf`, R187, R190, R192, R205)와 클래스(`LiveConnection`, `ReloadQueue`), `renderToStaticMarkup`(R188~R198, R202~R209, R214~R221)으로 본다. 테스트 환경에 DOM이 없으므로 포커스 이동은 브라우저 확인에서 본다. 모두 `makeTestHome()`/`scratch()`와 가짜 `claude`만 쓰고 임시 폴더를 남기지 않는다(R232).
- 데모(작업 12): `pnpm demo sessions`가 임시 HOME에 작업 폴더 둘, 세션 여러 개, 실행의 모든 상태(진행 중은 가짜 `claude`의 `batchDelayMs`로 늘림, 실패, 취소, 검증 전, 흐름 0개, 흐름 있음)를 만든다. 실제 HOME과 실제 `claude`를 건드리지 않는다. 데모가 내는 열기 주소와 토큰은 터미널에만 나오고 문서, 커밋, 보고에 옮기지 않는다.
- 브라우저 확인(작업 12): 데모 서버로 세션 목록, 시작 확인, 진행 화면(진행 중 → 완료가 알림만으로 바뀌는지), 취소, 설정(등록 오류, 기본 사본 바꾸기, 지우기 확인)을 1280, 768, 375, 320px에서 라이트와 다크로 본다. 탭을 숨겼다 보였을 때 다시 읽는지, 서버를 멈췄을 때 머리의 상태 글이 바뀌는지(그때 `EventSource`의 `readyState`도 기록), 키보드 포커스가 R228대로 옮겨지는지 본다. 결과를 스테이지 문서의 「확인 결과」 표에 적는다.
- `better-interface` 묶음으로 세 화면을 리뷰하고 HIGH를 모두 고친다.
- 실제 세션으로 하는 시험은 2-7에서 한다.

## §6. NFR · 성능

- **알림 지연:** DB 쓰기에서 화면 다시 읽기까지 진행 중에는 많아야 500ms(모으기), 끝 상태는 바로다(R181). 알림 하나에 화면이 보내는 요청(R185): 세션 목록은 `analysis`에 1개(그 작업 폴더의 분석 목록. 실패하면 전체를 다시 읽음. 펼친 흐름 목록이 있고 그 세션의 마지막 흐름 버전이 바뀌면 그 흐름 목록 1개를 더), `workspace`에 `2N + 1`개(작업 폴더 목록과 작업 폴더마다 세션·분석 목록), `status`에 1개(상태). 진행 화면은 자기 실행의 `analysis`에 1~2개(실행 상세, 완료면 흐름), `status`에 5~6개(그에 더해 작업 폴더 목록, 그 작업 폴더의 세션과 분석 목록, 상태). 설정은 `workspace`에 2개(작업 폴더 목록과 그 작업 폴더의 레포), `status`에 2개(작업 폴더 목록과 상태), `settings`에 1개(모델)이고, 새로 보인 작업 폴더가 있으면 그 레포를 더 읽는다. 열린 시작 확인은 `settings`에 1개(예상)다.
- **연결:** 탭마다 하나, 숨긴 탭은 0이다(R183). 서버는 16개까지 받는다(R180).
- **세션 목록:** 작업 폴더 N개면 처음에 `2N + 2`개의 요청을 보낸다. 첫 `open`이 처음 읽기와 겹치면 읽기 줄(R185)이 둘을 합쳐 끝난 뒤 한 번만 더 읽는다(많아야 두 번). 그리는 칸은 50개씩이라 세션이 수천 개여도 첫 그리기는 칸 50개다(R188). 세션 목록 API는 2-2 R62의 색인을 쓰므로 바뀌지 않은 세션 파일은 다시 읽지 않는다.
- **찾기 상한:** 레포 찾기 하나는 60초 안에 끝난다(R226). 서버 멈춤은 분석 멈춤보다 먼저 돌고 있는 git을 끊는다(R182, R225). 처리 중 HTTP 요청은 R11대로 3초까지 기다린다. 다만 시작 중인 실행이 큰 세션 파일을 읽고 있으면(`scanSession`, 끊을 수 없는 파일 읽기) 그 읽기가 끝날 때까지 분석 멈춤이 기다린다.
- **예상:** 예상(R199)은 세션 파일을 한 번 읽는다(`scanSession`). 2-3의 큰 세션 측정(작업 1,500개 이상)과 같은 비용이다.

## §7. 편차 로그 (Deviations)

계획 승인과 함께 확정하고, 승인 뒤 DECISIONS에 「계약 확장」으로 남긴다. 작업 12에서 원래 스테이지 문서에 한 줄 링크를 더한다.

1. **설정 화면의 범위(prd §6.4):** 「작업 폴더 등록과 서버 상태」에 작업 폴더 지우기, 기본 사본 바꾸기(2-2 결정 10), 분석 모델(2-3 넘김), 분석기 점검(2-1 화면을 옮김)을 더한다.
2. **2-2 계약 확장:** R77의 경로에 `DELETE /api/workspaces/:id`(본문 `expectedAnalyses`)와 `POST /api/workspaces/:id/default-copy`를 더한다. `repoKeyAt`과 `identifyRepoAt`이 `signal`과 `timeoutMs`를 받는다. 다시 찾기는 시간 상한을 넘으면 저장하지 않고 503 `scan_timeout`을 돌려준다(R226). `WorkspaceListItem`에 개수 둘을 더한다.
3. **2-3 계약 확장:** 시작 요청에 `model`이 없으면 저장된 설정값을 쓴다(R200, 2-3은 `null`). 시작 요청에 선택 칸 `expectedCalls`를 더한다(R198). `AnalysisRunSummary.flowCount`와 `AnalysisRunDetail.stoppedPhase`(`analysis_runs.stopped_phase`, R205, R222)를 더한다. 예상만 읽는 경로를 더한다(R199). `outside_copies.repo_key`로 지워진 바깥 사본을 잇는다(R223, 2-3 판정 14의 「prune 뒤에는 잇지 못함」을 고침).
4. **2-1 계약 확장:** `StatusResponse.activeRun`을 더하고, 멈춤 단계에 작업 폴더와 알림 허브를 더한다(R182). 2-1의 자리표시 화면은 설정 화면으로 옮긴다.
5. **2-5 계약 변경:** R131(최근 흐름)을 지운다(R175, 2-5 결정 5대로). 주소 `#/`의 화면이 세션 목록으로 바뀐다. 흐름 화면 머리에 「세션 목록」 링크를 더하고, 「첫 화면」 링크 글을 「세션 목록」으로 바꾼다(R174). `ErrorBoundary`의 `key`에 id를 넣는다(R173).
6. **prd §7.2 「WebSocket 같은 방식」:** architecture §8대로 SSE로 만든다. 작업 12에서 prd §7.2의 그 문장을 「SSE」로 맞춘다.

아래 7~15는 구현 중의 판정과 작업 12의 결과 리뷰로 바뀐 규칙 글을 코드에 맞춘 것이다. 모두 결과 검토에서 오너 확인을 받는다.

7. **R181 점검의 `status`(결과 검토에서 오너 확인):** 서버가 멈추기 시작한 뒤의 점검은 프로세스를 띄우지 않고 「시작 전에 취소됨」 결과만 저장하지만, `lastProbe`가 바뀌므로 `status`를 한 번 낸다.
8. **R184 서버가 답한 것의 기준(결과 검토에서 오너 확인):** `GET /api/status`가 200일 때만이 아니라 401 말고 어떤 답이든 오면 서버가 답한 것으로 보고 5·10·30초 뒤 다시 연결한다. 10초 안에 답이 없으면 네트워크 실패로 본다(business-logic-model W4도 같이 고침).
9. **R194 분석 중 띠의 자리(결과 검토에서 오너 확인):** 「거르기 위」가 아니라 승인한 목업 2대로 화면 머리(제목과 거르기) 아래, 목록 위에 둔다. 거르기로 세션이 가려져도 띠가 보인다는 뜻은 그대로다.
10. **R209 취소의 404와 401(결과 검토에서 오너 확인):** 다시 눌러도 취소할 수 없으므로 「분석을 취소하지 못했습니다. 다시 누르세요.」 대신 실행을 다시 읽어 「이 분석을 찾을 수 없습니다.」나 「세션 없음」 글로 알린다(business-logic-model W7도 같이 고침).
11. **R215 사본 수(결과 검토에서 오너 확인):** 「(worktree {m}개)」는 m이 1 이상일 때만 붙인다(승인한 목업대로).
12. **R220 점검 실패의 할 일(결과 검토에서 오너 확인):** 실패는 R204의 짧은 글에 R204의 할 일 대신 점검의 할 일(`PROBE_NEXT_TEXT`)을 붙이고 분석기 점검 링크는 두지 않는다. 그 밖의 요청 실패 글은 2-1 그대로다. `describeProbe`는 통과한 점검만 받아 `{ text, meta }`를 돌려준다.
13. **구현 중에 쓴 화면 글(결과 검토에서 오너 확인):** 규칙에 없던 글을 코드 그대로 적었다. R196 제목을 모르는 막힘 「다른 세션을 분석하고 있습니다. 분석은 한 번에 하나만 합니다.」, R214 목록에 없는 작업 폴더와 겹침 「이미 등록한 작업 폴더와 겹칩니다. 겹치지 않는 폴더를 적으세요.」, R217 다시 찾기 실패 두 가지(「서버가 멈추는 중이라 레포를 다시 찾지 못했습니다.」, 「레포를 다시 찾지 못했습니다. 잠시 뒤 다시 시도하세요.」), R217 다시 찾기의 404에 작업 폴더 목록을 다시 읽어 지워진 칸을 뺌, R218 지우기 실패 세 가지(「레포를 찾는 중이라 지우지 못했습니다.」, 「서버가 멈추는 중이라 지우지 못했습니다.」, 「작업 폴더를 지우지 못했습니다. 잠시 뒤 다시 시도하세요.」)와 막힌 확인의 「닫기」, R218 409 `analysis_running`에 실패 글 「이 작업 폴더의 세션을 분석하고 있어 지우지 못했습니다.」를 두고 상태를 다시 읽어 막힌 모양으로 그림(최종 리뷰 M1: 상태 읽기가 실패하거나 실행이 아직 시작 중이면 막힌 모양이 그려지지 않으므로 글이 거절을 알린다. 막힌 모양이 그려지면 그 모양이 글을 대신하고, 글은 다음에 보낼 때 지운다), R219 모델 저장 실패 「분석 모델을 바꾸지 못했습니다. 잠시 뒤 다시 시도하세요.」.
14. **R179, R185, R205, R206, R209 완료된 실행의 진행 화면, 다시 읽기, 스트림 정리(결과 검토에서 오너 확인):**
    - 완료된 실행은 승인한 목업 6대로 단계 목록 대신 흐름 목록을 그린다. 그래서 R206의 「세션 읽기」 설명(「작업 {n}개, 수정한 파일 {n}개」)은 화면에 보이지 않고, 작업 수는 R208의 「분석한 작업」으로만 보인다.
    - 완료했지만 보일 흐름이 없으면(검증 전, 또는 흐름 0개) 흐름 목록 자리에 그 세션 칸(R192)과 같은 글을 두고, 실패와 같은 기본 버튼 「다시 분석」(같은 시작 확인, R195~R198)을 준다. 작업 12의 결과 리뷰에서 더했고, 그 전에는 상태 글 아래를 비워 두었다.
    - 진행 화면은 `status` 알림에 실행 상세와 함께 작업 폴더 목록, 그 작업 폴더의 세션과 분석 목록, 상태를 다시 읽는다(작업 폴더 이름과 세션 제목, 「다시 분석」 확인의 막힘, R196). R185의 `status` 목록에 이를 더했고, §6의 요청 수도 실제대로 고쳤다.
    - R179: 응답(`reply.raw`)이나 스트림이 닫히면 정리한다. 「요청이 닫히면」을 고친 것으로, business-logic-model W1과 같다.
15. **R228, R229 better-interface 리뷰에서 고친 것(결과 검토에서 오너 확인):**
    - R228: `aria-disabled` 버튼은 hover 색과 누름 축소를 주지 않는다. 글이 바쁘다고 말하는 버튼(`data-busy`)은 색을 그대로 두고 포인터만 `progress`다. 글이 그대로인 버튼은 바탕과 글을 표면색 쪽으로 섞어 흐리게 그린다(투명도는 포커스 링까지 흐리므로 쓰지 않는다. 흐린 글은 두 테마 모두 3:1 이상). 칸과 작업 폴더마다 되풀이되는 버튼과 링크는 `aria-describedby`로 세션 제목이나 작업 폴더 이름을 잇는다. 고정 머리는 자기 높이를 재어 `scroll-padding`으로 준다. 흐름 목록의 읽는 중 글은 라이브 영역으로 두지 않는다.
    - R229: 작업 폴더 이름이 들어가는 버튼은 글을 줄바꿈하고, 버튼이 있는 경고 띠는 버튼을 다음 줄로 보내며 그 버튼은 아이콘 아래가 아니라 글 열에서 시작한다.
