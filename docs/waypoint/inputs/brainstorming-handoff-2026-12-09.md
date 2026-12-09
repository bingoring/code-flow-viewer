# 브레인스토밍 인계 (2026-12-09)

첫 브레인스토밍은 이 레포 밖에서 시작한 세션에서 진행했다. 이 문서는 그 내용을 이 레포 루트에서 여는 새 세션으로 넘기기 위해 쓴다. 결정의 원본은 [DECISIONS.md](../DECISIONS.md)이고, 이 문서에는 거기에 없는 맥락만 적는다.

## 1. 오너가 말한 목적

- 요즘은 AI가 작성한 코드만으로 서비스가 돌아가기 때문에, 사람은 코드 분석이나 디버깅 과정을 눈으로 볼 수 없다.
- 예를 들어 회사 서비스에서 채팅 버그가 생겼을 때 Claude Code에게 고치게 하면 고쳐 준다. 하지만 어떤 과정을 거쳐 디버깅했고 그 기능이 구체적으로 어떻게 동작하는지 모르는 채로 작업이 끝난다. 오너는 모든 것을 이해한 상태로 작업이 끝나는 것과 큰 차이가 있다고 본다. 이런 기초 지식이 있어야 질문의 수준도 올라간다.
- 신입 사원이 백엔드 코드를 무작정 읽는 대신, 기능별로 시작부터 끝까지 시각화된 자료를 따라가며 세부 내용을 하나씩 보면 훨씬 빨리 이해할 수 있다.
- 원하는 구조: 코드의 실행 흐름과 진행도, 세부 코드, 그 코드의 실행을 모두 들여다볼 수 있어야 한다.
- 이미 정해진 형태: 데스크톱 앱이고, 우선은 Claude Code를 기반으로 동작한다.

AI는 사용자를 두 부류로 정리했고 오너는 고치지 않았다. 첫째는 AI에게 디버깅을 맡기면서 과정과 동작을 이해하려는 개발자이고, 둘째는 기능 단위로 코드베이스를 익히는 신입 사원이다.

## 2. AI가 제안했지만 오너가 아직 답하지 않은 것

앱이 보여 주는 내용을 다음과 같이 정리해 오너에게 보였고, 오너는 다음 질문(첫 사용 상황)에만 답했다. 새 세션에서 확인받는다.

- **데이터 단위:** 기본 단위는 기능 흐름이다. 흐름은 여러 단계로 이루어지고, 각 단계는 실제 레포의 파일, 함수, 줄 번호를 가리킨다. 메시지 큐 전송, HTTP 호출, 소켓 이벤트처럼 다른 레포로 넘어가는 지점도 하나의 단계로 표시한다.
- **확인할 수 없는 단계 표시:** AI가 그린 흐름이 틀리면 신입에게는 흐름도가 없을 때보다 해롭다. 앱이 각 단계의 파일과 줄을 직접 열어서 확인하고, 확인하지 못한 단계에는 「확인 안 됨」을 표시한다.
- **기준 커밋 기록:** 흐름마다 기준 커밋을 기록해서, 코드가 바뀌어 흐름도가 현재 코드와 달라지면 알려 준다.
- **실시간 진행 표시:** 세션 기록은 Claude가 일하는 동안 계속 추가되므로, 앱은 Claude가 지금 어느 단계를 보고 있는지 실시간으로 표시할 수 있다. 오너가 말한 「진행도」를 AI는 이렇게 해석했다.

## 3. 조사 결과 (2026-12-09 조회)

기존 도구는 두 부류로 나뉘고, 둘을 연결하는 도구는 찾지 못했다. 이 연결이 이 앱의 차별점이다.

1. **세션 기록 시각화:** Claude가 무엇을 했는지는 보여 주지만, 그 작업이 기능 흐름의 어느 단계에 해당하는지는 보여 주지 않는다.
   - [claude-devtools](https://github.com/matt1398/claude-devtools): `~/.claude/`의 기록으로 파일 읽기, 수정 diff, 도구 호출, 서브에이전트 트리를 타임라인으로 보여 주는 데스크톱 앱이다.
   - [Zoetrope](https://alphasignal.ai/news/zoetrope-turns-chaotic-claude-code-sessions-into-live-flow-graphs): 세션을 실시간 흐름 그래프로 그린다.
   - [Claude Session Visualizer](https://awesome.ecosyste.ms/projects/github.com%2Fanaypaul%2Fclaude-session-visualizer), [Apache SkyWalking AI Sessionizer](https://skywalking.apache.org/blog/2026-09-03-ai-sessionizer-first-look/), [Coding Agent Visualizer](https://everettjf.github.io/coding-agent-visualizer/), [mdemirhan/codetrail](https://github.com/mdemirhan/codetrail)
2. **코드베이스 지도·위키:** 코드 구조를 다이어그램과 소스 링크로 보여 주지만, 특정 디버깅 세션과는 연결하지 않는다.
   - DeepWiki([소개 글](https://ssojet.com/blog/ai-codebase-understanding-tools)), [CodeWiki 논문](https://arxiv.org/html/2510.24428v5), [braedonsaunders/codeflow](https://github.com/braedonsaunders/codeflow), [PocketFlow-Tutorial-Codebase-Knowledge](https://github.com/The-Pocket/PocketFlow-Tutorial-Codebase-Knowledge), [trailhq/Trail-Code](https://github.com/trailhq/Trail-Code), [mohamed-abdelsattar92/codetrail](https://github.com/mohamed-abdelsattar92/codetrail)

세션 기록의 형식은 오너의 로컬 세션 파일 하나를 직접 열어 확인했다(확인 수준: 직접 확인). `~/.claude/projects/<작업 폴더 경로>/<세션 id>.jsonl`에 한 줄마다 JSON 하나가 있고, `type`은 `user`, `assistant`, `attachment`, `system` 등이다. `assistant` 메시지의 `content` 안에 `tool_use` 블록(실행한 명령, 읽은 파일, 수정 내역)이 들어 있다.

## 4. 첫 시험 대상

- 오너 회사의 백엔드(Node.js·TypeScript, 여러 레포로 나뉨)를 첫 시험 대상으로 생각하고 있다. 예를 들어 채팅 기능은 소켓 서버가 메시지 큐로 작업을 보내고, 다른 레포의 워커가 그 작업을 처리한다. 레포 하나만 분석하면 흐름이 중간에서 끊긴다.
- 이 레포는 공개 레포이므로 그 코드베이스의 위치와 내부 정보는 여기에 적지 않는다. 필요하면 오너에게 묻는다.

## 5. 다음에 할 일

브레인스토밍(`superpowers:brainstorming`)을 이어 간다. 무엇을 보여 줄지(A+B)와 첫 사용 상황(디버깅 세션)은 정해졌다. 남은 질문을, 답에 따라 만들 것이 크게 바뀌는 순서로 적는다.

1. **흐름 데이터를 누가 언제 만드는가.**
   - (가) 앱이 Claude Code를 헤드리스(Agent SDK나 `claude -p`)로 불러 세션 기록과 코드를 분석하고 흐름 데이터를 만든다.
   - (나) 오너가 평소 쓰는 Claude Code 세션 안에서 스킬이나 MCP 서버가 흐름 데이터를 파일로 쓰고, 앱은 그 파일과 세션 기록을 읽어 보여 주기만 한다.
2. **작업 중 실시간 갱신과 세션이 끝난 뒤 정리 중 무엇을 먼저 하는가.** 2절의 실시간 진행 표시 제안과 함께 확인한다.
3. **화면 구성.** 오너가 직접 볼 화면이므로, 질문하기 전에 시각 보조 도구(브라우저 목업)를 먼저 제안한다.
4. **성공 기준과 실패로 여길 것(anti-goal).** 아직 묻지 않았다.
5. **데스크톱 기술(Electron, Tauri 등).** 오너는 결과 중심으로 말하고 구현 방식을 맡기는 편이므로, AI가 정하고 이유를 한 줄로 알린다.

그다음에는 구현 방식들을 따로 제시해 오너가 고르게 하고, 설계 문서를 쓰고, 빌더 점검을 거친 뒤 `superpowers:writing-plans`로 넘어간다. 시작할 waypoint 스테이지는 `waypoint:start`로 오너와 정한다. AI는 브레인스토밍 결과를 1-1 Context Synthesis 스테이지 문서로 정리하는 방안을 제안할 생각이다.
