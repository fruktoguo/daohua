-- 金丹战内被动：停写备份后运行同名 .mjs，Brotli 分段不能直接改标签。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.player_runtime_leases, game.player_state_heads,
    game.player_state_sections, platform.section_flush_queue, platform.compute_jobs,
    social.party_sessions, social.party_session_inbox IN SHARE ROW EXCLUSIVE MODE;

-- 提交头只取正式分段，不把待刷盘和死信混入。
CREATE TEMP VIEW passive_heads AS
SELECT player_id, encode(sha256(convert_to(string_agg(
    section_kind || ':' || section_version || ':' || checksum, '|' ORDER BY section_kind COLLATE "C"), 'UTF8')), 'hex') AS checksum
FROM game.player_state_sections GROUP BY player_id;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
    expected integer := CASE actual WHEN 110 THEN 75 WHEN 111 THEN 76 END;
BEGIN
    IF expected IS NULL THEN RAISE EXCEPTION '0111 需要数据库 v110 或已完成的 v111'; END IF;
    IF EXISTS (SELECT FROM game.player_state_heads WHERE schema_version <> expected)
       OR EXISTS (SELECT FROM game.player_state_sections WHERE schema_version <> expected OR stored_bytes <> length(payload))
       OR EXISTS (SELECT FROM platform.section_flush_queue WHERE schema_version <> expected)
       OR EXISTS (SELECT FROM passive_heads s FULL JOIN game.player_state_heads h USING (player_id)
                  WHERE h.checksum IS DISTINCT FROM s.checksum) THEN
        RAISE EXCEPTION '0111 玩家标签、存储长度或提交头不一致';
    END IF;
    IF actual = 111 THEN RETURN; END IF;
    IF EXISTS (SELECT FROM game.player_runtime_leases WHERE lease_until > clock_timestamp())
       OR EXISTS (SELECT FROM platform.section_flush_queue WHERE lease_until > clock_timestamp())
       OR EXISTS (SELECT FROM platform.compute_jobs WHERE status <> 'succeeded') THEN
        RAISE EXCEPTION '0111 需先停写、释放租约并排空未完成补算';
    END IF;
END $$;

-- 0111 离线转换入口

DO $$ BEGIN
    -- 新明灭沿用旧 ID，已完成的库必须跳过转换。
    IF (SELECT max(version) FROM platform.schema_version) = 111 THEN RETURN; END IF;
    IF current_setting('daohua.jindan_passives_converted', true) IS DISTINCT FROM 'yes'
       AND (EXISTS (SELECT FROM game.player_state_sections)
         OR EXISTS (SELECT FROM platform.section_flush_queue)
         OR EXISTS (SELECT FROM social.party_sessions WHERE ended_at IS NULL)
         OR EXISTS (SELECT FROM social.party_session_inbox WHERE consumed_at IS NULL)) THEN
        RAISE EXCEPTION '0111 有存档时须执行 node migrations/0111_v110_to_v111.mjs，不得单独改标签';
    END IF;
    UPDATE game.player_state_heads h SET checksum = s.checksum FROM passive_heads s
        WHERE h.player_id = s.player_id AND h.checksum <> s.checksum;
    UPDATE game.player_state_heads SET schema_version = 76;
    UPDATE game.player_state_sections SET schema_version = 76;
    UPDATE platform.section_flush_queue SET schema_version = 76;
    INSERT INTO platform.schema_version(version, applied_at) VALUES (111, now());
END $$;
DROP VIEW pg_temp.passive_heads;
COMMIT;
