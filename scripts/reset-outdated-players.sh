#!/usr/bin/env bash
# ==============================================================================
# 脚本名称: reset-outdated-players.sh
# 主要职责: 本地开发存档版本漂移处置（内测「兼容清零」规则的自动化落地）
#
# 背景:
#   SectionCodec.CurrentSchemaVersion 每次升级后，本地库中旧版本玩家的
#   head/section/flush_queue 载荷会被 LoadAsync 直接拒绝（InvalidDataException），
#   WebSocket 会话反复刷屏报错。
#
# 行为（按优先级）:
#   1. 从 src/Domain/Persistence/SectionCodec.cs 提取当前 CurrentSchemaVersion；
#   2. 仅对本地库（DB_HOST=127.0.0.1/localhost）自动执行，防误指远端；
#   3. 检测到存档行漂移或 platform.schema_version 落后时，先执行
#      migrations/NNNN_vX_to_vY.sql 兼容性迁移链（存档版本升级应在对应
#      版本迁移文件里内嵌 UPDATE schema_version 标签推进）；
#   4. 迁移成功则完成；仍有不可迁移的漂移时，必须经控制台交互确认
#      （输入 RESET）才执行玩家游戏域数据重置，拒绝或无 TTY 一律中止；
#   5. 涉及进行中组队会话、未领取结算或解散含名单外成员的队伍时中止；
#      重置保留身份行和历史组队结算，玩家下次连接自动走新角色初始化。
#
# 退出码:
#   0 = 无漂移 / 迁移成功 / 预演成功 / 操作者确认后已重置；
#   1 = 迁移或重置 SQL 执行失败；2 = 操作者拒绝或无法交互确认（dev.sh 据此中止启动）。
#
# 使用场景:
#   - scripts/dev.sh 启动流程自动调用；
#   - 手工执行: scripts/reset-outdated-players.sh（可选 --dry-run 只检测不处置）。
# ==============================================================================

set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

DRY_RUN=0
case "$#:${1:-}" in
  0:) ;;
  1:--dry-run) DRY_RUN=1 ;;
  *) printf '用法: scripts/reset-outdated-players.sh [--dry-run]\n' >&2; exit 2 ;;
esac
source scripts/local-postgres.sh
bind_local_postgres
read_local_schema

NEED_MIGRATE=0
if [[ "$STALE_COUNT" != "0" ]]; then
  printf '==> [存档处置] 检测到 %s 名玩家的存档仍为旧 schema 版本（当前要求 v%s）。\n' "$STALE_COUNT" "$SECTION_SCHEMA_VERSION"
  NEED_MIGRATE=1
fi
if (( PLATFORM_CURRENT < PLATFORM_REQUIRED )); then
  printf '==> [存档处置] 本地库 platform schema v%s 落后于代码要求 v%s。\n' "$PLATFORM_CURRENT" "$PLATFORM_REQUIRED"
  NEED_MIGRATE=1
fi
[[ "$NEED_MIGRATE" == "0" ]] && exit 0

if [[ "$DRY_RUN" == "1" ]]; then
  printf '==> [存档处置] --dry-run：将执行 migrations/ 兼容性迁移链。\n'
  scripts/migrate-local-db.sh --dry-run
  exit 0
fi

# 优先迁移：执行 migrations/NNNN_vX_to_vY.sql 兼容性迁移链
# （存档版本标签 UPDATE 内嵌在对应版本迁移文件中，随链一并推进）。
if ! scripts/migrate-local-db.sh; then
  printf '错误: [存档处置] 兼容性迁移执行失败，中止启动，请人工排查。\n' >&2
  exit 1
fi

read_local_schema
if [[ "$STALE_COUNT" == "0" ]]; then
  printf '==> [存档处置] 迁移完成，存档已升级到 v%s，无需重置。\n' "$SECTION_SCHEMA_VERSION"
  exit 0
fi

printf '==> [存档处置] 迁移后仍有 %s 名玩家存档漂移：\n' "$STALE_COUNT"
run_psql -tA <<SQL
SELECT coalesce(p.display_name, '无角色名') || ' (' || s.player_id || ')'
FROM unnest(string_to_array('$STALE_PLAYER_IDS', ',')::uuid[]) AS s(player_id)
LEFT JOIN identity.players p ON s.player_id = p.player_id
ORDER BY s.player_id;
SQL

# 交互确认：无 TTY 一律拒绝自动重置并中止启动，禁止无人值守删除玩家数据。
if ! { exec 9<>/dev/tty; } 2>/dev/null; then
  printf '错误: [存档处置] 存在不可迁移的旧版本存档且当前无交互终端，拒绝自动重置。\n' >&2
  printf '      请到终端手工运行 scripts/reset-outdated-players.sh 确认处置。\n' >&2
  exit 2
fi

printf '警告: 以下操作将重置上述 %s 名玩家的游戏域数据（修为/背包/挂单等），仅保留账号与角色名。\n' "$STALE_COUNT" >&9
printf '      输入 RESET 确认重置；其他任意输入取消并中止启动: ' >&9
read -r answer <&9 || answer=''
exec 9>&-
if [[ "$answer" != "RESET" ]]; then
  printf '==> [存档处置] 已取消重置，启动中止。\n'
  exit 2
fi

# 单事务清理 stale 玩家全域数据；保留 identity.players/accounts/auth_sessions。
# 删除口径对齐 src/Bench/Program.cs 的玩家级清理序列，另补市场单与社交子表
# （trades 引用 orders、reservations 引用 asset_instances，必须先子后父）。
run_psql <<SQL
BEGIN;
-- 操作者确认期间可能有别的开发进程写入。校验名单后保持锁直到整笔清理提交。
LOCK TABLE platform.schema_version, game.player_state_heads, game.player_state_sections,
    platform.section_flush_queue, social.parties, social.party_members,
    social.party_sessions, social.party_session_inbox IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE _stale_players ON COMMIT DROP AS
SELECT player_id, max(schema_version) AS latest FROM ($STALE_TABLES) s GROUP BY player_id;

DO \$\$
BEGIN
    IF (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM $PLATFORM_REQUIRED
       OR EXISTS (SELECT 1 FROM _stale_players WHERE latest > $SECTION_SCHEMA_VERSION)
       OR ARRAY(SELECT player_id FROM _stale_players ORDER BY player_id)
            <> string_to_array('$STALE_PLAYER_IDS', ',')::uuid[] THEN
        RAISE EXCEPTION '待重置名单或存档版本已变化，请重新检查并确认';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM social.doudizhu_games g
        WHERE g.status = 0
          AND EXISTS (SELECT 1 FROM _stale_players s WHERE s.player_id = ANY(g.player_ids))
    ) THEN
        RAISE EXCEPTION '目标玩家存在进行中的斗地主活跃牌局（status = 0），请先等待牌局结算后再执行重置';
    END IF;
END \$\$;

DO \$party_guard\$
BEGIN
    IF EXISTS (
        SELECT 1 FROM social.parties p JOIN social.party_members m USING (party_id)
        WHERE p.leader_id IN (SELECT player_id FROM _stale_players)
          AND m.player_id NOT IN (SELECT player_id FROM _stale_players)
    ) THEN
        RAISE EXCEPTION '队中有重置名单外成员，请先转让队长再执行重置';
    END IF;
    -- 离队、解散后仍可能存在冻结名册与个人待领结算，不能只检查当前队伍。
    IF EXISTS (
        SELECT 1 FROM social.party_sessions s
        LEFT JOIN social.party_session_inbox i ON i.session_id = s.session_id AND i.consumed_at IS NULL
        WHERE (s.ended_at IS NULL OR i.session_id IS NOT NULL)
          AND (s.party_id IN (SELECT party_id FROM social.party_members WHERE player_id IN (SELECT player_id FROM _stale_players))
            OR s.party_id IN (SELECT party_id FROM social.parties WHERE leader_id IN (SELECT player_id FROM _stale_players))
            OR i.player_id IN (SELECT player_id FROM _stale_players)
            OR EXISTS (
                SELECT 1 FROM jsonb_array_elements(s.spec -> 'members') member
                JOIN _stale_players p ON p.player_id = (member ->> 'playerId')::uuid
            ))
    ) THEN
        RAISE EXCEPTION '涉及进行中的组队会话或未领取的组队结算，请先收尾并领取后再执行重置';
    END IF;
END \$party_guard\$;

DELETE FROM market.trades t WHERE t.buyer_id IN (SELECT player_id FROM _stale_players)
   OR t.seller_id IN (SELECT player_id FROM _stale_players)
   OR t.buy_order_id IN (SELECT order_id FROM market.orders o WHERE o.owner_player_id IN (SELECT player_id FROM _stale_players))
   OR t.sell_order_id IN (SELECT order_id FROM market.orders o WHERE o.owner_player_id IN (SELECT player_id FROM _stale_players));
DELETE FROM market.settlement_claims WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM market.settlement_cursors WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM market.npc_bailout_daily_usage WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM market.orders WHERE owner_player_id IN (SELECT player_id FROM _stale_players);
-- 清除角色宗门关系；宗主被重置时解散其宗门，保留退出锚点供其他成员恢复。
INSERT INTO social.zongmen_departures(zongmen_id,player_id,left_at,anchor_node_id)
SELECT m.zongmen_id,m.player_id,now(),z.anchor_node_id
FROM social.zongmen_members m JOIN social.zongmen z USING(zongmen_id)
WHERE m.player_id IN (SELECT player_id FROM _stale_players)
   OR z.leader_id IN (SELECT player_id FROM _stale_players);
DELETE FROM social.zongmen_requests WHERE player_id IN (SELECT player_id FROM _stale_players)
   OR zongmen_id IN (SELECT zongmen_id FROM social.zongmen WHERE leader_id IN (SELECT player_id FROM _stale_players));
DELETE FROM social.zongmen_members WHERE player_id IN (SELECT player_id FROM _stale_players)
   OR zongmen_id IN (SELECT zongmen_id FROM social.zongmen WHERE leader_id IN (SELECT player_id FROM _stale_players));
UPDATE social.zongmen SET disbanded_at=now() WHERE leader_id IN (SELECT player_id FROM _stale_players);
DELETE FROM social.party_invitations WHERE invitee_id IN (SELECT player_id FROM _stale_players)
   OR inviter_id IN (SELECT player_id FROM _stale_players)
   OR party_id IN (SELECT party_id FROM social.parties WHERE leader_id IN (SELECT player_id FROM _stale_players));
DELETE FROM social.party_seekers WHERE player_id IN (SELECT player_id FROM _stale_players);
-- 会话与收件箱独立于队伍生命周期，不能按队伍删除其他成员的结算证据。
DELETE FROM social.party_members WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM social.parties WHERE leader_id IN (SELECT player_id FROM _stale_players);
DELETE FROM social.friendships WHERE player_id IN (SELECT player_id FROM _stale_players)
   OR friend_id IN (SELECT player_id FROM _stale_players);
DELETE FROM social.friend_requests WHERE requester_id IN (SELECT player_id FROM _stale_players)
   OR target_id IN (SELECT player_id FROM _stale_players);
DELETE FROM social.player_invitations WHERE invitee_id IN (SELECT player_id FROM _stale_players)
   OR inviter_id IN (SELECT player_id FROM _stale_players);
DELETE FROM social.chat_messages WHERE sender_id IN (SELECT player_id FROM _stale_players);
DELETE FROM social.doudizhu_games g
 WHERE g.status <> 0
   AND EXISTS (SELECT 1 FROM _stale_players s WHERE s.player_id = ANY(g.player_ids));
DELETE FROM platform.compute_jobs WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM platform.command_receipts WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM platform.section_flush_queue WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM platform.integration_outbox WHERE aggregate_id IN (SELECT player_id FROM _stale_players);
DELETE FROM economy.reservations WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM economy.shop_daily_purchases WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM economy.transaction_lines WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM economy.transactions WHERE actor_id IN (SELECT player_id FROM _stale_players)
   AND NOT EXISTS (SELECT 1 FROM economy.transaction_lines l WHERE l.transaction_id = economy.transactions.transaction_id);
DELETE FROM economy.player_asset_instances WHERE owner_player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM economy.player_asset_balances WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM game.leaderboard_ranks WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM game.player_runtime_leases WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM game.player_projection WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM game.player_action_queue WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM game.player_state_sections WHERE player_id IN (SELECT player_id FROM _stale_players);
DELETE FROM game.player_state_heads WHERE player_id IN (SELECT player_id FROM _stale_players);
COMMIT;
SQL

printf '==> [存档处置] 已重置 %s 名玩家的游戏域数据（账号与角色名保留，下次连接自动重建角色）。\n' "$STALE_COUNT"

# 若重置或清理影响了市场系统单，自动补种系统货架保证本地流动性
scripts/seed-market-system-listings.sh --if-missing
