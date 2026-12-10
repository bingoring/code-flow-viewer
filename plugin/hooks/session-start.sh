#!/bin/sh
# SessionStart hook (R36): records the session start in the data folder's inbox.
# Never prints anything and always exits 0; stdout would join the session context.
exec >/dev/null 2>&1

main() {
  data="$HOME/.code-flow-viewer"
  [ -f "$data/workspaces" ] && [ -d "$data/inbox" ] || return 0
  command -v jq >/dev/null || return 0
  command -v git >/dev/null || return 0

  input=$(cat) || return 0
  hook_input=$(printf '%s' "$input" | jq -c 'select(type == "object" and ((.session_id | type) == "string") and (.session_id != ""))') || return 0
  [ -n "$hook_input" ] || return 0

  cwd=${CLAUDE_PROJECT_DIR:-$PWD}
  [ -n "$cwd" ] || return 0

  ws=
  while IFS= read -r w || [ -n "$w" ]; do
    [ -n "$w" ] || continue
    case "$cwd" in
      "$w"|"$w"/*) ws=$w; break ;;
    esac
  done < "$data/workspaces"
  [ -n "$ws" ] || return 0

  esc() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
  # grep is line based, so a newline needs its own check
  has_ctrl() {
    case "$1" in *'
'*) return 0 ;; esac
    printf '%s' "$1" | LC_ALL=C grep -q '[[:cntrl:]]'
  }

  repos=
  for r in "$ws" "$ws"/*; do
    [ -e "$r/.git" ] || continue
    has_ctrl "$r" && continue
    head=$(GIT_OPTIONAL_LOCKS=0 git -C "$r" rev-parse HEAD 2>/dev/null) || continue
    [ -n "$head" ] || continue
    branch=$(GIT_OPTIONAL_LOCKS=0 git -C "$r" symbolic-ref --short -q HEAD 2>/dev/null) || branch=
    has_ctrl "$branch" && branch=
    item="{\"path\":\"$(esc "$r")\",\"head\":\"$head\",\"branch\":\"$(esc "$branch")\"}"
    if [ -n "$repos" ]; then repos="$repos,$item"; else repos=$item; fi
  done

  if has_ctrl "$ws" || has_ctrl "$cwd"; then return 0; fi
  name="session-start-$(date +%s)-$$"
  at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  printf '{"v":1,"type":"session-start","at":"%s","workspace":"%s","cwd":"%s","hookInput":%s,"repos":[%s]}\n' \
    "$at" "$(esc "$ws")" "$(esc "$cwd")" "$hook_input" "$repos" > "$data/inbox/.$name.tmp" || return 0
  mv "$data/inbox/.$name.tmp" "$data/inbox/$name.json" || rm -f "$data/inbox/.$name.tmp"
}

main
exit 0
