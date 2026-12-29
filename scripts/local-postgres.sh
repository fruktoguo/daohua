#!/usr/bin/env bash
# 供本地迁移、版本探测与坊市播种共用。固定本次调用链的连接目标，
# 避免确认后容器退出或同名重建，后续写入意外转向另一份数据库。
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-5432}"
DB_NAME="${DB_NAME:-daohua}"
DB_USER="${DB_USER:-daohua}"
DB_PASSWORD="${DB_PASSWORD:-daohua-local-dev}"
DB_CONTAINER="${DB_CONTAINER-daohua-local-db}"

case "$DB_HOST" in
  127.0.0.1|localhost|::1) ;;
  *) printf '错误: 仅允许本地回环 DB_HOST。\n' >&2; exit 1 ;;
esac
# psql 会把连接 URI 和键值串当成连接参数，覆盖命令行指定的主机。
if [[ "$DB_NAME" == *=* || "$DB_NAME" == *://* ]]; then
  printf '错误: DB_NAME 只接受库名。\n' >&2
  exit 1
fi
unset PGHOSTADDR PGSERVICE

if command -v docker >/dev/null 2>&1; then
  endpoint="${DOCKER_HOST:-}"
  if [[ -z "$endpoint" || -n "${DOCKER_CONTEXT:-}" ]]; then
    endpoint="$(docker context inspect --format '{{.Endpoints.docker.Host}}')" || exit 1
  fi
  case "$endpoint" in
    npipe:////./pipe/*|unix://*) ;;
    *) printf '错误: 本地数据库操作拒绝远程 Docker 上下文。\n' >&2; exit 1 ;;
  esac
fi

# dev.sh 可以先启动本地容器，再将唯一目标传给探测、迁移和补种子进程。
bind_local_postgres() {
  local container_id
  if [[ -z "${DAOHUA_LOCAL_PG_TARGET:-}" ]]; then
    DAOHUA_LOCAL_PG_TARGET=psql
    if [[ -n "$DB_CONTAINER" ]] && command -v docker >/dev/null 2>&1 &&
        container_id="$(docker inspect --type container --format '{{if .State.Running}}{{.Id}}{{end}}' -- "$DB_CONTAINER" 2>/dev/null)" &&
        [[ -n "$container_id" ]]; then
      DAOHUA_LOCAL_PG_TARGET="${container_id%$'\r'}"
    elif [[ -n "$DB_CONTAINER" && "$DB_CONTAINER" != daohua-local-db ]]; then
      printf '错误: 指定的本地数据库容器未运行，拒绝改连其他数据库。\n' >&2
      exit 1
    fi
    export DAOHUA_LOCAL_PG_TARGET
  fi
  if [[ "$DAOHUA_LOCAL_PG_TARGET" == psql ]]; then
    if ! command -v psql >/dev/null 2>&1; then
      printf '错误: 未找到本地 PostgreSQL 容器 %s 或 psql。\n' "$DB_CONTAINER" >&2
      exit 1
    fi
    use_container=0
  elif [[ "$DAOHUA_LOCAL_PG_TARGET" =~ ^[0-9a-f]{64}$ ]]; then
    use_container=1
    DB_CONTAINER="$DAOHUA_LOCAL_PG_TARGET"
  else
    printf '错误: 本地数据库目标无效。\n' >&2
    exit 1
  fi
}

run_psql() {
  if (( use_container )); then
    docker exec -i "$DB_CONTAINER" psql -X -q -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"
  else
    PGPASSWORD="$DB_PASSWORD" psql -X -q -h "$DB_HOST" -p "$DB_PORT" -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"
  fi
}

psql_scalar() {
  run_psql -At -c "$1"
}

# PostgreSQL 会提前解析 CASE 的所有表。空库用 psql 在同一会话分支，避免先引用不存在的表。
read_local_schema() {
  local probe
  SECTION_SCHEMA_VERSION="$(sed -n 's/.*public const int CurrentSchemaVersion = \([0-9][0-9]*\).*/\1/p' src/Domain/Persistence/SectionCodec.cs)"
  PLATFORM_REQUIRED="$(sed -n 's/.*public const int Version = \([0-9][0-9]*\).*/\1/p' src/Server/Clean/PostgresSchema.cs)"
  if [[ ! "$SECTION_SCHEMA_VERSION" =~ ^[1-9][0-9]*$ || ! "$PLATFORM_REQUIRED" =~ ^[1-9][0-9]*$ ]]; then
    printf '错误: 无法确定代码要求的存档与平台版本。\n' >&2
    exit 1
  fi
  STALE_TABLES="SELECT player_id, schema_version FROM game.player_state_heads WHERE schema_version <> $SECTION_SCHEMA_VERSION
    UNION ALL
    SELECT player_id, schema_version FROM game.player_state_sections WHERE schema_version <> $SECTION_SCHEMA_VERSION
    UNION ALL
    SELECT player_id, schema_version FROM platform.section_flush_queue WHERE schema_version <> $SECTION_SCHEMA_VERSION"
  probe="$(run_psql -At <<SQL
SELECT to_regclass('platform.schema_version') IS NOT NULL AS versioned,
       coalesce(to_regclass('game.player_state_heads'), to_regclass('game.player_state_sections'),
                to_regclass('platform.section_flush_queue'), to_regclass('identity.players'),
                to_regclass('market.orders')) IS NOT NULL AS initialized
\\gset
\\if :versioned
  SELECT (SELECT max(version) FROM platform.schema_version),
         count(*), coalesce(max(latest), 0),
         coalesce(string_agg(player_id::text, ',' ORDER BY player_id), '')
    FROM (SELECT player_id, max(schema_version) AS latest FROM ($STALE_TABLES) versions GROUP BY player_id) stale;
\\elif :initialized
  SELECT 'partial';
\\else
  SELECT 'empty';
\\endif
SQL
)" || { printf '错误: 存档版本探测失败，已中止。\n' >&2; exit 1; }
  if [[ "$probe" == empty ]]; then
    printf '本地库尚未初始化，由服务端直建。\n'
    exit 0
  fi
  if [[ ! "$probe" =~ ^([1-9][0-9]*)\|([0-9]+)\|([0-9]+)\|([0-9a-f,-]*)$ ]]; then
    printf '错误: 存档表与版本记录不完整，已中止。\n' >&2
    exit 1
  fi
  PLATFORM_CURRENT="${BASH_REMATCH[1]}"
  STALE_COUNT="${BASH_REMATCH[2]}"
  STALE_PLAYER_IDS="${BASH_REMATCH[4]}"
  if (( PLATFORM_CURRENT > PLATFORM_REQUIRED || BASH_REMATCH[3] > SECTION_SCHEMA_VERSION )); then
    printf '错误: 库或玩家存档版本高于代码要求，拒绝降级和重置。\n' >&2
    exit 1
  fi
}
