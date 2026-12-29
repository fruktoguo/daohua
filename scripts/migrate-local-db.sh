#!/usr/bin/env bash
# ==============================================================================
# 脚本名称: migrate-local-db.sh
# 主要职责: 对**本地开发数据库**按 platform.schema_version 依次执行 migrations/ 中落后的兼容性迁移脚本。
#
# 硬约束（AGENTS.md §3）:
#   1. 本脚本由本地开发启动链（reset-outdated-players.sh 经 dev.sh）自动调用，也可人工显式执行；
#      服务端启动门禁、verify.sh 与任何运行时装配都**不引用**它；
#   2. 代码中不存在 migration runner，空库启动永远由 PostgresSchema.Sql 直建当前版本；
#   3. migrations/ 目录可整体删除。空库与当前版本不依赖它，旧库缺步骤时中止。
#
# 使用场景:
#   - 本地库停在旧 schema 版本、服务端启动报「PostgreSQL schema 版本不匹配」时，
#     用本脚本就地升级以保留本地账号与存档；不想保留数据则直接重建库（见 --help）。
# ==============================================================================

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

DRY_RUN=0

usage() {
  cat <<'EOF'
用法: scripts/migrate-local-db.sh [--dry-run]

  --dry-run   只打印将要执行的迁移，不改动数据库。

环境变量（默认值对齐本地 compose.yaml）:
  DB_CONTAINER  本地数据库容器名，默认 daohua-local-db
  DB_HOST       本机 psql 回环地址，默认 127.0.0.1，也可为 localhost 或 ::1
  DB_PORT       本机 psql 端口，默认 5432
  DB_USER       数据库角色，默认 daohua
  DB_NAME       数据库名，默认 daohua

不想保留本地数据时的替代做法（会清空本地账号与存档）:
  docker exec daohua-local-db psql -U daohua -d postgres -c 'DROP DATABASE daohua;'
  docker exec daohua-local-db psql -U daohua -d postgres -c 'CREATE DATABASE daohua;'
  之后直接启动服务端，由 PostgresSchema.Sql 直建当前版本。
EOF
}

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) printf '未知参数: %s\n\n' "$arg" >&2; usage >&2; exit 2 ;;
  esac
done

source scripts/local-postgres.sh
bind_local_postgres
read_local_schema
current="$PLATFORM_CURRENT"
required="$PLATFORM_REQUIRED"
printf '当前 schema 版本: %s\n' "$current"

# 先检查完整路径再写入，防止版本断链、同源分叉或不递增的文件把库留在半途。
declare -A step_files=()
shopt -s nullglob
for file in migrations/[0-9][0-9][0-9][0-9]_v*_to_v*.sql; do
  if [[ ! "$file" =~ _v([1-9][0-9]*)_to_v([1-9][0-9]*)\.sql$ ]]; then
    printf '错误: 迁移脚本命名无效 %s。\n' "$file" >&2
    exit 1
  fi
  from="${BASH_REMATCH[1]}"
  to="${BASH_REMATCH[2]}"
  if (( to != from + 1 )) || [[ -n "${step_files[$from]:-}" ]]; then
    printf '错误: 非单步迁移或起始版本分叉 %s。\n' "$file" >&2
    exit 1
  fi
  step_files[$from]="$file"
done
shopt -u nullglob
for ((version=current; version<required; version++)); do
  if [[ -z "${step_files[$version]:-}" ]]; then
    printf '错误: 迁移链缺少 v%s 的下一步，未开始写入。\n' "$version" >&2
    exit 1
  fi
  if (( version == 36 )); then
    printf 'v36 → v37 需要显式离线资产迁移；本地启动链不会自动执行。\n' >&2
    printf '请停止 API/worker/计算节点、备份全库并等待租约过期，再人工执行 migrations/0037_v36_to_v37.sql。\n' >&2
    exit 1
  fi
done

applied=0
roles_ensured=0
while (( current < required )); do
  next_file="${step_files[$current]}"
  next_version=$((current + 1))
  printf '==> 应用 %s（v%s → v%s）\n' "${next_file##*/}" "$current" "$next_version"
  if [[ "$DRY_RUN" == "1" ]]; then
    printf '    （--dry-run：未执行）\n'
  else
    # 迁移脚本可能引用生产权限组（如 OWNER TO daohua_bootstrap、GRANT TO daohua_api，
    # 真源 deploy/postgres-local-roles.sql）；本地库默认仅超级用户 daohua，首次实际
    # 执行迁移前幂等补齐五个 NOLOGIN 权限组，使迁移文件与生产执行口径保持一致。
    if [[ "$roles_ensured" == "0" ]]; then
      run_psql <<'EOSQL'
DO $roles$
DECLARE role_name text;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['daohua_bootstrap','daohua_api','daohua_worker','daohua_archive','daohua_metrics'] LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION', role_name);
        END IF;
    END LOOP;
END
$roles$;
EOSQL
      roles_ensured=1
    fi
    if [[ "$next_file" == "migrations/0095_v94_to_v95.sql" ||
          "$next_file" == "migrations/0098_v97_to_v98.sql" ||
          "$next_file" == "migrations/0103_v102_to_v103.sql" ||
          "$next_file" == "migrations/0110_v109_to_v110.sql" ||
          "$next_file" == "migrations/0111_v110_to_v111.sql" ]]; then
      # 双极、法宝持续态、装备标识与战内被动可能在 Brotli 分段内；同一事务转换载荷、提交头和标签，不可只跑 SQL。
      if (( use_container )); then
        DB_CONTAINER="$DB_CONTAINER" DB_USER="$DB_USER" DB_NAME="$DB_NAME" node "${next_file%.sql}.mjs"
      else
        DB_CONTAINER='' DB_USER="$DB_USER" DB_NAME="$DB_NAME" DB_HOST="$DB_HOST" DB_PORT="$DB_PORT" \
          PGPASSWORD="$DB_PASSWORD" node "${next_file%.sql}.mjs"
      fi
    else
      run_psql < "$next_file"
    fi
  fi
  current="$next_version"
  applied=$((applied + 1))
done

if (( DRY_RUN )); then
  printf '预演结束，预计 schema 版本: %s（未写入）\n' "$current"
else
  actual="$(psql_scalar 'SELECT max(version) FROM platform.schema_version;')"
  if [[ "$actual" != "$current" ]]; then
    printf '错误: 原数据库复查版本为 v%s，预期 v%s，拒绝确认迁移成功。\n' "$actual" "$current" >&2
    exit 1
  fi
fi

if (( DRY_RUN == 0 && applied == 0 )); then
  printf '本地库已是 migrations/ 覆盖到的最新版本，无需迁移。\n'
elif (( DRY_RUN == 0 )); then
  printf '迁移完成，当前 schema 版本: %s\n' "$current"
fi

if [[ "$DRY_RUN" == 0 ]]; then
  printf '版本对账通过：本地库 v%s = 代码要求 v%s。\n' "$current" "$required"
fi
