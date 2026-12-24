#!/usr/bin/env bash
# 在发布成功后运行一次。远端按时间窗只读汇总，不传回玩家信息、凭据或原始日志。
set -euo pipefail
host=${1:-yuohira}
odin=${2:-}
[[ $host =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*$ ]] || exit 2
[[ -z $odin || $odin =~ ^[A-Za-z0-9_][A-Za-z0-9._-]*$ ]] || exit 2
result=0
ssh -T -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 "$host" 'bash -se' <<'REMOTE' || result=$?
set -euo pipefail
services=(daohua-app daohua-compute daohua-db)
state() {
  sudo -n docker inspect --format '{{.Id}} {{.RestartCount}} {{.State.Health.Status}}' "${services[@]}"
}
initial=$(state)
start=$(date +%s)
previous=$start
issues=0
printf '观察起点 UTC %s\n' "$(date -u -d "@$start" +%FT%TZ)"
for ((i=0; i<=10; i++)); do
  delay=$((start + 30*i - $(date +%s)))
  if ((delay>0)); then sleep "$delay"; fi
  now=$(date +%s)
  current=$(state)
  if [[ $current != "$initial" ]] || grep -qv ' healthy$' <<<"$current"; then
    echo '异常：容器替换、重启或健康检查未通过'; issues=1
  fi
  for url in http://127.0.0.1:15128/readyz https://daohua.yuohira.com/healthz; do
    if ! curl -fs --max-time 5 "$url" | grep -Eq '"status"[[:space:]]*:[[:space:]]*"(ready|ok)"'; then
      echo "异常：$url 未通过"; issues=1
    fi
  done
  if ((i==0)); then continue; fi
  printf '已观察 %ss\n' "$((now-start))"
  for name in "${services[@]}"; do
    # 滚动窗口相接。最后重读完整窗口，避免日志延迟写入形成盲区；不累计重复计数。
    if ((i==10)); then previous=$start; fi
    stats=$(sudo -n docker logs --since "$previous" --until "$now" "$name" 2>&1 | awk '
      { s=tolower($0) }
      s ~ /(^|[[:space:]])(fail|crit|fatal|panic|error|critical):|[[:alnum:]_.]+exception([: (]|$)|unhandled exception|out of memory/ { errors++ }
      s ~ /(^|[[:space:]])warn(ing)?:/ { warnings++ }
      END { print NR, errors+0, warnings+0 }') || { echo "无法读取 $name 日志"; exit 2; }
    read -r lines errors warnings <<<"$stats"
    printf '%s 行=%d 错误候选=%d 告警=%d\n' "$name" "$lines" "$errors" "$warnings"
    if ((errors+warnings>0)); then issues=1; fi
  done
  previous=$now
done
printf '观察终点 UTC %s（末轮为全窗汇总）\n' "$(date -u -d "@$now" +%FT%TZ)"
((now-start>=300)) || exit 2
exit "$issues"
REMOTE
if [[ -n $odin ]]; then
  if ! ssh -n -o BatchMode=yes -o ConnectTimeout=10 "$odin" 'curl -fs --max-time 5 http://127.0.0.1:8090/healthz' |
    node -e 'const h=JSON.parse(require("fs").readFileSync(0,"utf8"));process.exit(h.status==="ok" && h.upstreamConnected===true ? 0 : 1)' 2>/dev/null; then
    echo '异常：Odin 健康检查失败或未接入主服'
    exit 2
  fi
  echo 'Odin 已接入主服'
fi
exit "$result"
