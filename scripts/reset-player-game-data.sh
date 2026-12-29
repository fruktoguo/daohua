#!/usr/bin/env bash
# 角色游戏域重置。只读预演与写事务使用完全相同的名单、流水和设置段。
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
umask 077

usage() {
  cat <<'EOF'
用法: scripts/reset-player-game-data.sh --host <SSH 别名> [--dry-run | --apply]
       [--scope older-than-6h | all] [--exclude <账号> ... | --no-exclusions]

默认只读，选择注册超过 6 小时的真人账号。目标也可由 REMOTE_HOST 指定。
真实执行必须显式指定保护账号（可用 RESET_PROTECTED_ACCOUNT）或明确 --no-exclusions。
先停写并排空刷写、结算和在途交易，脚本不会自动停服。需交互终端、全库备份及校验。
只返还可完整核对的商店功德消费。形象直接保留，解锁支出不再退款。
超过 30 天热账本覆盖期的角色须另行用归档核对，不能以现有流水推定历史全额。
EOF
}

REMOTE_HOST="${REMOTE_HOST:-}"
SCOPE=older-than-6h
MODE=''
EXCLUDE_ACCOUNTS=()
NO_EXCLUSIONS=0
if [[ -n "${RESET_PROTECTED_ACCOUNT:-}" ]]; then EXCLUDE_ACCOUNTS+=("$RESET_PROTECTED_ACCOUNT"); fi
while (( $# )); do
  case "$1" in
    --dry-run|--apply)
      if [[ -n "$MODE" ]]; then printf '不能重复指定执行模式。\n' >&2; exit 2; fi
      MODE="$1"; shift ;;
    --host) REMOTE_HOST="${2:?缺少主机}"; shift 2 ;;
    --scope) SCOPE="${2:?缺少范围}"; shift 2 ;;
    --exclude) EXCLUDE_ACCOUNTS+=("${2:?缺少保护账号}"); shift 2 ;;
    --no-exclusions) NO_EXCLUSIONS=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) printf '未知参数，已中止。\n' >&2; usage >&2; exit 2 ;;
  esac
done
MODE="${MODE:---dry-run}"
if [[ ! "$REMOTE_HOST" =~ ^[A-Za-z0-9_][A-Za-z0-9_.@:-]*$ ||
      ( "$SCOPE" != older-than-6h && "$SCOPE" != all ) ]]; then
  usage >&2
  exit 2
fi
if (( NO_EXCLUSIONS && ${#EXCLUDE_ACCOUNTS[@]} )); then
  printf '已设置保护账号，不能同时指定 --no-exclusions。\n' >&2
  exit 2
fi
if [[ "$MODE" == --apply ]]; then
  if (( ! NO_EXCLUSIONS && ! ${#EXCLUDE_ACCOUNTS[@]} )); then
    printf '请明确 --exclude 或 --no-exclusions，拒绝隐式清空保护名单。\n' >&2
    exit 2
  fi
  if [[ ! -t 0 || ! -t 1 ]] || ! { exec 9<>/dev/tty; } 2>/dev/null; then
    printf '真实重置仅接受控制台交互确认。\n' >&2
    exit 2
  fi
fi

source tools/player-reset/queries.sh
work="$(mktemp -d)"
cleanup() {
  rm -f -- "$work/players.tsv" "$work/sections.tsv"
  rmdir -- "$work"
}
trap cleanup EXIT
dotnet build tools/player-reset/PlayerReset.csproj -c Release --nologo -v:q
printf '目标 %s，范围 %s，模式 %s，排除 %d 个账号。\n' "$REMOTE_HOST" "$SCOPE" "$MODE" "${#EXCLUDE_ACCOUNTS[@]}"

remote() { ssh -o ConnectTimeout=10 -- "$REMOTE_HOST" "$@"; }
DB_ID="$(remote 'sudo docker inspect --type container --format "{{.Id}}" daohua-db' </dev/null)"
[[ "$DB_ID" =~ ^[0-9a-f]{64}$ ]] || { printf '未能固定目标数据库容器。\n' >&2; exit 1; }
reset_psql() {
  remote "sudo docker exec -i $DB_ID psql -U daohua -d daohua -v ON_ERROR_STOP=1 -f - -X -qAt"
}
require_stopped() {
  remote 'set -eu
    running="$(sudo docker ps --format "{{.Names}}")"
    if printf "%s\n" "$running" | grep -Eq "^daohua-(app|compute|persistence-worker)$"; then
      echo "主服、计算节点或持久化服务仍在运行，拒绝清档。" >&2
      exit 1
    fi' </dev/null
  [[ "$(remote 'sudo docker inspect --type container --format "{{.Id}}" daohua-db' </dev/null)" == "$DB_ID" ]] ||
    { printf '数据库容器已变更，请重新预演。\n' >&2; exit 1; }
}
if [[ "$MODE" == --apply ]]; then require_stopped; fi
prepare_player_reset
if [[ ! -s "$work/players.tsv" || "$MODE" == --dry-run ]]; then
  printf '只读核对结束，没有执行写入。\n'
  exit 0
fi
TARGET_COUNT="$(wc -l < "$work/players.tsv")"
printf '即将重置 %s 上已核对的 %d 个角色。确认后先备份与校验，再核对原名单。\n' "$REMOTE_HOST" "$TARGET_COUNT" >&9
printf '输入 CONFIRM_RESET_DATA 确认，其他输入取消: ' >&9
read -r answer <&9 || answer=''
exec 9>&-
[[ "$answer" == CONFIRM_RESET_DATA ]] || { printf '操作已取消。\n'; exit 2; }
require_stopped
backup_log="$(remote 'sudo /opt/daohua/backup.sh' </dev/null)"
dump="$(sed -n 's/^数据库备份完成: //p' <<<"$backup_log")"
[[ "$dump" == /*/hourly/daohua-postgres-hourly-*.dump ]] || { printf '未取得本次备份路径，已中止。\n' >&2; exit 1; }
verify_log="$(remote 'sudo /opt/daohua/verify-backup.sh' </dev/null)"
grep -Fxq "custom dump 校验通过: $dump" <<<"$verify_log" || { printf '未验证本次生成的备份，已中止。\n' >&2; exit 1; }
printf '已核对本次逻辑备份及校验和。\n'
require_stopped

print_player_reset_sql "$TARGET_COUNT" | reset_psql
printf '已提交 %d 名角色的重置、形象保留和功德对账。服务仍保持停写，请核对后恢复 app、compute-node 和 persistence-worker。\n' "$TARGET_COUNT"
