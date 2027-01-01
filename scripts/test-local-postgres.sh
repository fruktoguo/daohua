#!/usr/bin/env bash
# 独立验证开发脚本，仅使用无网络、无宿主挂载的临时 PostgreSQL。与运行时和空库初始化解耦。
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
unset DAOHUA_LOCAL_PG_TARGET
export DB_HOST=127.0.0.1 DB_NAME=localcheck DB_USER=localcheck
source scripts/local-postgres.sh
temp_root="$(cd "${TMPDIR:-/tmp}" && pwd -P)"
temp="$(mktemp -d "$temp_root/daohua-local-check.XXXXXXXX")"
container=''
cleanup() {
  if [[ "$container" =~ ^[0-9a-f]{64}$ ]]; then
    docker stop -t 2 "$container" >/dev/null
  fi
  if [[ "$temp" == "$temp_root"/daohua-local-check.???????? ]]; then
    rm -rf -- "$temp"
  fi
}
trap cleanup EXIT
container="$(MSYS_NO_PATHCONV=1 docker run --detach --rm --network none --tmpfs /var/lib/postgresql \
  -e POSTGRES_USER="$DB_USER" -e POSTGRES_DB="$DB_NAME" -e POSTGRES_HOST_AUTH_METHOD=trust postgres:18-alpine)"
container="${container%$'\r'}"
[[ "$container" =~ ^[0-9a-f]{64}$ ]] || exit 1
export DB_CONTAINER="$container"
for _ in {1..60}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" >/dev/null; then break; fi
  sleep 0.5
done
bind_local_postgres
mkdir -p "$temp"/{scripts,migrations,src/Domain/Persistence,src/Server/Clean}
cp scripts/{local-postgres,migrate-local-db,reset-outdated-players,seed-market-system-listings}.sh "$temp/scripts/"
cd "$temp"
printf 'public const int CurrentSchemaVersion = 7;\n' > src/Domain/Persistence/SectionCodec.cs
printf 'public const int Version = 35;\n' > src/Server/Clean/PostgresSchema.cs

expect() {
  local expected="$1" pattern="$2" status=0
  shift 2
  "$@" > check.log 2>&1 || status=$?
  if [[ "$status" != "$expected" ]] || ! grep -qF -- "$pattern" check.log; then
    cat check.log >&2
    printf '校验失败：预期 %s（%s），实际 %s。\n' "$expected" "$pattern" "$status" >&2
    exit 1
  fi
}
reset_check=(bash scripts/reset-outdated-players.sh --dry-run)
seed_check=(bash scripts/seed-market-system-listings.sh --if-missing --dry-run)
expect 0 '尚未初始化' "${reset_check[@]}"
"${seed_check[@]}"
expect 2 '用法' bash scripts/reset-outdated-players.sh --dry-rnu
expect 1 '回环' env DB_HOST=example.invalid "${reset_check[@]}"
expect 1 '库名' env DB_NAME=postgresql://example.invalid/db "${seed_check[@]}"
expect 2 'UUID' env SYSTEM_PLAYER_ID=invalid "${seed_check[@]}"
expect 2 '非负整数' env MARKET_PARTITION_ID=3a "${seed_check[@]}"
expect 1 '远程 Docker' env -u DOCKER_CONTEXT DOCKER_HOST=tcp://example.invalid:1234 "${reset_check[@]}"

run_psql <<'SQL'
CREATE SCHEMA game;
CREATE SCHEMA platform;
CREATE SCHEMA market;
CREATE TABLE game.player_state_heads(player_id uuid, schema_version int);
SQL
expect 1 '不完整' "${reset_check[@]}"
run_psql <<'SQL'
CREATE TABLE game.player_state_sections(player_id uuid, schema_version int);
CREATE TABLE platform.section_flush_queue(player_id uuid, schema_version int);
CREATE TABLE market.orders(idempotency_key text, status text, owner_player_id uuid, partition_id int, side text);
INSERT INTO market.orders VALUES ('system-seed:sample','partially_filled','f0000000-0000-4000-8000-000000000002',0,'sell');
CREATE TABLE platform.schema_version(version int);
SQL
expect 1 '不完整' "${reset_check[@]}"
"${seed_check[@]}" > check.log
[[ ! -s check.log ]]
run_psql -c 'INSERT INTO platform.schema_version VALUES (36)'
expect 1 '高于' "${reset_check[@]}"
run_psql -c 'UPDATE platform.schema_version SET version=35'
"${reset_check[@]}"
run_psql -c 'INSERT INTO platform.section_flush_queue VALUES (gen_random_uuid(),8)'
expect 1 '高于' "${reset_check[@]}"
run_psql -c 'UPDATE platform.section_flush_queue SET schema_version=6; INSERT INTO game.player_state_heads SELECT * FROM platform.section_flush_queue'
expect 0 '1 名玩家' "${reset_check[@]}"
run_psql -c 'UPDATE platform.schema_version SET version=33'
touch migrations/0034_v33_to_v34.sql
expect 1 '缺少 v34' "${reset_check[@]}"
touch migrations/0035_v34_to_v35.sql migrations/0099_v33_to_v34.sql
expect 1 '分叉' "${reset_check[@]}"
mv migrations/0099_v33_to_v34.sql migrations/0099_v34_to_v34.sql
expect 1 '非单步' "${reset_check[@]}"
rm migrations/0099_v34_to_v34.sql
expect 0 '预计 schema 版本: 35' "${reset_check[@]}"
printf 'public const int Version = 37;\n' > src/Server/Clean/PostgresSchema.cs
touch migrations/0036_v35_to_v36.sql migrations/0037_v36_to_v37.sql
expect 1 '显式离线' "${reset_check[@]}"
[[ "$(psql_scalar 'SELECT max(version) FROM platform.schema_version')" == 33 ]]
[[ "$(psql_scalar 'SELECT schema_version FROM game.player_state_heads')" == 6 ]]
[[ "$(psql_scalar "SELECT count(*) FROM pg_roles WHERE rolname='daohua_api'")" == 0 ]]

# 只提取确认后事务中的组队检查，不模拟输入 RESET，也不执行任何重置语句。
guard="$(sed -n '/^DO .*party_guard/,/^END .*party_guard/p' scripts/reset-outdated-players.sh | sed 's/\\[$]/$/g')"
[[ -n "$guard" ]]
if grep -Eiq 'DELETE FROM social\.party_session(s|_inbox)\b' scripts/reset-outdated-players.sh; then
  printf '本地重置不得删除组队会话和收件箱。\n' >&2
  exit 1
fi
check_party_guard() {
  run_psql <<SQL
BEGIN;
CREATE TEMP TABLE _stale_players AS SELECT player_id FROM game.player_state_heads;
$guard
ROLLBACK;
SQL
}
run_psql <<'SQL'
CREATE SCHEMA social;
CREATE TABLE social.parties(party_id uuid, leader_id uuid);
CREATE TABLE social.party_members(party_id uuid, player_id uuid);
CREATE TABLE social.party_sessions(session_id text, party_id uuid, spec jsonb, ended_at timestamptz);
CREATE TABLE social.party_session_inbox(session_id text, player_id uuid, consumed_at timestamptz);
INSERT INTO social.parties VALUES (gen_random_uuid(), gen_random_uuid());
INSERT INTO social.party_members SELECT party_id, leader_id FROM social.parties;
INSERT INTO social.party_sessions SELECT 's', party_id, '{"members":[]}', NULL FROM social.parties;
INSERT INTO social.party_session_inbox SELECT 's', leader_id, NULL FROM social.parties;
SQL
check_party_guard  # 无关队伍不阻断。
run_psql -c 'INSERT INTO social.party_members SELECT party_id, player_id FROM social.parties CROSS JOIN game.player_state_heads'
expect 3 '进行中的组队会话' check_party_guard
run_psql -c 'UPDATE social.party_sessions SET ended_at=now()'
expect 3 '未领取的组队结算' check_party_guard
run_psql -c 'UPDATE social.party_session_inbox SET consumed_at=now()'
check_party_guard
run_psql -c 'UPDATE social.parties SET leader_id=(SELECT player_id FROM game.player_state_heads)'
expect 3 '重置名单外成员' check_party_guard
run_psql <<'SQL'
UPDATE social.party_sessions SET party_id=gen_random_uuid(), ended_at=NULL,
    spec=jsonb_build_object('members', jsonb_build_array(jsonb_build_object('playerId', h.player_id)))
FROM game.player_state_heads h;
UPDATE social.parties SET leader_id=(SELECT player_id FROM social.party_session_inbox);
SQL
expect 3 '进行中的组队会话' check_party_guard  # 仅靠已解散队伍的冻结名册识别。
printf '通过：空库、残缺库、回环限制、版本漂移、分叉断链、手工迁移、预演无写入、部分成交与组队重置保护。\n'
