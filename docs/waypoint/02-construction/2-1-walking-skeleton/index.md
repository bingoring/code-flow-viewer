---
build-spec: 2-1-walking-skeleton
stage: 02-construction/2-1-walking-skeleton
status: IMPLEMENTED
depth: standard
updated: 2026-12-10
---

# Build Spec: 2-1 Walking Skeleton

> 스테이지 문서: [../2-1-walking-skeleton.md](../2-1-walking-skeleton.md). 구현 계획: [plan.md](plan.md).
>
> 이 Build Spec은 [architecture.md](../../architecture.md)의 잠김·잠정 결정을 2-1의 범위에서 바로 구현할 수 있는 수준으로 구체화한다. 포트, 라우트, 테이블, 파일 형식, 인증 세부, 기준값처럼 architecture가 「Build Spec에서 정한다」고 남긴 값을 여기서 정한다.

## §0. 개요와 범위

- **목표:** 열기 명령 → 로컬 서버 → 저장소 → 보안 → 자리표시 화면 → 분석기 점검 호출까지 한 줄로 동작하는 골격.
- **SoT:** architecture §2, §3, §4.1, §4.5, §6, §8, §9, §10, §11, §12. prd §4.3, §9, §10. domain-model §7.1.
- **규모와 제약:** 오너 혼자 쓰는 macOS, Node 24 이상, Claude Code CLI 2.1.248 이상. 화면은 상태를 보이는 자리표시 한 장이고, 본 화면은 2-5와 2-6에서 만든다.
- **깊이 티어:** `standard`. domain-entities, business-rules, business-logic-model을 쓴다. 자리표시 화면은 상태 세 개짜리 한 장이라 business-logic-model §6에 접어 넣고, frontend-components는 만들지 않는다.

### 2-1이 다루는 architecture 조항과 넘기는 조항

잠김·잠정 조항을 하나씩 2-1의 작업이나 뒤 스테이지에 배정한다. 「넘김」으로 적은 잠김 조항은 스테이지 문서의 검토 요약에도 적는다.

| 조항 | 2-1 | 넘김 |
|---|---|---|
| §2 실행 환경(Node 24, CLI 2.1.248, git, macOS, 네이티브 애드온 없음) | 런처의 Node 검사, 분석기의 CLI 버전 검사, 빌드 설정 | |
| §3.1 데이터 폴더와 세 계약(`server.json`, `inbox/`, `workspaces`) | 전부 | `workspaces`에 쓰는 쪽(작업 폴더 등록)은 2-2 |
| §3.2 상주 서버, 떼어 띄우기, 환경 변수 허용 목록, 시작 잠금, 버전 비교, 원자적 `server.json` | 전부 | |
| §3.2 시작할 때의 복구: `runs/` 비우기, `inbox/` 읽기 | 전부 | |
| §3.2 시작할 때의 복구: 끝나지 않은 분석 실행을 실패로, 남은 분석기 프로세스 그룹 끝내기, `worktrees/` 정리와 `git worktree prune` | | 2-3(분석 실행 표와 임시 worktree가 생기는 스테이지). 2-1의 점검 호출은 서버가 정상 종료할 때 자식 프로세스 그룹을 끝낸다 |
| §4.1 분석기 고정 옵션, 로그인(`--bare` 없음), 시작 점검, CLI 경로·버전 기록, 호출마다 시간 제한 | 실행 모듈과 점검 호출 | 실행마다 경로·버전을 저장하는 일은 2-3(분석 실행 표) |
| §4.1 작업 폴더를 cwd로, `--add-dir` 구성, `--model` 설정, 동시 호출 수, 실행마다 프로세스 그룹 id 저장 | 실행 모듈이 칸을 받는다 | 2-3(값을 정하고 쓴다), 모델 설정 화면은 2-6 |
| §4.1 출력 한도처럼 서버가 정해 더하는 환경 변수 | | 2-3(값이 필요해지는 스테이지). 그때 `AnalyzerCall`에 칸을 더하고 R4의 예외로 적는다 |
| §4.2 분석기 입력과 나눠 부르기 | | 2-3 |
| §4.3 출력 스키마의 원본(Zod 4) | 점검 호출의 스키마(`{ ok: boolean }`)는 손으로 쓴 JSON 스키마다 | 2-3(흐름 호출과 묶음 호출의 Zod 스키마) |
| §4.4 코드 준비 | | 2-3 |
| §4.5 실패 이유 코드 | 시작 점검 실패, 시간 초과, 취소, 프로세스 비정상 종료, 스키마 불일치를 구별한다 | 인증 실패, 사용량 한도, 출력 불완전, 서버 재시작은 2-3 |
| §4.5 시작 전 예상, 이어서 하기 없음 | | 2-3 |
| §5 세션 읽기(잠정)와 SDK 대조 검사 스크립트 | | 2-2 |
| §7 검증기의 코드 접근(내용 해시, git 호출 규칙) | 훅의 git 호출은 `GIT_OPTIONAL_LOCKS=0`(R36) | 2-4 |
| §6 저장소(WAL, 번호 붙인 마이그레이션, 모듈 하나에 가두기) | 전부. 표는 2-1에 필요한 것만 | 도메인 표는 2-2~2-4 |
| §8 127.0.0.1, 접근 키, 열기 토큰과 쿠키, CLI 경로, Host 검사, Origin 검사, CSP | 전부 | |
| §8 SSE | | 2-6(분석 진행 화면) |
| §8 React, Vite | 자리표시 화면 | React Flow와 elkjs는 2-5 |
| §9 SessionStart 훅, 열기·멈춤 명령, `plugin/dist/`, 로컬 마켓플레이스 | 전부 | |
| §10 버전 정책 | 아래 「의존성 버전」 | |
| §11 레포 구조 | 확정(아래 §1) | `examples/shop/`은 2-2 |
| §12 테스트(Vitest, 가짜 `claude`) | 테스트 도구, 가짜 `claude`, 격리(R40) | 세션 읽기 테스트와 예제 레포 테스트는 2-2 |

### 의존성 버전 (조회일 2026-12-10, 출처: npm 레지스트리 `npm view`, 확인 수준: 공식 확인)

`package.json`에는 범위(`^`) 없이 정확한 버전을 적는다.

| 패키지 | 지금 메이저의 첫 배포 | 쓸 버전 | 라이선스 | 비고 |
|---|---|---|---|---|
| fastify | 5.0.0, 2024-09-17 | 5.12.8 | MIT | |
| zod | 4.0.0, 2025-07-09 | 4.6.7 | MIT | |
| react, react-dom | 19.0.0, 2024-12-05 | 19.3.1 | MIT | |
| vite | 8.0.0, 2026-03-12 | 8.4.2 | MIT | 개발 의존성 |
| @vitejs/plugin-react | 6.0.0, 2026-03-12 | 6.3.1 | MIT | 개발 의존성 |
| typescript | 7.0.2, 2026-07-08 | 7.0.2 | Apache-2.0 | 개발 의존성. `tsc` 실행 파일 |
| vitest | 5.0.0, 2026-09-03 | 5.1.2 | MIT | 개발 의존성. peer: vite 8, @types/node 24 허용 |
| esbuild | 0.28.0, 2026-04-02 | 0.28.2 | MIT | 개발 의존성 |
| @types/node | 24.0.0, 2025-06-10 | 24.19.4 | MIT | 개발 의존성. `latest`(26.6.11)의 예외: 런타임 메이저(24)에 맞춘다. 26의 타입을 쓰면 Node 24에 없는 API가 타입 검사를 통과한다 |
| @types/react | 19.0.0, 2024-12-05 | 19.3.3 | MIT | 개발 의존성 |
| @types/react-dom | 19.0.0, 2024-12-05 | 19.3.0 | MIT | 개발 의존성 |
| pnpm | | 12.28.0 | MIT | `packageManager` 칸 |

- `@fastify/static`(10.1.12)과 `@fastify/cookie`(11.1.5)는 조회했지만 쓰지 않는다. 화면 파일은 서버가 시작할 때 메모리에 읽어 두고(business-rules R33), 쿠키는 하나뿐이라 직접 읽고 쓴다(R16).
- `@xyflow/react`와 `elkjs`는 2-5에서 설치하며, 그때 다시 조회한다.

## §1. 분해 (Decomposition)

| 단위 | 파일 | 책임 | 의존 |
|---|---|---|---|
| 버전 | `src/shared/version.ts` | 앱 이름, 버전 문자열 | 빌드 때 넣는 상수 |
| API 타입 | `src/shared/api.ts` | 서버와 화면이 함께 쓰는 응답 타입, 실패 이유 코드 | zod |
| 데이터 폴더 | `src/server/dataDir.ts` | 경로 계산, 폴더와 권한 만들기 | |
| 환경 변수 | `src/server/env.ts` | 허용 목록으로 걸러 내기 | |
| 저장소 | `src/server/store/db.ts`, `migrations.ts`, `sessionStartEvents.ts` | `node:sqlite` 열기, 마이그레이션, 세션 시작 기록 | 데이터 폴더 |
| 서버 정보 | `src/server/lifecycle/serverInfo.ts` | `server.json` 읽기, 원자적 쓰기, 지우기 | zod |
| 시작 잠금 | `src/server/lifecycle/startLock.ts` | 잠금 폴더 잡기와 낡은 잠금 판정 | |
| inbox | `src/server/inbox.ts` | inbox 파일 검증, 저장, 지우기 | 저장소, zod |
| 시작 복구 | `src/server/lifecycle/recovery.ts` | `runs/` 비우기, inbox 읽기 | inbox |
| 분석기 | `src/server/analyzer/claudeBinary.ts`, `streamJson.ts`, `runClaude.ts`, `probe.ts` | `claude` 찾기와 버전, stream-json 읽기와 시작 점검, 호출, 점검 호출 | 환경 변수 |
| HTTP | `src/server/http/security.ts`, `openTokens.ts`, `webAssets.ts`, `app.ts` | 보안 검사, 열기 토큰과 화면 세션, 화면 파일, 라우트 | 분석기, 서버 정보 |
| 서버 본체 | `src/server/serve.ts` | 조립, 포트 잡기, `server.json`, 주기 작업, 멈춤 | 위 전부 |
| 런처 명령 | `src/server/cli/main.ts`, `client.ts`, `spawnServer.ts`, `open.ts`, `stop.ts`, `status.ts` | 하위 명령 나누기, 서버에 묻기, 떼어 띄우기, 열기·멈춤·상태 | 서버 정보, 시작 잠금 |
| 화면 | `src/web/index.html`, `main.tsx`, `App.tsx`, `api.ts`, `format.ts`, `app.css`, `tsconfig.json` | 자리표시 상태 화면 | API 타입 |
| 빌드 | `scripts/build.mjs`, `vite.config.ts` | `plugin/dist/server.mjs`와 `plugin/dist/web/` | esbuild, vite |
| 검사 | `scripts/check` | 타입 검사, 테스트, 빌드, 플러그인 검증 | |
| 플러그인 | `plugin/.claude-plugin/plugin.json`, `plugin/bin/cfv`, `plugin/hooks/hooks.json`, `plugin/hooks/session-start.sh`, `plugin/skills/open/SKILL.md`, `plugin/skills/stop/SKILL.md` | 플러그인 구성 | `plugin/dist/` |
| 마켓플레이스 | `.claude-plugin/marketplace.json` | 로컬 경로 설치 | |
| 테스트 | `test/**`, `test/fixtures/fake-claude/claude`, `test/helpers/testHome.ts`, `proc.ts`, `wait.ts`, `fakeClaude.ts`, `bundle.ts` | 단위, 통합, 플러그인 스크립트 시험. 통합 시험은 파일마다 `bundle.ts`로 빌드 id가 다른 서버 묶음을 만든다 | |

레포 구조는 architecture §11을 이대로 확정한다. `src/web/`은 Vite의 루트이고, `plugin/dist/`는 gitignore한다.

## §2. 아티팩트 인덱스 (Manifest)

| 아티팩트 | 상태 | 링크 / N/A 사유 |
|---|---|---|
| domain-entities | ✅ | [domain-entities.md](domain-entities.md) |
| business-rules | ✅ | [business-rules.md](business-rules.md) |
| business-logic-model | ✅ | [business-logic-model.md](business-logic-model.md) |
| frontend-components | N/A | 자리표시 화면 한 장(상태 세 개)뿐이라 business-logic-model §6에 접어 넣었다. 본 화면의 컴포넌트는 2-5와 2-6의 Build Spec에서 쓴다 |

## §3. 미해결 질문 (Open Questions)

없다. 오너 확인이 필요한 AI 판단은 스테이지 문서의 「오너가 따로 확인할 AI 판단」에 모았고, 계획 승인과 함께 답을 받는다.

## §4. 구현 체크리스트

구현 단위는 [plan.md](plan.md)의 작업 1~11이다. 작업을 마칠 때마다 여기에 표시한다.

- [x] 작업 1: 레포 골격과 도구
- [x] 작업 2: 데이터 폴더와 저장소
- [x] 작업 3: 서버 정보와 시작 잠금
- [x] 작업 4: 분석기 실행 모듈
- [x] 작업 5: HTTP 앱과 보안
- [x] 작업 6: inbox와 시작 복구
- [x] 작업 7: 서버 본체와 서버 빌드
- [x] 작업 8: 런처 명령(열기, 멈춤, 상태)
- [x] 작업 9: 자리표시 화면과 화면 빌드
- [x] 작업 10: 플러그인 파일과 마켓플레이스
- [x] 작업 11: 전체 검사와 문서 정리

## §5. 검증 계획

- [x] `scripts/check`가 통과한다(타입 검사 두 프로젝트, `vitest run`, 빌드, `claude plugin validate`).
- [x] PR 브랜치에 base merge 커밋이 없다: `git log --merges origin/main..HEAD`가 비어 있다.
- [x] 단위·통합 테스트: business-rules의 규칙마다 plan.md의 테스트가 있다. 하위 프로세스를 띄우는 모든 테스트는 임시 HOME과 가짜 `claude`만 쓴다(R40).
- [ ] 오너 단계(결과 검토 때, 실제 HOME에서):
  1. 레포에서 `pnpm install`, `pnpm build`를 실행한다.
  2. `claude plugin marketplace add <레포 경로>`, `claude plugin install code-flow-viewer@code-flow-viewer`를 실행한다.
  3. 데스크톱 앱 세션에서 `/code-flow-viewer:open`을 실행한다. 통과 기준: 화면 주소가 나오고, 열면 상태 화면이 보인다. 샌드박스를 켠 세션이면 그 결과도 적는다.
  4. 화면에서 「분석기 점검」을 누른다. 통과 기준: 결과가 「성공」이다(세션과 떼어 띄운 서버의 로그인 확인).
  5. `/code-flow-viewer:stop`을 실행한다. 통과 기준: 서버가 멈췄다는 안내가 나오고, 같은 주소가 더는 열리지 않는다.

## §6. NFR · 성능

N/A(standard). 보안 요구(architecture §8, prd §10)는 business-rules §3의 규칙으로 테스트한다.

## §7. 편차 로그 (Deviations)

계획 단계에서 정한 편차다. 구현하면서 생기는 편차는 오너 승인 뒤 아래에 덧붙인다.

| SoT | 실제 구현 | 사유 |
|---|---|---|
| architecture §10 「`latest` 태그가 가리키는 버전만 쓴다」 | `@types/node`는 24.19.4 | 타입 버전을 런타임 메이저에 맞춘다 |
| architecture §4.1 옵션 표 | 호출마다 `--max-turns`를 선택 칸으로 더한다. 점검 호출은 3 | 점검 호출이 끝없이 돌지 않게 한다. 본 분석의 값은 2-3에서 정한다 |
