-- v97 -> v98：双极单层方向状态转为一级层数。有存档时须停写备份后运行同名 .mjs。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.player_runtime_leases, game.player_state_heads,
    game.player_state_sections, platform.section_flush_queue, social.party_sessions,
    social.party_session_inbox IN SHARE ROW EXCLUSIVE MODE;

-- 提交头只覆盖已落盘分段，不混入待刷盘或死信版本。
CREATE TEMP VIEW shuangji_heads AS
SELECT player_id, encode(sha256(convert_to(string_agg(
    section_kind || ':' || section_version || ':' || checksum, '|' ORDER BY section_kind COLLATE "C"), 'UTF8')), 'hex') AS checksum
FROM game.player_state_sections GROUP BY player_id;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
    expected integer := CASE actual WHEN 97 THEN 67 WHEN 98 THEN 68 END;
BEGIN
    IF expected IS NULL THEN
        RAISE EXCEPTION '0098 需要数据库 v97（或重试时 v98），实际为 %', actual;
    END IF;
    IF EXISTS (SELECT FROM game.player_runtime_leases WHERE lease_until > clock_timestamp()) THEN
        RAISE EXCEPTION '0098 需要停服并等待玩家租约释放';
    END IF;
    IF EXISTS (SELECT FROM game.player_state_heads WHERE schema_version <> expected)
       OR EXISTS (SELECT FROM game.player_state_sections WHERE schema_version <> expected)
       OR EXISTS (SELECT FROM platform.section_flush_queue WHERE schema_version <> expected) THEN
        RAISE EXCEPTION '0098 玩家分段标签与库版本不一致，拒绝推进';
    END IF;
    IF EXISTS (SELECT FROM shuangji_heads s LEFT JOIN game.player_state_heads h USING (player_id)
               WHERE h.checksum IS DISTINCT FROM s.checksum) THEN
        RAISE EXCEPTION '0098 玩家提交头校验失败，拒绝改档';
    END IF;
END $$;

-- 0098 离线转换入口

DO $$ BEGIN
    IF (SELECT max(version) FROM platform.schema_version) = 97
       AND current_setting('daohua.shuangji_converted', true) IS DISTINCT FROM 'yes'
       AND (EXISTS (SELECT FROM game.player_state_sections WHERE section_kind IN ('combat', 'action_queue'))
         OR EXISTS (SELECT FROM platform.section_flush_queue WHERE section_kind IN ('combat', 'action_queue'))
         OR EXISTS (SELECT FROM social.party_sessions WHERE spec::text LIKE '%buff.shuangji-%' OR runtime_state::text LIKE '%buff.shuangji-%')
         OR EXISTS (SELECT FROM social.party_session_inbox WHERE consumed_at IS NULL AND payload::text LIKE '%buff.shuangji-%')) THEN
        RAISE EXCEPTION '0098 需停写并备份后运行 node migrations/0098_v97_to_v98.mjs，不能仅改标签';
    END IF;
END $$;

UPDATE game.player_state_heads h SET checksum = s.checksum FROM shuangji_heads s
WHERE h.player_id = s.player_id AND h.checksum <> s.checksum;
DROP VIEW pg_temp.shuangji_heads;
UPDATE game.player_state_heads SET schema_version = 68 WHERE schema_version = 67;
UPDATE game.player_state_sections SET schema_version = 68 WHERE schema_version = 67;
UPDATE platform.section_flush_queue SET schema_version = 68 WHERE schema_version = 67;
INSERT INTO platform.schema_version(version, applied_at) VALUES (98, now()) ON CONFLICT (version) DO NOTHING;
COMMIT;
