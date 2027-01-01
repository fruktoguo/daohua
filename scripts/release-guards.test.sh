#!/usr/bin/env bash
# 只在临时目录执行脚本副本；清空发布环境，远端、构建、数据库命令全部由桩接管。
set -Eeuo pipefail

if [[ ${1:-} == --case ]]; then
  cd "$2"
  export DEPLOY_DIR="$PWD" BACKUP_LOCK_FILE="$PWD/lock" DB_BOOTSTRAP_USER=test DB_BOOTSTRAP_PASSWORD=test
  export SMOKE_COOKIE=test
  if [[ -n $4 ]]; then export SMOKE_MODULE_DECLARATION="$4"; fi
  printf -v digest '%064d' 1
  git() { echo '{}'; }
  mktemp() { command mktemp -d "$PWD/tmp.XXXXXX"; }
  ssh() {
    if [[ $* == *hot_ready* ]]; then echo hot_ready=0; else exit 42; fi
  }
  scp() { exit 99; }
  node() {
    case "$*" in
      -p*) echo '1.0.0' ;;
      *'--format shell')
        echo "PLAN_DEPLOY_STRATEGY=$strategy PLAN_SMOKE_LEVEL=full"
        echo 'PLAN_NEED_ODIN=0 PLAN_NEED_HD_PACK=0 PLAN_NEED_CADDY=0 PLAN_NEED_BACKUP=1 PLAN_VERIFY_CMD="exit 42"' ;;
    esac
  }
  flock() { :; }
  sleep() { :; }
  tar() { touch "$4/backup_manifest"; }
  docker() {
    case "$*" in
      info|*'pg_restore --list'*|*'chown -R'*|rm*) return 0 ;;
      *'SHOW archive_mode'*) echo off; return 0 ;;
      compose*) echo test; return 0 ;;
      *'pg_verifybackup'*) step=manifest ;;
      'run -d'*) step=start ;;
      *pg_isready*) step=ready ;;
      *psql*) step=sql ;;
      *) exit 99 ;;
    esac
    echo "$step" >> calls
    [[ "$step" != "$fail" ]]
  }
  strategy=container
  case ${6:-} in
    web-hot) strategy=web-hot ;;
    skip-negative) export SMOKE_EXPECT_PRIVATE=0 ;;
  esac
  case $3 in
    deploy) source scripts/deploy-prod.sh --image "app@sha256:$digest" --compute-image "compute@sha256:$digest" --smoke-level "$5" ;;
    release) source scripts/release-prod.sh --smoke-level "$5" ;;
    backup) export VERIFY_BASE_BACKUP="$4" VERIFY_BACKUP_ISOLATED_RESTORE="$5"; fail=$6; source deploy/verify-backup.sh ;;
  esac
  exit 0
fi

cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work"/{scripts,deploy,src/Server/Clean,src/Domain/Persistence,backups/{base,hourly}}
cp scripts/{release,deploy}-prod.sh "$work/scripts/"
cp deploy/{backup-checks,verify-backup}.sh "$work/deploy/"
cp src/Server/Clean/PostgresSchema.cs "$work/src/Server/Clean/"
cp src/Domain/Persistence/SectionCodec.cs "$work/src/Domain/Persistence/"
echo 'release_sources() { main_revision=test yuo_revision=test private_revision=test; }' > "$work/deploy/release-source.sh"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
for file in "hourly/daohua-postgres-hourly-$stamp.dump" "base/daohua-postgres-base-$stamp.tar.gz"; do
  (cd "$work/backups/${file%/*}"; echo test > "${file##*/}"; sha256sum "${file##*/}" > "${file##*/}.sha256")
done

# 42 是发布入口越过预检后遇到的第一个哨兵，绝不执行构建或远端变更。
check() {
  local expected=$1 rc=0
  shift
  : > "$work/calls"
  env -i PATH="$PATH" bash scripts/release-guards.test.sh --case "$work" "$@" > "$work/log" 2>&1 || rc=$?
  if [[ $rc != "$expected" ]]; then cat "$work/log" >&2; echo "$*: 期望 $expected，实际 $rc" >&2; exit 1; fi
}
for entry in release deploy; do
  for level in full public; do
    check 1 "$entry" '' "$level"
    grep -q SMOKE_MODULE_DECLARATION "$work/log"
    check 42 "$entry" test "$level"
  done
  check 1 "$entry" '  ' 1 skip-negative
  grep -q SMOKE_MODULE_DECLARATION "$work/log"
  check 42 "$entry" '' light
  check 42 "$entry" '' none
done
check 42 release '' full web-hot
check 0 backup 0 0 ''
[[ ! -s "$work/calls" ]]
check 0 backup 1 0 ''
[[ $(cat "$work/calls") == manifest ]]
for base in 0 1; do
  check 0 backup "$base" 1 ''
  [[ $(cat "$work/calls") == $'manifest\nstart\nready\nsql' ]]
done
for step in manifest ready sql; do
  check 1 backup 0 1 "$step"
  grep -qx "$step" "$work/calls"
done
echo '两层发布预检、备份开关组合及隔离恢复失败阻断通过。'
