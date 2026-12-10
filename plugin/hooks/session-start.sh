#!/bin/sh
# SessionStart hook (R36): records the session start in the data folder's inbox.
# Never prints anything and always exits 0; stdout would join the session context.
exec >/dev/null 2>&1

main() {
  # W7: read all of stdin first, so the writer never sees a closed pipe whatever happens next
  input=$(cat) || return 0

  data="$HOME/.code-flow-viewer"
  [ -f "$data/workspaces" ] && [ -d "$data/inbox" ] || return 0
  command -v git >/dev/null || return 0

  # trim surrounding whitespace; anything else invalid is left to the server (R35)
  while :; do case "$input" in [[:space:]]*) input=${input#?} ;; *) break ;; esac; done
  while :; do case "$input" in *[[:space:]]) input=${input%?} ;; *) break ;; esac; done
  case "$input" in
    '{'*'}') ;;
    *) return 0 ;;
  esac

  cwd=${CLAUDE_PROJECT_DIR:-$PWD}
  [ -n "$cwd" ] || return 0

  ws=
  while IFS= read -r w || [ -n "$w" ]; do
    w=${w%"$(printf '\r')"}
    while :; do case "$w" in ?*/) w=${w%/} ;; *) break ;; esac; done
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

  # no inherited repo selection; do not walk above the repo's parent folder
  git_in() {
    repo=$1; ceil=$2; shift 2
    env -u GIT_DIR -u GIT_WORK_TREE GIT_OPTIONAL_LOCKS=0 GIT_CEILING_DIRECTORIES="$ceil" git -C "$repo" "$@" 2>/dev/null
  }

  repos=
  for r in "$ws" "$ws"/*; do
    [ -e "$r/.git" ] || continue
    has_ctrl "$r" && continue
    parent=${r%/*}
    [ -n "$parent" ] || parent=/
    head=$(git_in "$r" "$parent" rev-parse HEAD) || continue
    [ -n "$head" ] || continue
    branch=$(git_in "$r" "$parent" symbolic-ref --short -q HEAD) || branch=
    has_ctrl "$branch" && branch=
    item="{\"path\":\"$(esc "$r")\",\"head\":\"$head\",\"branch\":\"$(esc "$branch")\"}"
    if [ -n "$repos" ]; then repos="$repos,$item"; else repos=$item; fi
  done

  if has_ctrl "$ws" || has_ctrl "$cwd"; then return 0; fi
  name="session-start-$(date +%s)-$$"
  at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  printf '{"v":1,"type":"session-start","at":"%s","workspace":"%s","cwd":"%s","hookInput":%s,"repos":[%s]}\n' \
    "$at" "$(esc "$ws")" "$(esc "$cwd")" "$input" "$repos" > "$data/inbox/.$name.tmp" || return 0
  mv "$data/inbox/.$name.tmp" "$data/inbox/$name.json" || rm -f "$data/inbox/.$name.tmp"
}

main
exit 0
