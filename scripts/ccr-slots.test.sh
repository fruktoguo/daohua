#!/usr/bin/env bash
# 替身只记录写入意图，不接触 Docker、SSH 或真实仓库。
set -Eeuo pipefail
source "$(dirname "$0")/ccr-slots.sh"
IMAGE_REPOSITORY=app COMPUTE_REPOSITORY=compute RELEASE_TAG=v1
log=$(mktemp)
trap 'rm -f "$log"' EXIT
printf -v rev '%040d' 1
printf -v old 'sha256:%064d' 1
printf -v new 'sha256:%064d' 2
ssh() {
  printf 'app@%s true:healthy %s\ncompute@%s true:healthy %s\n' "$live" "$rev" "$live" "$rev"
}
docker() {
  case "$1 $2" in
    'image inspect') echo "$new" ;;
    'buildx imagetools')
      if [[ $3 == create ]]; then
        [[ $6 == *:rollback && $7 == "${6%:*}@$old" ]] || return 1
        echo "$6" >> "$log"
      else
        local digest=$new
        if [[ $4 == *:rollback ]]; then digest=$old; fi
        if [[ $4 == "$bad" ]]; then digest=invalid; fi
        printf '{"digest":"%s"}\n' "$digest"
      fi ;;
    'push '*) echo "$2" >> "$log"; [[ $2 != "$fail" ]] ;;
    *) return 1 ;;
  esac
}
live=$old bad= fail=
ccr_publish_pair
[[ $(head -2 "$log") == $'app:rollback\ncompute:rollback' && $(tail -n +3 "$log" | sort) == $'app:prod\ncompute:prod' ]]
: > "$log"
bad=compute:rollback
if ccr_publish_pair 2>/dev/null || grep -q ':prod' "$log"; then exit 1; fi
bad= fail=app:prod
if ccr_publish_pair; then exit 1; fi
: > "$log"
live=$new fail= bad=compute:prod
if ccr_publish_pair 2>/dev/null || grep -q ':rollback' "$log"; then exit 1; fi
echo '双槽顺序、失败阻断、重试保护和摘要校验通过。'
