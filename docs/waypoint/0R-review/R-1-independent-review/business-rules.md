# Business Rules: R-1 Independent Code Review

> [스테이지 문서](../R-1-independent-review.md)의 독립 리뷰에서 나온 결함을 고치며 바꾼 규칙이다. 번호는 R348에 이어진다. 앞 스테이지의 규칙과 다르면 이 문서가 우선한다. 예시는 모두 지어낸 코드다.

## §1. 분석 실행

| R번호 | 규칙 | 구현 위치 | 위반/실패 시 | 바꾸는 규칙 |
|---|---|---|---|---|
| R349 | `git worktree prune`을 쓰지 않는다. prune은 앱이 만들지 않은 worktree의 등록도 지운다. 오너가 worktree 폴더를 잠시 옮겼거나 연결하지 않은 디스크에 두었으면, 그 worktree의 HEAD와 스테이징한 내용이 함께 없어진다. 대신 `git worktree list --porcelain`에서 폴더가 `~/.code-flow-viewer/worktrees/` 바로 아래이고 그 폴더가 없는 등록만 `git worktree remove --force --force`로 지운다. 폴더가 있는 등록과 다른 자리의 등록은 건드리지 않는다. 임시 worktree 하나를 지울 때는 그 worktree만 지운다. git이 거절해서 폴더를 직접 지웠으면 등록을 한 번 더 지운다 | `worktree.ts`, `recovery.ts` | 로그 한 줄을 남기고 다음 시작 때 다시 정리 | 2-3 R89, R91, R102, 2-6 R224 |
| R350 | `result`를 받은 뒤 5초 안에 프로세스가 끝나지 않으면 기다리지 않고, 받은 결과로 판정하고 프로세스 그룹을 끝낸다. 프로세스가 끝나지 않거나, 다른 그룹의 자손이 표준 출력을 붙잡고 있는 경우다. `result`가 다시 오면 5초를 다시 센다. `result`를 받은 뒤에 시간 제한이 되면 시간 초과가 아니라 받은 결과로 판정한다. 취소는 지금처럼 먼저다 | `runClaude` | 해당 없음 | 2-1 R30, 2-3 R83 |
| R351 | `rate_limit_event`의 `status`가 `allowed`나 `allowed_warning`이면 `overageStatus`와 상관없이 한도가 아니고, 그 전에 본 `rejected`도 지운다. `overageStatus: rejected`는 요금제 한도를 넘긴 뒤의 추가 사용을 쓸 수 없다는 뜻이다. `status`가 없으면 전처럼 `overageStatus`의 `rejected`를 한도로 본다 | `runClaude` | 해당 없음 | 2-3 R83 |
| R352 | 흐름 호출을 시작한 뒤에 쓰인 파일은 분석기가 어느 내용을 읽었는지 알 수 없으므로 바뀐 파일로 본다. 흐름을 받은 때 파일마다 `mtime`과 `ctime`을 보고, 어느 하나가 호출을 시작한 시각이거나 그 뒤이면 `texts`의 `sha1`을 빈 글로 저장한다. 빈 글은 어떤 내용과도 같지 않다. 그 뒤의 판정은 R327과 같다. 이유 문구와 경고는 「분석을 시작한 뒤 …」로 바꾼다 | `fileTexts.ts`, `runner.ts` | `file_changed` | 2-10 R327 |
| R353 | 끝 상태를 두 번 다 쓰지 못해 끝나지 않은 상태로 남은 실행(R100)은, 도는 실행이 아니어도 취소할 수 있다. 취소하면 「취소」로 쓰고 화면에 알린다 | `AnalysisRunner.cancel` | 데이터베이스가 여전히 쓰기를 거절하면 취소도 실패 | 2-3 R100, R103 |
| R354 | 실행을 시작할 때 작업 폴더가 없으면 `start_check_failed`이고 설명은 「작업 폴더가 없습니다. 지웠거나 옮겼는지 확인하세요.」다. 확인하지 않으면 `spawn`이 없는 프로그램과 같은 `ENOENT`를 낸다 | `runner.ts` | `start_check_failed` | 2-3 R82 |
| R355 | `git status`만 실패하면 읽은 커밋과 브랜치는 그대로 쓰고 `dirty`는 참으로 둔다. 깨끗한지 알 수 없기 때문이다. 임시 worktree를 만드는 git 호출은 취소하면 바로 끝낸다 | `worktree.ts`, `prepareCode.ts` | 해당 없음 | 2-3 R90, R103 |

**남는 위험:**

- R352는 파일 시각에 기댄다. 다음 셋은 알아채지 못한다: 심볼릭 링크가 더 오래된 다른 파일을 가리키게 바뀐 것, 위의 폴더가 통째로 바뀐 것, 시각을 1초나 2초 단위로만 적는 파일 시스템에서 호출을 시작한 바로 그 초에 쓰인 것.
- R351의 모양은 SDK의 타입에서 확인했다(2-3 「계획 중 확인」). 실제 계정에서 `allowed`와 `overageStatus: rejected`가 함께 오는 것은 보지 못했다.
