---
name: stop
description: code-flow-viewer 로컬 서버를 멈춘다.
disable-model-invocation: true
allowed-tools: Bash(${CLAUDE_PLUGIN_ROOT}/bin/cfv:*)
---

!`"${CLAUDE_PLUGIN_ROOT}/bin/cfv" stop || true`

위 출력을 그대로 전한다. 출력에 `stop --force` 명령이 있으면 분석이 진행 중이라는 것을 알리고, 사용자가 그래도 멈추라고 하면 그 명령을 Bash로 한 번 실행하고 결과를 전한다.
