# code-flow-viewer

AI가 작성하거나 고친 코드를 사람이 이해할 수 있도록, 기능의 실행 흐름과 Claude Code의 디버깅 과정을 함께 시각화한다. 형태는 Claude Code 플러그인과, 플러그인이 띄우는 로컬 서버의 웹 화면이다(설계: `docs/waypoint/prd.md`).

## 공개 레포 규칙

- 이 레포는 공개 레포다. 문서, 예시, 테스트 데이터에 회사 내부 코드 정보(사내 레포 이름, 파일 경로, 큐 이름, 서버 주소 등)를 적지 않는다. 예시가 필요하면 공개 오픈소스 프로젝트나 직접 만든 예제 코드를 쓴다.

## Waypoint

- 이 레포는 waypoint 플러그인(`waypoint@waypoint`)으로 개발을 진행한다. 문서는 `docs/waypoint/`, 현황은 `docs/waypoint/STATUS.md`에 있다.
- 세션 시작 때 `<waypoint>` 블록(핵심 규칙)이 주입되지 않았다면, 플러그인이 설치되지 않았거나 세션을 이 레포 밖에서 시작한 것이다. 레포 밖에서 시작했다면 이 레포 루트에서 새 세션을 열자고 안내한다. 설치되지 않았다면 작업 전에 오너에게 `claude plugin marketplace add bingoring/waypoint`와 `claude plugin install waypoint@waypoint`를 안내한다.
- STATUS.md와 DECISIONS.md는 메인 체크아웃(`<waypoint>` 블록에 적힌 경로)에서 기본 브랜치로 바로 커밋하고 push한다. 스테이지 문서·Build Spec·리뷰 문서는 작업 브랜치에 싣는다. 스테이지 작업은 worktree의 작업 브랜치에서 하고, 메인 체크아웃은 늘 기본 브랜치에 둔다.
- 커밋 메시지에 `Co-Authored-By`, `Generated with Claude Code` 같은 공동작업 트레일러를 넣지 않는다. 새로 클론했다면 `git config core.hooksPath .githooks`를 한 번 실행한다.
- 보드를 쓰는 레포에는 `board-setup.sh`가 이 블록 끝에 Project 주소를 적은 보드 줄을 더한다. 그 줄이 있으면 STATUS를 기본 브랜치에 push할 때 GitHub Project 보드와 스테이지 이슈가 STATUS에 맞춰진다.
- 검토 대기 상한: 3 (데스크톱 앱의 중재자 세션 `waypoint:mediator`는 검토를 기다리는 스테이지가 이 수 이상이면 새 작업을 시작하지 않는다)
- 보드: https://github.com/users/bingoring/projects/11
