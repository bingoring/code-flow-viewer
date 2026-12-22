# code-flow-viewer — waypoint 현황

[PRD](prd.md) · [결정 로그](DECISIONS.md)

## 스테이지

| ID | 스테이지 | 상태 | 줄기 | 지금 | 기다림 | 링크 |
|---|---|---|---|---|---|---|
| 1-1 | Context Synthesis | MERGED | | | | [1-1](01-inception/1-1-context-synthesis.md) · [PR #7](https://github.com/bingoring/code-flow-viewer/pull/7) |
| 1-2 | Domain Model | MERGED | | | | [1-2](01-inception/1-2-domain-model.md) · [PR #8](https://github.com/bingoring/code-flow-viewer/pull/8) |
| 1-3 | Architecture Decision ⚠️ | MERGED | | | | [1-3](01-inception/1-3-architecture-decision.md) · [PR #9](https://github.com/bingoring/code-flow-viewer/pull/9) |
| 2-1 | Walking Skeleton | MERGED | | | | [2-1](02-construction/2-1-walking-skeleton.md) · [PR #17](https://github.com/bingoring/code-flow-viewer/pull/17) |
| 2-2 | Session Reader | MERGED | | | | [2-2](02-construction/2-2-session-reader.md) · [PR #18](https://github.com/bingoring/code-flow-viewer/pull/18) |
| 2-3 | Analysis Run | MERGED | | | | [2-3](02-construction/2-3-analysis-run.md) · [PR #19](https://github.com/bingoring/code-flow-viewer/pull/19) |
| 2-4 | Verifier and Map | MERGED | | | | [2-4](02-construction/2-4-verifier-and-map.md) · [PR #20](https://github.com/bingoring/code-flow-viewer/pull/20) |
| 2-5 | Flow Screen | MERGED | | | | [2-5](02-construction/2-5-flow-screen.md) · [PR #21](https://github.com/bingoring/code-flow-viewer/pull/21) |
| 2-6 | Session List and Settings | MERGED | | | | [2-6](02-construction/2-6-session-list.md) · [PR #23](https://github.com/bingoring/code-flow-viewer/pull/23) |
| 2-7 | First Real Trial | IN_PROGRESS | | 구현: 앱 전체 필터를 고친 빌드로 같은 세션을 다시 분석해 판정(시험 실행 7) | 오너 할 일 | [PR #24](https://github.com/bingoring/code-flow-viewer/pull/24) |
| 2-8 | Flow Screen Polish | AI_PROPOSED | | 결과 검토: 목록 자리 기억, 패널 너비와 크게 보기, 좌우 비교, 다음 단계 줄. 머지는 2-7 뒤 | 오너 판정 | [PR #25](https://github.com/bingoring/code-flow-viewer/pull/25) |
| 2-9 | Step Roles and Outside Triggers | PENDING | | | 2-7 머지 | |
| R-1 | Independent Code Review 🔍 | PENDING | | | | |
| 3-1 | Deployment | PENDING | | | | |
| 3-2 | Monitoring | PENDING | | | | |

## 오너 할 일

- [ ] 같은 세션을 opus로 다시 분석(2-7 시험 실행 7, 서버는 새 빌드로 열림) (막음: 2-7)
- [ ] 설정 화면에서 분석기 점검(2-7 시험 준비 P7) (막음: 2-7)
