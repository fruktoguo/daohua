-- 仅用于本地 schema 初始化完成后的权限收敛；用数据库管理员执行。
-- 权限组不持有登录凭据，由本地独立登录角色继承。
BEGIN;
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
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA identity, game, economy, market, platform, social TO daohua_api;
GRANT USAGE ON SCHEMA identity, game, platform TO daohua_worker;
REVOKE USAGE ON SCHEMA economy, market, social FROM daohua_worker;
GRANT SELECT ON platform.schema_version TO daohua_api, daohua_worker;
GRANT SELECT, INSERT, UPDATE ON game.arena_states TO daohua_api;
GRANT SELECT, INSERT, DELETE ON game.arena_replays TO daohua_api;
GRANT SELECT, INSERT ON game.arena_rewards TO daohua_api;
REVOKE ALL PRIVILEGES ON game.arena_states, game.arena_replays, game.arena_rewards FROM daohua_worker;
-- API 当前内置刷盘、outbox 和 retention worker，所以同时需要其运行权限。
GRANT SELECT, INSERT, UPDATE, DELETE ON identity.accounts, identity.players,
    identity.auth_sessions, identity.audit_events, identity.data_protection_keys,
    identity.account_risk_signals, identity.account_risk_events, platform.account_risk_policy, platform.account_risk_key,
    game.player_state_heads, game.player_state_sections, game.player_action_queue,
    game.player_runtime_leases, game.player_projection, game.leaderboard_snapshots, game.leaderboard_ranks, game.node_buildings, game.dongfu, game.lingtian_slots, game.duel_logs, game.player_daily_checkins, game.player_monthly_cards,
    economy.player_asset_balances, economy.player_asset_instances, economy.transactions,
    economy.transaction_lines, economy.reservations, economy.shop_daily_purchases, economy.shop_weekly_purchases, economy.transient_idempotency,
    economy.redeem_batches, economy.redeem_codes, economy.player_redeem_claims,
    market.partition_leases, market.orders, market.trades, market.item_stats, market.settlement_claims, market.settlement_cursors,
    market.npc_offers, market.npc_bailout_daily_usage, market.npc_virtual_pool,
    market.auction_lots, market.auction_bids, market.auction_shop_windows, market.auction_shop_purchases,
    platform.section_flush_queue, platform.integration_outbox, platform.command_receipts, platform.compute_jobs,
    social.friend_requests, social.friendships, social.parties, social.party_members,
    social.party_sessions, social.party_session_inbox, social.party_invitations, social.party_seekers, social.doudizhu_games,
    social.player_invitations, social.chat_messages,
    social.broadcast_mails, social.player_mail_states, social.player_mails, social.scheduled_mails, social.player_stickers,
    social.chat_image_uploads, social.chat_image_upload_events,
    social.guide_posts, social.guide_daily_quotas, social.guide_post_views, social.guide_post_likes,
    social.guide_post_unlocks, social.guide_post_tips, social.loadout_inspect_grants,
    social.forum_comments, social.forum_general_daily_quotas, social.forum_general_weekly_quotas, social.forum_question_reward_pairs,
    social.player_card_access_accounts, social.zongmen, social.zongmen_members, social.zongmen_requests, social.zongmen_departures TO daohua_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON game.player_state_heads, game.player_state_sections, game.player_action_queue,
    game.player_projection, platform.section_flush_queue, platform.integration_outbox TO daohua_worker;
REVOKE ALL PRIVILEGES ON game.dongfu, game.lingtian_slots, game.duel_logs, game.player_daily_checkins, game.player_monthly_cards,
    social.friend_requests, social.friendships, social.parties, social.party_members,
    social.party_sessions, social.party_invitations, social.party_seekers,
    social.player_invitations, social.chat_messages,
    social.broadcast_mails, social.player_mail_states, social.player_mails, social.scheduled_mails, social.player_stickers,
    social.chat_image_uploads, social.chat_image_upload_events FROM daohua_worker;
GRANT SELECT, INSERT, DELETE ON social.chat_message_likes TO daohua_api;
-- 独立 worker 需要身份行锁而不是身份 DML；审计只供 outbox 首次插入与 event_id 幂等。
ALTER FUNCTION game.lock_player_for_section_flush(uuid) OWNER TO daohua_bootstrap;
REVOKE ALL ON FUNCTION game.lock_player_for_section_flush(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION game.lock_player_for_section_flush(uuid) TO daohua_api, daohua_worker;
GRANT INSERT (event_id, actor_id, event_type, target_id, payload, occurred_at),
    SELECT (event_id) ON identity.audit_events TO daohua_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA identity, game, economy, market, platform, social TO daohua_api;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA identity, game, platform TO daohua_worker;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA economy, market, social FROM daohua_worker;
-- metrics 只读取 PostgreSQL 统计，不获得账号、密钥、玩家载荷或账本的 SELECT。
GRANT pg_read_all_stats TO daohua_metrics;
-- 归档脚本需要创建月分区；仅开放两个归档所在 schema 及对应热表。
GRANT USAGE, CREATE ON SCHEMA identity, market TO daohua_archive;
GRANT SELECT, DELETE ON identity.audit_events, market.trades TO daohua_archive;
-- schema 所有权由不可登录的 bootstrap 组持有；运行角色没有 DDL 权限。
DO $owners$
DECLARE object_record record;
BEGIN
    FOR object_record IN SELECT schemaname, tablename FROM pg_tables
        WHERE schemaname IN ('identity','game','economy','market','platform','social')
            AND tablename NOT LIKE '%\_archive%' ESCAPE '\' LOOP
        EXECUTE format('ALTER TABLE %I.%I OWNER TO daohua_bootstrap', object_record.schemaname, object_record.tablename);
    END LOOP;
END
$owners$;
ALTER SCHEMA identity OWNER TO daohua_bootstrap;
ALTER SCHEMA game OWNER TO daohua_bootstrap;
ALTER SCHEMA economy OWNER TO daohua_bootstrap;
ALTER SCHEMA market OWNER TO daohua_bootstrap;
ALTER SCHEMA platform OWNER TO daohua_bootstrap;
ALTER SCHEMA social OWNER TO daohua_bootstrap;
COMMIT;
