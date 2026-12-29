#!/usr/bin/env bash
# 执行端和隔离测试共用查询与事务，调用方绑定 reset_psql、work。这里不接触远端连接或凭据。
prepare_player_reset() {
  local EXCLUDED AUDIT_MS AUDIT_AT SCOPE_WHERE EXCLUSIONS
  # 账号以 JSON 的十六进制形式传递。所有数据库输入走标准输入，不进入远端 shell 命令。
  EXCLUDED="$(node -e 'process.stdout.write(Buffer.from(JSON.stringify(process.argv.slice(1).map(a => a.trim().toLowerCase()))).toString("hex"))' -- "${EXCLUDE_ACCOUNTS[@]}")"
  REQUIRED="$(sed -n 's/.*public const int Version = \([0-9][0-9]*\).*/\1/p' src/Server/Clean/PostgresSchema.cs)"
  SECTION_VERSION="$(sed -n 's/.*public const int CurrentSchemaVersion = \([0-9][0-9]*\).*/\1/p' src/Domain/Persistence/SectionCodec.cs)"
  [[ "$REQUIRED" =~ ^[1-9][0-9]*$ && "$SECTION_VERSION" =~ ^[1-9][0-9]*$ && "$EXCLUDED" =~ ^[0-9a-f]+$ ]] || return 1
  EXCLUSIONS="convert_from(decode('$EXCLUDED','hex'),'UTF8')::jsonb"
  PRECONDITIONS="(SELECT max(version) FROM platform.schema_version) = $REQUIRED
  AND to_regclass('identity.player_preserved_avatars') IS NULL
  AND NOT EXISTS (SELECT FROM jsonb_array_elements_text($EXCLUSIONS) x(login)
                  WHERE NOT EXISTS (SELECT FROM identity.accounts a WHERE a.login_normalized=x.login))"
  AUDIT_MS="$(printf '%s\n' "SELECT floor(extract(epoch FROM now())*1000)::bigint WHERE $PRECONDITIONS;" | reset_psql)"
  [[ "$AUDIT_MS" =~ ^[0-9]+$ ]] || { printf '请核对数据库版本、旧形象保留表和保护账号是否存在，已中止。\n' >&2; return 1; }
  AUDIT_AT="to_timestamp($AUDIT_MS::double precision/1000)"
  SCOPE_WHERE=true
  if [[ "$SCOPE" == older-than-6h ]]; then SCOPE_WHERE="a.created_at < $AUDIT_AT - interval '6 hours'"; fi

  # 按原交易明细记录已退款的行，部分重跑或再执行均不会二次返还。
  REFUND_QUERY="
SELECT l.player_id, l.asset_id, -l.delta AS amount, k.refund_key
FROM economy.transaction_lines l
JOIN economy.transactions t USING (transaction_id)
CROSS JOIN LATERAL (SELECT 'ops.reset-shop:' || l.transaction_id || ':' || l.line_no AS refund_key) k
WHERE t.transaction_type = 'shop.buy' AND l.delta < 0
  AND l.asset_id IN ('item.gongde','item.gongde-bound')
  AND NOT EXISTS (SELECT FROM economy.transactions r WHERE r.idempotency_key = k.refund_key)"

  AUDIT_QUERY="
WITH eligible AS (
  SELECT p.* FROM identity.players p JOIN identity.accounts a USING (account_id)
  WHERE NOT a.is_bot AND left(a.login_normalized,4) <> 'bot_' AND a.login_normalized <> 'smoke_ci_verifier'
    AND ($SCOPE_WHERE) AND NOT ($EXCLUSIONS ? a.login_normalized)
), refunds AS (
  SELECT player_id, sum(amount) FILTER (WHERE asset_id='item.gongde') AS normal,
         sum(amount) FILTER (WHERE asset_id='item.gongde-bound') AS bound
  FROM ($REFUND_QUERY) r GROUP BY player_id
), candidates AS (
  SELECT p.player_id AS id, p.account_id AS \"accountId\", p.display_name AS \"displayName\",
         p.created_at AS \"createdAt\", $AUDIT_AT AS \"auditAt\",
         coalesce(h.state_version,0) AS \"previousVersion\", h.checksum AS \"previousChecksum\",
         CASE WHEN s.player_id IS NOT NULL THEN jsonb_build_object(
           'playerId',s.player_id, 'sectionKind',s.section_kind, 'stateVersion',s.section_version,
           'schemaVersion',s.schema_version, 'codec',s.codec, 'payload',replace(encode(s.payload,'base64'),chr(10),''),
           'rawBytes',s.raw_bytes, 'checksum',s.checksum, 'updatedAt',s.updated_at) END AS settings,
         m.expires_at AS \"monthlyCardExpiresAt\", coalesce(n.quantity,0) AS normal, coalesce(b.quantity,0) AS bound,
         coalesce(r.normal,0) AS refund, coalesce(r.bound,0) AS \"refundBound\",
         CASE
           WHEN p.created_at <= $AUDIT_AT - interval '30 days' THEN '热账本可能缺少历史消费，请核对归档'
           WHEN EXISTS (SELECT FROM platform.section_flush_queue q WHERE q.player_id=p.player_id) THEN '存在未完成刷写或死信'
           WHEN EXISTS (SELECT FROM platform.integration_outbox e WHERE e.aggregate_id=p.player_id AND e.delivered_at IS NULL) THEN '存在未交付事件或死信'
           WHEN EXISTS (SELECT FROM game.player_runtime_leases x WHERE x.player_id=p.player_id AND x.lease_until > now()) THEN '存在有效玩家租约'
           WHEN EXISTS (SELECT FROM platform.compute_jobs j WHERE j.player_id=p.player_id AND j.lease_until > now()) THEN '存在在途补算'
           WHEN parts.n <> CASE WHEN h.player_id IS NULL THEN 0 ELSE 8 END
                OR h.schema_version <> $SECTION_VERSION OR parts.invalid
                OR h.checksum IS DISTINCT FROM parts.digest THEN '提交头、分段或校验和不一致'
           WHEN EXISTS (SELECT FROM market.auction_lots l WHERE l.status='active' AND p.player_id IN (l.seller_player_id,l.highest_bidder_id)) THEN '存在活动拍卖'
           WHEN EXISTS (SELECT FROM market.npc_offers o WHERE o.player_id=p.player_id AND o.status='accepting') THEN '存在待交割的商人报价'
           WHEN EXISTS (SELECT FROM market.settlement_cursors c WHERE c.player_id=p.player_id AND c.pending_count>0) THEN '存在待结算成交'
           WHEN EXISTS (SELECT FROM social.party_sessions u WHERE u.ended_at IS NULL AND
                        (u.spec @> jsonb_build_object('members',jsonb_build_array(jsonb_build_object('playerId',p.player_id::text)))
                         OR u.party_id IN (SELECT party_id FROM social.party_members WHERE player_id=p.player_id))) THEN '存在活动组队会话'
           WHEN EXISTS (SELECT FROM social.party_session_inbox i WHERE i.player_id=p.player_id AND i.consumed_at IS NULL) THEN '存在未领取组队结算'
           WHEN EXISTS (SELECT FROM social.zongmen z JOIN social.zongmen_members zm USING(zongmen_id)
                       WHERE z.leader_id=p.player_id AND zm.player_id NOT IN (SELECT player_id FROM eligible)) THEN '宗门中存在名单外成员，请先转让宗主'
           WHEN EXISTS (SELECT FROM social.parties g JOIN social.party_members pm USING(party_id)
                       WHERE g.leader_id=p.player_id AND pm.player_id NOT IN (SELECT player_id FROM eligible)) THEN '队中存在名单外成员，请先转让队长'
           WHEN EXISTS (SELECT FROM social.doudizhu_games g WHERE g.status=0 AND p.player_id=ANY(g.player_ids)) THEN '存在未结束牌局'
         END AS blocker
  FROM eligible p
  LEFT JOIN game.player_state_heads h USING (player_id)
  CROSS JOIN LATERAL (
    SELECT count(*) AS n, bool_or(d.section_version>h.state_version OR d.schema_version<>$SECTION_VERSION
        OR d.stored_bytes<>octet_length(d.payload)
        OR d.section_kind NOT IN ('progression','world','combat','buffs','loadout','settings','action_queue','duel')) AS invalid,
      encode(sha256(convert_to(string_agg(d.section_kind||':'||d.section_version||':'||d.checksum,'|'
        ORDER BY d.section_kind COLLATE \"C\"),'UTF8')),'hex') AS digest
    FROM game.player_state_sections d WHERE d.player_id=p.player_id
  ) parts
  LEFT JOIN game.player_state_sections s ON s.player_id=p.player_id AND s.section_kind='settings'
  LEFT JOIN game.player_monthly_cards m ON m.player_id=p.player_id
  LEFT JOIN economy.player_asset_balances n ON n.player_id=p.player_id AND n.asset_id='item.gongde' AND n.variant=''
  LEFT JOIN economy.player_asset_balances b ON b.player_id=p.player_id AND b.asset_id='item.gongde-bound' AND b.variant=''
  LEFT JOIN refunds r ON r.player_id=p.player_id
)
SELECT id, to_jsonb(c) AS row, encode(sha256(convert_to(to_jsonb(c)::text,'UTF8')),'hex') AS stamp FROM candidates c"

  printf "BEGIN READ ONLY;\nSET LOCAL TIME ZONE 'UTC';\nSELECT jsonb_build_object('row',a.row,'stamp',a.stamp) FROM (%s) a ORDER BY a.id;\nCOMMIT;\n" "$AUDIT_QUERY" |
    reset_psql | dotnet tools/player-reset/bin/Release/net10.0/PlayerReset.dll "$work"
}

# 所有写入共用一个事务，任何 COPY、重核或落盘错误均中止。不会在远端创建永久旁表。
print_player_reset_sql() {
  local TARGET_COUNT="$1"
  cat <<SQL
BEGIN ISOLATION LEVEL SERIALIZABLE;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, identity.accounts, identity.players, game.player_state_heads,
    game.player_state_sections, game.player_monthly_cards, platform.section_flush_queue,
    game.player_runtime_leases, platform.compute_jobs, platform.integration_outbox, economy.transactions,
    economy.transaction_lines, economy.player_asset_balances, market.orders, market.npc_offers, market.settlement_cursors,
    market.auction_lots, social.party_sessions, social.party_session_inbox, social.parties, social.party_members,
    social.zongmen, social.zongmen_members, social.doudizhu_games IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE _reset_targets (
    player_id uuid PRIMARY KEY, account_id uuid NOT NULL, stamp text NOT NULL, state_version bigint NOT NULL,
    schema_version int NOT NULL, last_simulated_at timestamptz NOT NULL, fingerprint text NOT NULL, checksum text NOT NULL,
    realm_rank double precision NOT NULL, avatar_hex text NOT NULL, node_hex text NOT NULL
) ON COMMIT DROP;
COPY _reset_targets FROM STDIN;
SQL
  tr -d '\r' < "$work/players.tsv"
  cat <<SQL
\\.
CREATE TEMP TABLE _new_sections (
    player_id uuid REFERENCES _reset_targets, section_kind text, codec text, payload_hex text,
    raw_bytes int, checksum text, PRIMARY KEY(player_id, section_kind)
) ON COMMIT DROP;
COPY _new_sections FROM STDIN;
SQL
  tr -d '\r' < "$work/sections.tsv"
  cat <<SQL
\\.
DO \$\$
BEGIN
    IF ($PRECONDITIONS) IS NOT TRUE
       OR (SELECT count(*) FROM _reset_targets) <> $TARGET_COUNT
       OR EXISTS (SELECT FROM _reset_targets WHERE schema_version <> $SECTION_VERSION)
       OR EXISTS (SELECT FROM _reset_targets t LEFT JOIN _new_sections s USING (player_id)
                  GROUP BY t.player_id HAVING count(s.section_kind) <> 8)
       OR EXISTS (SELECT FROM _reset_targets t FULL JOIN ($AUDIT_QUERY) a ON t.player_id = a.id
                  WHERE t.stamp IS DISTINCT FROM a.stamp) THEN
        RAISE EXCEPTION '预演后的名单、余额、设置、关联数据或版本已变化，已中止';
    END IF;
END \$\$;

-- 每条原始消费只产生一笔运营返还。形象与月卡资格沿用已取得的权益，不再退还其解锁成本。
CREATE TEMP TABLE _merit_refunds ON COMMIT DROP AS
SELECT gen_random_uuid() AS tx_id, r.* FROM ($REFUND_QUERY) r JOIN _reset_targets USING (player_id);
INSERT INTO economy.transactions(transaction_id, idempotency_key, request_hash, transaction_type, actor_id, created_at)
SELECT tx_id, refund_key, encode(sha256(convert_to(refund_key || '|' || player_id || '|' || asset_id || '|' || amount,'UTF8')),'hex'),
       'ops.reset_shop_refund', player_id, now() FROM _merit_refunds;
INSERT INTO economy.transaction_lines(transaction_id,line_no,player_id,asset_id,delta)
SELECT tx_id,0,player_id,asset_id,amount FROM _merit_refunds;

DELETE FROM economy.transient_idempotency WHERE player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM economy.reservations WHERE player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM economy.player_asset_instances WHERE owner_player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM economy.shop_daily_purchases WHERE player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM economy.player_asset_balances
WHERE player_id IN (SELECT player_id FROM _reset_targets) AND asset_id NOT IN ('item.gongde', 'item.gongde-bound');
INSERT INTO economy.player_asset_balances AS b (player_id,asset_id,variant,quantity,version,updated_at)
SELECT player_id,asset_id,'',sum(amount),1,now() FROM _merit_refunds GROUP BY player_id,asset_id
ON CONFLICT (player_id,asset_id,variant) DO UPDATE SET
    quantity=b.quantity+excluded.quantity, version=b.version+1, updated_at=now();

-- 名片查阅授权失效；领奖、兑换、月卡、签到和历史审计记录保留，避免重复发奖。
DELETE FROM social.loadout_inspect_grants WHERE viewer_id IN (SELECT player_id FROM _reset_targets)
    OR target_id IN (SELECT player_id FROM _reset_targets);

-- 成交、领取游标与限额仍归原账本管理，不能删除其他玩家的订单证据。仅撤掉当前挂单。
UPDATE market.npc_offers SET status='invalidated', updated_at=now()
WHERE player_id IN (SELECT player_id FROM _reset_targets) AND status='pending';
CREATE TEMP TABLE _reset_market ON COMMIT DROP AS
WITH cancelled AS (
    UPDATE market.orders SET status='cancelled',version=version+1,updated_at=now()
    WHERE owner_player_id IN (SELECT player_id FROM _reset_targets) AND status IN ('active','partially_filled')
    RETURNING asset_id, variant
) SELECT DISTINCT asset_id, variant FROM cancelled;

WITH live_stats AS (
    SELECT changed.asset_id, changed.variant,
        min(price) FILTER (WHERE side='sell') AS best_ask_price,
        coalesce(sum(quantity-filled_quantity) FILTER (WHERE side='sell'),0) AS ask_quantity,
        max(price) FILTER (WHERE side='buy') AS best_bid_price,
        coalesce(sum(quantity-filled_quantity) FILTER (WHERE side='buy'),0) AS bid_quantity
    FROM _reset_market changed
    LEFT JOIN market.orders o ON changed.asset_id=o.asset_id AND changed.variant=o.variant
        AND o.status IN ('active','partially_filled')
    GROUP BY changed.asset_id, changed.variant
)
UPDATE market.item_stats s SET best_ask_price=ls.best_ask_price, ask_quantity=ls.ask_quantity,
    best_bid_price=ls.best_bid_price, bid_quantity=ls.bid_quantity, updated_at=now()
FROM live_stats ls WHERE s.asset_id=ls.asset_id AND s.variant=ls.variant;
-- 只在整组均属于核对名单时才允许随宗主、队长解散宗门、队伍。
INSERT INTO social.zongmen_departures(zongmen_id,player_id,left_at,anchor_node_id)
SELECT m.zongmen_id,m.player_id,now(),z.anchor_node_id
FROM social.zongmen_members m JOIN social.zongmen z USING(zongmen_id)
WHERE m.player_id IN (SELECT player_id FROM _reset_targets)
   OR z.leader_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM social.zongmen_requests WHERE player_id IN (SELECT player_id FROM _reset_targets)
   OR zongmen_id IN (SELECT zongmen_id FROM social.zongmen WHERE leader_id IN (SELECT player_id FROM _reset_targets));
DELETE FROM social.zongmen_members WHERE player_id IN (SELECT player_id FROM _reset_targets)
   OR zongmen_id IN (SELECT zongmen_id FROM social.zongmen WHERE leader_id IN (SELECT player_id FROM _reset_targets));
UPDATE social.zongmen SET disbanded_at=now() WHERE disbanded_at IS NULL AND leader_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM social.party_invitations WHERE invitee_id IN (SELECT player_id FROM _reset_targets)
   OR inviter_id IN (SELECT player_id FROM _reset_targets)
   OR party_id IN (SELECT party_id FROM social.parties WHERE leader_id IN (SELECT player_id FROM _reset_targets));
DELETE FROM social.party_seekers WHERE player_id IN (SELECT player_id FROM _reset_targets);
-- 结束的会话及其收件箱由正常留存任务清理，不能删除同队其他成员尚未领取的结算。
DELETE FROM social.party_members WHERE player_id IN (SELECT player_id FROM _reset_targets)
   OR party_id IN (SELECT party_id FROM social.parties WHERE leader_id IN (SELECT player_id FROM _reset_targets));
DELETE FROM social.parties WHERE leader_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM social.friendships WHERE player_id IN (SELECT player_id FROM _reset_targets)
   OR friend_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM social.friend_requests WHERE requester_id IN (SELECT player_id FROM _reset_targets)
   OR target_id IN (SELECT player_id FROM _reset_targets);
-- 邀请里程碑含已发奖标记，保留关系以避免双方重新领奖。
DELETE FROM social.chat_messages WHERE sender_id IN (SELECT player_id FROM _reset_targets);
-- 清理已完成的派发记录和待重新生成的补算任务。
DELETE FROM platform.compute_jobs WHERE player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM platform.command_receipts WHERE player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM platform.section_flush_queue WHERE player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM platform.integration_outbox WHERE aggregate_id IN (SELECT player_id FROM _reset_targets);

-- 清除旧行动队列、租约、投影、分段与头。
DELETE FROM game.leaderboard_ranks WHERE player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM game.player_runtime_leases WHERE player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM game.player_action_queue WHERE player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM game.player_projection WHERE player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM game.player_state_sections WHERE player_id IN (SELECT player_id FROM _reset_targets);
DELETE FROM game.player_state_heads WHERE player_id IN (SELECT player_id FROM _reset_targets);

-- 只吊销目标账号的旧会话。
DELETE FROM identity.auth_sessions WHERE account_id IN (SELECT account_id FROM _reset_targets);

-- 以当前版本的完整八分段重建，正式服的普通加载路径即可读回形象和月卡。
INSERT INTO game.player_state_sections(player_id,section_kind,section_version,schema_version,codec,payload,
                                       raw_bytes,stored_bytes,checksum,updated_at)
SELECT s.player_id,s.section_kind,t.state_version,t.schema_version,s.codec,decode(s.payload_hex,'hex'),
       s.raw_bytes,length(s.payload_hex)/2,s.checksum,now()
FROM _new_sections s JOIN _reset_targets t USING(player_id);
INSERT INTO game.player_state_heads(player_id,state_version,schema_version,last_simulated_at,
                                    game_data_fingerprint,checksum,updated_at)
SELECT player_id,state_version,schema_version,last_simulated_at,fingerprint,checksum,now() FROM _reset_targets;
INSERT INTO game.player_projection(player_id,realm_rank,avatar,current_node_id,presence,offline_since,
                                   monthly_card_expires_at,last_active_at,projection_version,updated_at)
SELECT t.player_id,t.realm_rank,convert_from(decode(t.avatar_hex,'hex'),'UTF8'),convert_from(decode(t.node_hex,'hex'),'UTF8'),
       'offline',t.last_simulated_at,m.expires_at,t.last_simulated_at,t.state_version,now()
FROM _reset_targets t LEFT JOIN game.player_monthly_cards m USING(player_id);
COMMIT;
SQL
}
