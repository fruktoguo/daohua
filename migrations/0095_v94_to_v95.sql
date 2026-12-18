-- v94 -> v95：双极转换只保存一层方向状态。停写备份后运行同名 .mjs，会在同一事务内执行本文件。
-- PostgreSQL 不能解码 br-json；直接执行 SQL 仅允许无待转换载荷的库，严禁跳过离线转换只改标签。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.player_runtime_leases, game.player_state_heads,
    game.player_state_sections, platform.section_flush_queue, social.party_sessions,
    social.party_session_inbox IN SHARE ROW EXCLUSIVE MODE;

-- 提交头只覆盖已落盘分段，不能混入刷盘队列；顺序和分隔符与 SectionCodec.ComputeHeadChecksum 一致。
CREATE TEMP VIEW shuangji_heads AS
SELECT player_id, encode(sha256(convert_to(string_agg(
    section_kind || ':' || section_version || ':' || checksum, '|' ORDER BY section_kind COLLATE "C"), 'UTF8')), 'hex') AS checksum
FROM game.player_state_sections GROUP BY player_id;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
    expected integer := CASE actual WHEN 94 THEN 65 WHEN 95 THEN 66 END;
BEGIN
    IF actual IS NULL OR actual NOT IN (94, 95) THEN
        RAISE EXCEPTION '0095 需要数据库 v94（或重试时 v95），实际为 %', actual;
    END IF;
    IF EXISTS (SELECT FROM game.player_runtime_leases WHERE lease_until > clock_timestamp()) THEN
        RAISE EXCEPTION '0095 需要停服并等待玩家租约释放';
    END IF;
    IF EXISTS (SELECT FROM game.player_state_heads WHERE schema_version <> expected)
       OR EXISTS (SELECT FROM game.player_state_sections WHERE schema_version <> expected)
       OR EXISTS (SELECT FROM platform.section_flush_queue WHERE schema_version <> expected) THEN
        RAISE EXCEPTION '0095 玩家分段标签与库版本不一致，拒绝推进';
    END IF;
    IF EXISTS (SELECT FROM shuangji_heads s LEFT JOIN game.player_state_heads h USING (player_id)
               WHERE h.checksum IS DISTINCT FROM s.checksum) THEN
        RAISE EXCEPTION '0095 玩家提交头校验失败，拒绝改档';
    END IF;
END $$;

-- 0095 离线转换入口

DO $$ BEGIN
    IF (SELECT max(version) FROM platform.schema_version) = 94
       AND current_setting('daohua.shuangji_converted', true) IS DISTINCT FROM 'yes'
       AND (EXISTS (SELECT FROM game.player_state_sections WHERE section_kind IN ('combat', 'action_queue', 'loadout'))
         OR EXISTS (SELECT FROM platform.section_flush_queue WHERE section_kind IN ('combat', 'action_queue', 'loadout'))
         OR EXISTS (SELECT FROM social.party_sessions WHERE spec::text LIKE '%buff.shuangji-%' OR runtime_state::text LIKE '%buff.shuangji-%')
         OR EXISTS (SELECT FROM social.party_session_inbox WHERE consumed_at IS NULL AND payload::text LIKE '%buff.shuangji-%')) THEN
        RAISE EXCEPTION '0095 需停写并备份后运行 node migrations/0095_v94_to_v95.mjs，不能仅改标签';
    END IF;
END $$;

UPDATE game.player_state_heads h SET checksum = s.checksum FROM shuangji_heads s
WHERE h.player_id = s.player_id AND h.checksum <> s.checksum;
DROP VIEW pg_temp.shuangji_heads;
UPDATE game.player_state_heads SET schema_version = 66 WHERE schema_version = 65;
UPDATE game.player_state_sections SET schema_version = 66 WHERE schema_version = 65;
UPDATE platform.section_flush_queue SET schema_version = 66 WHERE schema_version = 65;
INSERT INTO platform.schema_version(version, applied_at) VALUES (95, now()) ON CONFLICT (version) DO NOTHING;
COMMIT;
