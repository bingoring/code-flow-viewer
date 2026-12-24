---
name: open
description: code-flow-viewer 화면을 연다. 로컬 서버가 꺼져 있으면 띄운다.
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/cfv:*)
---

!`"${CLAUDE_PLUGIN_ROOT}/bin/cfv" open || true`

위 출력이 `code-flow-viewer 화면:`으로 시작하면 그 주소를 사용자에게 링크로 보여 주고, 링크는 10분 동안 한 번만 열 수 있다고 덧붙인다. 그 아래 줄에 안내가 있으면 그대로 전한다. 출력이 `code-flow-viewer 오류:`로 시작하거나 다른 내용이면 출력을 그대로 전한다. 다른 명령은 실행하지 않는다.
