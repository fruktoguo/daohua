#!/usr/bin/env bash
# 使用无网络、无宿主挂载的全新 PostgreSQL，复用预演和实际事务，不调用远端入口。
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
umask 077
export DB_HOST=127.0.0.1 DB_NAME=resetcheck DB_USER=resetcheck
source scripts/local-postgres.sh
source tools/player-reset/queries.sh
dotnet build tools/player-reset/PlayerReset.csproj -c Release --nologo -v:q
work="$(mktemp -d)"
container=''
cleanup() {
  if [[ "$container" =~ ^[0-9a-f]{64}$ ]]; then docker stop -t 2 "$container" >/dev/null; fi
  rm -f -- "$work"/{players.tsv,sections.tsv,case.log}
  rmdir -- "$work"
}
trap cleanup EXIT
container="$(MSYS_NO_PATHCONV=1 docker run --detach --rm --network none --tmpfs /var/lib/postgresql \
    -e POSTGRES_USER="$DB_USER" -e POSTGRES_DB="$DB_NAME" -e POSTGRES_HOST_AUTH_METHOD=trust postgres:18-alpine)"
container="${container%$'\r'}"
[[ "$container" =~ ^[0-9a-f]{64}$ ]] || exit 1
for _ in {1..60}; do
  if docker exec "$container" pg_isready -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME" >/dev/null; then break; fi
  sleep 0.5
done
reset_psql() { docker exec -i "$container" psql -X -qAt -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" "$@"; }
check_sql() {
  local actual
  actual="$(reset_psql -c "$1")"
  [[ "$actual" == "$2" ]] || { printf '预期 %s，实际 %s。\n' "$2" "$actual" >&2; exit 1; }
}
expect_stop() {
  local pattern="$1"
  shift
  if "$@" >"$work/case.log" 2>&1 || ! grep -qF "$pattern" "$work/case.log"; then
    cat "$work/case.log" >&2
    printf '未按预期中止，缺少 %s。\n' "$pattern" >&2
    exit 1
  fi
}
apply_fixture() { print_player_reset_sql 1 | reset_psql; }
SCOPE=older-than-6h
EXCLUDE_ACCOUNTS=(fixture_excluded)
sed -n '/public const string Sql = """/,/^    """;/{/"""/!p;}' src/Server/Clean/PostgresSchema.cs | reset_psql
reset_psql <<'SQL'
INSERT INTO identity.accounts(account_id,login_normalized,password_hash,password_salt,password_iterations,created_at,updated_at,is_bot)
SELECT ('10000000-0000-0000-0000-00000000000'||i)::uuid,login,''::bytea,''::bytea,100000,now()-hours*interval '1 hour',now(),i=3
FROM (VALUES(1,'fixture_primary',24),(2,'fixture_excluded',24),(3,'fixture_bot',24),(4,'fixture_new',1)) AS a(i,login,hours);
INSERT INTO identity.players(player_id,account_id,display_name,display_name_normalized,created_at,last_seen_at)
SELECT replace(account_id::text,'10000000-','20000000-')::uuid,account_id,'道友:::甲'||right(account_id::text,1),login_normalized,created_at,now()
FROM identity.accounts;
INSERT INTO economy.player_asset_balances(player_id,asset_id,variant,quantity,version,updated_at)
SELECT player_id,k,'',n,1,now() FROM identity.players CROSS JOIN (VALUES ('item.gongde',17),('item.gongde-bound',9),('item.wood',111)) b(k,n);
INSERT INTO economy.transactions(transaction_id,idempotency_key,request_hash,transaction_type,actor_id,created_at)
VALUES('30000000-0000-0000-0000-000000000001','a',repeat('a',64),'shop.buy','20000000-0000-0000-0000-000000000001',now());
INSERT INTO economy.transaction_lines(transaction_id,line_no,player_id,asset_id,delta)
SELECT transaction_id,n,actor_id,k,qty FROM economy.transactions CROSS JOIN (VALUES (0,'item.gongde',-5),(1,'item.gongde-bound',-3),(2,'item.wood',1)) b(n,k,qty);
INSERT INTO game.player_monthly_cards(player_id,expires_at,first_activated_at,daily_mail_grant_end_day_index,daily_mail_last_accrued_day_index,daily_mail_last_accrued_at,updated_at)
VALUES('20000000-0000-0000-0000-000000000001',now()+interval '10 days',now(),11,1,now(),now());
INSERT INTO market.item_stats(asset_id,reference_price,day_key,week_key,updated_at) VALUES ('item.unrelated',77,current_date,current_date,now()-interval '1 day');
INSERT INTO social.player_invitations(invitee_id,inviter_id,invitation_code,qi_rewarded,created_at,updated_at)
VALUES('20000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000002','testinvite',true,now(),now());
SQL
prepare_player_reset
check_sql 'SELECT count(*) FROM game.player_state_heads' 0
[[ $(wc -l < "$work/players.tsv") == 1 && $(wc -l < "$work/sections.tsv") == 8 ]]
apply_fixture
check_sql "SELECT string_agg(asset_id||'='||quantity,',' ORDER BY asset_id) FROM economy.player_asset_balances WHERE right(player_id::text,1)='1'" 'item.gongde=22,item.gongde-bound=12'
check_sql "SELECT count(*) FROM economy.player_asset_balances WHERE right(player_id::text,1)<>'1'" 9
check_sql "SELECT count(*) FROM social.player_invitations WHERE qi_rewarded" 1

# 造已付费的第三款形象，更新真实段和提交头的摘要，再次执行不能重复退款。
reset_psql <<'SQL'
WITH changed AS (
SELECT player_id,convert_to(((convert_from(payload,'UTF8')::jsonb)||'{"unlockedAvatars":["player","player-male","gothic-lolita"],"avatar":"gothic-lolita"}'::jsonb)::text,'UTF8') as data FROM game.player_state_sections WHERE section_kind='settings'
)
UPDATE game.player_state_sections s SET payload=data,checksum=encode(sha256(data),'hex'),stored_bytes=octet_length(data),raw_bytes=octet_length(data)
FROM changed c WHERE c.player_id=s.player_id AND s.section_kind='settings';
UPDATE game.player_state_heads h SET checksum=(select encode(sha256(convert_to(string_agg(section_kind||':'||section_version||':'||checksum,'|' ORDER BY section_kind COLLATE "C"),'UTF8')),'hex') FROM game.player_state_sections s WHERE h.player_id=s.player_id);
INSERT INTO market.orders(order_id,partition_id,owner_player_id,side,asset_id,price,quantity,status,sequence,idempotency_key,created_at,expires_at,updated_at)
SELECT gen_random_uuid(),0,player_id,'sell','item.wood',8+n,4,'active',n,'mockord'||n,now(),now()+interval '1 day',now()
FROM (select player_id,right(player_id::text,1)::int n from identity.players where right(player_id::text,1) IN ('1','2')) a;
INSERT INTO market.item_stats(asset_id,reference_price,day_key,week_key,updated_at,ask_quantity,best_ask_price) VALUES ('item.wood',12,current_date,current_date,now()-interval '1 day',8,9);
SQL
prepare_player_reset
apply_fixture
check_sql "SELECT count(*) FROM economy.transactions WHERE transaction_type='ops.reset_shop_refund'" 2
check_sql "SELECT sum(quantity) FROM economy.player_asset_balances WHERE right(player_id::text,1)='1'" 34
check_sql "SELECT count(*) FROM game.player_state_sections WHERE section_version=2" 8
check_sql "SELECT avatar FROM game.player_projection JOIN game.player_monthly_cards USING(player_id) WHERE presence='offline' AND monthly_card_expires_at=expires_at" gothic-lolita
check_sql "SELECT ask_quantity||'/'||best_ask_price FROM market.item_stats WHERE asset_id='item.wood'" 4/10
check_sql "SELECT reference_price FROM market.item_stats WHERE asset_id='item.unrelated'" 77

# 压缩设置使用原文摘要。压缩体中应包含能触发 PostgreSQL Base64 分行的长载荷。
compressed="$(reset_psql -c "SELECT encode(payload,'hex') FROM game.player_state_sections WHERE section_kind='settings'" |
  node -e 'const b=Buffer.from(require("fs").readFileSync(0,"utf8").trim(),"hex");process.stdout.write(require("zlib").brotliCompressSync(b).toString("hex"))')"
[[ "$compressed" =~ ^[0-9a-f]+$ && ${#compressed} -gt 120 ]]
reset_psql -c "UPDATE game.player_state_sections SET codec='br-json',payload=decode('$compressed','hex'),stored_bytes=${#compressed}/2 WHERE section_kind='settings'"

# 二次核对失败和事务末尾冲突必须回滚，不能只留下半套新分段。
prepare_player_reset
reset_psql -c "UPDATE economy.player_asset_balances SET quantity=31 WHERE asset_id='item.gongde'"
expect_stop '预演后的名单' apply_fixture
check_sql 'SELECT state_version FROM game.player_state_heads' 2
prepare_player_reset
reset_psql -c 'ALTER TABLE game.player_projection ADD CHECK (projection_version<3)'
expect_stop 'player_projection' apply_fixture
check_sql 'SELECT state_version FROM game.player_state_heads' 2
check_sql 'SELECT count(*) FROM game.player_state_sections WHERE section_version=2' 8
check_sql 'SELECT avatar FROM game.player_projection' gothic-lolita
EXCLUDE_ACCOUNTS=(fixture_missing)
expect_stop '保护账号' prepare_player_reset
EXCLUDE_ACCOUNTS=(fixture_excluded)
reset_psql -c "INSERT INTO game.player_runtime_leases(player_id,owner_instance_id,lease_until,renewed_at) SELECT player_id,gen_random_uuid(),now()+interval '1 hour',now() FROM game.player_state_heads"
expect_stop '有效玩家租约' prepare_player_reset
reset_psql -c "DELETE FROM game.player_runtime_leases"
reset_psql -c "INSERT INTO social.party_sessions(session_id,party_id,spec,started_at) SELECT 'audit',gen_random_uuid(),jsonb_build_object('members',jsonb_build_array(jsonb_build_object('playerId',player_id::text))),now() FROM game.player_state_heads"
expect_stop '活动组队会话' prepare_player_reset
reset_psql -c "UPDATE social.party_sessions SET ended_at=now()"
reset_psql -c "UPDATE identity.players SET created_at=now()-interval '31 days' WHERE right(player_id::text,1)='1'"
expect_stop '热账本' prepare_player_reset
reset_psql -c "UPDATE identity.players SET created_at=now()-interval '1 day'; UPDATE game.player_state_heads SET checksum=repeat('0',64)"
expect_stop '校验和' prepare_player_reset
printf '已验证保护名单、八分段与月卡、形象、退款幂等、行情、复核失败与事务回滚。\n'
