-- 停写备份后执行同名 .mjs。SQL 单独执行只允许空库或已完成重试。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.player_runtime_leases, game.player_state_heads,
    game.player_state_sections, game.player_action_queue, platform.section_flush_queue,
    platform.compute_jobs, platform.integration_outbox, economy.player_asset_balances,
    economy.player_asset_instances, economy.reservations, economy.redeem_batches,
    market.orders, market.npc_offers, market.auction_lots, market.npc_virtual_pool, market.item_stats,
    social.party_sessions, social.party_session_inbox, social.party_members, game.arena_states,
    social.broadcast_mails, social.player_mails, social.scheduled_mails IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE jindan_map(old_id text PRIMARY KEY, new_id text UNIQUE NOT NULL) ON COMMIT DROP;
CREATE TEMP VIEW jindan_heads AS
SELECT player_id, encode(sha256(convert_to(string_agg(
    section_kind || ':' || section_version || ':' || checksum, '|' ORDER BY section_kind COLLATE "C"), 'UTF8')), 'hex') AS checksum
FROM game.player_state_sections GROUP BY player_id;

-- 与 PostgresSectionRepository 一致：只有严格更新的 pending 可以覆盖已落盘分段。
CREATE TEMP VIEW jindan_sections AS
SELECT 'section' AS kind, ctid AS tid, player_id, section_kind, section_version AS version,
       codec, raw_bytes, checksum, payload, false AS dead FROM game.player_state_sections
UNION ALL
SELECT 'queue', ctid, player_id, section_kind, state_version, codec, raw_bytes, checksum, payload,
       status = 'dead' FROM platform.section_flush_queue;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
    pattern text := '^equipment[.]jindan-(0[1-9]|[1-3][0-9]|4[0-4])$';
BEGIN
    IF actual = 110 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 109 THEN RAISE EXCEPTION '0110 需要数据库 v109'; END IF;
    IF EXISTS (SELECT FROM game.player_runtime_leases WHERE lease_until > clock_timestamp())
       OR EXISTS (SELECT FROM platform.compute_jobs WHERE status <> 'succeeded') THEN
        RAISE EXCEPTION '0110 需释放租约、排空未完成补算并核对死信';
    END IF;
    IF EXISTS (SELECT FROM jindan_sections GROUP BY player_id, section_kind
               HAVING max(version) FILTER (WHERE NOT dead) IS NULL
                   OR max(version) FILTER (WHERE dead) >= max(version) FILTER (WHERE NOT dead))
       OR EXISTS (SELECT FROM jindan_sections WHERE NOT dead GROUP BY player_id, section_kind, version
                  HAVING count(DISTINCT checksum) > 1) THEN
        RAISE EXCEPTION '0110 需要先修复未覆盖的刷盘死信或同版本冲突';
    END IF;
    IF EXISTS (SELECT FROM jindan_sections WHERE NOT dead GROUP BY player_id
               HAVING array_agg(DISTINCT section_kind::text ORDER BY section_kind::text) <>
                   ARRAY['action_queue','buffs','combat','duel','loadout','progression','settings','world'])
       OR EXISTS (SELECT FROM game.player_state_sections s JOIN game.player_state_heads h USING (player_id)
                  GROUP BY player_id HAVING count(*) <> 8 OR max(s.section_version) > max(h.state_version)) THEN
        RAISE EXCEPTION '0110 角色分段不完整或版本越界';
    END IF;
    IF EXISTS (SELECT FROM game.player_state_heads WHERE schema_version <> 74)
       OR EXISTS (SELECT FROM game.player_state_sections WHERE schema_version <> 74 OR stored_bytes <> length(payload))
       OR EXISTS (SELECT FROM platform.section_flush_queue WHERE schema_version <> 74)
       OR EXISTS (SELECT FROM jindan_heads s FULL JOIN game.player_state_heads h USING (player_id)
                  WHERE h.checksum IS DISTINCT FROM s.checksum) THEN
        RAISE EXCEPTION '0110 玩家标签、长度或提交头校验失败';
    END IF;
    -- 交易条款不能擅改。原服完成交易或撤单、解冻后再改余额。历史成交和流水不改写。
    IF EXISTS (SELECT FROM market.orders WHERE status IN ('active','partially_filled') AND asset_id ~ pattern)
       OR EXISTS (SELECT FROM economy.reservations WHERE status = 'active' AND asset_id ~ pattern)
       OR EXISTS (SELECT FROM market.npc_offers WHERE status IN ('pending','accepting') AND asset_id ~ pattern)
       OR EXISTS (SELECT FROM market.auction_lots WHERE status = 'active' AND asset_id ~ pattern) THEN
        RAISE EXCEPTION '0110 存在金丹装备在途交易，请先撤单或结算并核对冻结资产';
    END IF;
    IF EXISTS (SELECT FROM game.arena_states WHERE state_key LIKE 'cup:%' AND (payload->>'finished')::boolean IS NOT TRUE
               AND payload::text LIKE '%equipment.jindan-%') THEN
        RAISE EXCEPTION '0110 需先完成持有金丹装备镜像的竞技场赛事';
    END IF;
    IF EXISTS (SELECT FROM social.party_sessions s WHERE (s.ended_at IS NULL OR EXISTS
               (SELECT FROM social.party_session_inbox i WHERE i.session_id = s.session_id AND i.consumed_at IS NULL))
               AND (spec::text LIKE '%jindan-%' OR runtime_state::text LIKE '%jindan-%'))
       OR EXISTS (SELECT FROM social.party_session_inbox WHERE consumed_at IS NULL AND payload::text LIKE '%jindan-%')
       OR EXISTS (SELECT FROM platform.integration_outbox WHERE delivered_at IS NULL
                  AND position(convert_to('jindan-', 'UTF8') in payload) > 0) THEN
        RAISE EXCEPTION '0110 需先结束并结算相关队伍，排空相关收件箱及发件箱';
    END IF;
END $$;

-- 0110 离线转换入口

-- 仅替换完整 ID 的 JSON 字符串，不改相似名称和尾缀。供行动投影与外部预设使用。
CREATE FUNCTION pg_temp.jindan_ids(doc text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE m record;
BEGIN
    FOR m IN SELECT * FROM jindan_map LOOP
        doc := replace(doc, to_json(m.old_id)::text, to_json(m.new_id)::text);
    END LOOP;
    RETURN doc;
END $$;

DO $$
BEGIN
    IF (SELECT max(version) FROM platform.schema_version) = 110 THEN RETURN; END IF;
    IF current_setting('daohua.jindan_converted', true) IS DISTINCT FROM 'yes' OR (SELECT count(*) FROM jindan_map) <> 24 THEN
        IF EXISTS (SELECT FROM identity.players) OR EXISTS (SELECT FROM market.npc_virtual_pool) OR EXISTS (SELECT FROM market.item_stats)
           OR EXISTS (SELECT FROM economy.redeem_batches) OR EXISTS (SELECT FROM social.broadcast_mails)
           OR EXISTS (SELECT FROM social.scheduled_mails) OR EXISTS (SELECT FROM social.player_mails)
           OR EXISTS (SELECT FROM game.arena_states) THEN
            RAISE EXCEPTION '0110 非空库必须执行 node migrations/0110_v109_to_v110.mjs';
        END IF;
    END IF;
    -- 实例、邮件或奖品改号可能导致同一载荷内重复领用或覆盖，交由人工对账。
    IF EXISTS (SELECT FROM economy.player_asset_instances WHERE definition_id IN (SELECT old_id FROM jindan_map)
               OR state::text <> pg_temp.jindan_ids(state::text))
       OR EXISTS (SELECT FROM economy.redeem_batches WHERE rewards::text <> pg_temp.jindan_ids(rewards::text))
       OR EXISTS (SELECT FROM social.player_mails WHERE NOT is_claimed AND attachments::text <> pg_temp.jindan_ids(attachments::text))
       OR EXISTS (SELECT FROM social.broadcast_mails WHERE revoked_at IS NULL AND attachments::text <> pg_temp.jindan_ids(attachments::text))
       OR EXISTS (SELECT FROM social.scheduled_mails WHERE attachments::text <> pg_temp.jindan_ids(attachments::text)) THEN
        RAISE EXCEPTION '0110 涉及实例、兑换奖励或邮件附件，须人工核对并转换';
    END IF;
    -- 同一强化变体合并前拒绝非整数或超过 double 安全整数范围的数量。
    IF EXISTS (SELECT FROM economy.player_asset_balances b JOIN jindan_map m ON b.asset_id IN (m.old_id,m.new_id)
               GROUP BY player_id, m.new_id, variant HAVING bool_or(quantity <> trunc(quantity)) OR sum(quantity) > 9007199254740991)
       OR EXISTS (SELECT FROM market.npc_virtual_pool b JOIN jindan_map m ON b.asset_id IN (m.old_id,m.new_id)
               GROUP BY m.new_id, variant HAVING bool_or(quantity <> trunc(quantity)) OR sum(quantity) > 9007199254740991) THEN
        RAISE EXCEPTION '0110 余额异常，拒绝有损合并';
    END IF;
    WITH moved AS (
        DELETE FROM economy.player_asset_balances b USING jindan_map m WHERE b.asset_id = m.old_id
        RETURNING b.player_id, m.new_id, b.variant, b.quantity, b.version
    )
    INSERT INTO economy.player_asset_balances AS b (player_id, asset_id, variant, quantity, version, updated_at)
    SELECT player_id, new_id, variant, quantity, version + 1, now() FROM moved
    ON CONFLICT (player_id, asset_id, variant) DO UPDATE SET quantity = b.quantity + excluded.quantity,
        version = greatest(b.version + 1, excluded.version), updated_at = now();
    WITH moved AS (
        DELETE FROM market.npc_virtual_pool b USING jindan_map m WHERE b.asset_id = m.old_id
        RETURNING m.new_id, b.variant, b.quantity
    )
    INSERT INTO market.npc_virtual_pool AS b (asset_id, variant, quantity, updated_at)
    SELECT new_id, variant, quantity, now() FROM moved
    ON CONFLICT (asset_id, variant) DO UPDATE SET quantity = b.quantity + excluded.quantity, updated_at = now();

    -- 旧品种不再出现在盘口缓存中；成交、持仓、不可变流水不依赖这张派生表。
    DELETE FROM market.item_stats WHERE asset_id IN (SELECT old_id FROM jindan_map);
    UPDATE game.player_action_queue q SET action_id = coalesce((SELECT new_id FROM jindan_map WHERE old_id = q.action_id), q.action_id),
        action_payload = convert_to(pg_temp.jindan_ids(convert_from(action_payload,'UTF8')),'UTF8')
        WHERE action_id LIKE 'forge.jindan-%' OR position(convert_to('jindan-', 'UTF8') in action_payload) > 0;
    UPDATE social.party_members SET ready_preset = pg_temp.jindan_ids(ready_preset::text)::jsonb
        WHERE ready_preset::text LIKE '%jindan-%';
    UPDATE game.arena_states SET payload = pg_temp.jindan_ids(payload::text)::json WHERE payload::text LIKE '%jindan-%';
    UPDATE game.player_state_heads h SET checksum = s.checksum FROM jindan_heads s
        WHERE h.player_id = s.player_id AND h.checksum <> s.checksum;
    UPDATE game.player_state_heads SET schema_version = 75;
    UPDATE game.player_state_sections SET schema_version = 75;
    UPDATE platform.section_flush_queue SET schema_version = 75;
    INSERT INTO platform.schema_version(version, applied_at) VALUES (110, now());
END $$;
DROP VIEW pg_temp.jindan_heads;
DROP VIEW pg_temp.jindan_sections;
DROP FUNCTION pg_temp.jindan_ids(text);
COMMIT;
