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
| 2-3 | Analysis Run | IN_PROGRESS | | 구현: 작업 1~9와 리뷰 수정 끝, 실제 세션 실측만 남음 | 오너 할 일 | [PR #19](https://github.com/bingoring/code-flow-viewer/pull/19) |
| 2-4 | Verifier and Map | PENDING | | | | |
| 2-5 | Flow Screen | PENDING | | | | |
| 2-6 | Session List and Settings | PENDING | | | | |
| 2-7 | First Real Trial | PENDING | | | | |
| R-1 | Independent Code Review 🔍 | PENDING | | | | |
| 3-1 | Deployment | PENDING | | | | |
| 3-2 | Monitoring | PENDING | | | | |

## 오너 할 일
- [ ] 터미널에서 `claude auth login`으로 다시 로그인(헤드리스 claude 로그인 기한 만료, 실측에 필요) (막음: 2-3)
