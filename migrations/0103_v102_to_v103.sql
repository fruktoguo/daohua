-- v102 -> v103：转换法宝持续态、减速及镜像面板。有存档时须停写备份后运行同名 .mjs。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.player_runtime_leases, game.player_state_heads,
    game.player_state_sections, platform.section_flush_queue, social.party_sessions,
    social.party_session_inbox IN SHARE ROW EXCLUSIVE MODE;

-- 提交头只覆盖已落盘分段，不混入待刷盘或死信版本。
CREATE TEMP VIEW fabao_heads AS
SELECT player_id, encode(sha256(convert_to(string_agg(
    section_kind || ':' || section_version || ':' || checksum, '|' ORDER BY section_kind COLLATE "C"), 'UTF8')), 'hex') AS checksum
FROM game.player_state_sections GROUP BY player_id;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
    expected integer := CASE actual WHEN 102 THEN 71 WHEN 103 THEN 72 END;
BEGIN
    IF expected IS NULL THEN
        RAISE EXCEPTION '0103 需要数据库 v102（或重试时 v103），实际为 %', actual;
    END IF;
    IF EXISTS (SELECT FROM game.player_runtime_leases WHERE lease_until > clock_timestamp()) THEN
        RAISE EXCEPTION '0103 需要停服并等待玩家租约释放';
    END IF;
    IF EXISTS (SELECT FROM game.player_state_heads WHERE schema_version <> expected)
       OR EXISTS (SELECT FROM game.player_state_sections WHERE schema_version <> expected)
       OR EXISTS (SELECT FROM platform.section_flush_queue WHERE schema_version <> expected) THEN
        RAISE EXCEPTION '0103 玩家分段标签与库版本不一致，拒绝推进';
    END IF;
    IF EXISTS (SELECT FROM fabao_heads s LEFT JOIN game.player_state_heads h USING (player_id)
               WHERE h.checksum IS DISTINCT FROM s.checksum) THEN
        RAISE EXCEPTION '0103 玩家提交头校验失败，拒绝改档';
    END IF;
    -- 成员消费终局结算仍会校验已结束会话的检查点，不能只处理战斗中的队伍。
    IF EXISTS (SELECT FROM social.party_sessions s WHERE s.runtime_state IS NOT NULL
        AND (s.ended_at IS NULL OR EXISTS (SELECT FROM social.party_session_inbox i
            WHERE i.session_id = s.session_id AND i.consumed_at IS NULL))
        AND (jsonb_typeof(s.runtime_state->'memberMana') IS DISTINCT FROM 'array'
            OR jsonb_typeof(s.runtime_state #> '{spec,members}') IS DISTINCT FROM 'array'
            OR jsonb_array_length(s.runtime_state->'memberMana') <> jsonb_array_length(s.runtime_state #> '{spec,members}')))
       OR EXISTS (SELECT FROM social.party_session_inbox i JOIN social.party_sessions s USING (session_id)
           WHERE i.consumed_at IS NULL AND s.runtime_state IS NULL) THEN
        RAISE EXCEPTION '0103 组队会话缺少有效检查点或成员储灵不完整';
    END IF;
END $$;

-- 0103 离线转换入口

DO $$ BEGIN
    IF (SELECT max(version) FROM platform.schema_version) = 102
       AND current_setting('daohua.fabao_converted', true) IS DISTINCT FROM 'yes'
       AND (EXISTS (SELECT FROM game.player_state_sections WHERE section_kind IN ('combat', 'action_queue'))
         OR EXISTS (SELECT FROM platform.section_flush_queue WHERE section_kind IN ('combat', 'action_queue'))
         OR EXISTS (SELECT FROM social.party_sessions WHERE ended_at IS NULL)
         OR EXISTS (SELECT FROM social.party_session_inbox WHERE consumed_at IS NULL)) THEN
        RAISE EXCEPTION '0103 需停写并备份后运行 node migrations/0103_v102_to_v103.mjs，不能仅改标签';
    END IF;
END $$;

UPDATE game.player_state_heads h SET checksum = s.checksum FROM fabao_heads s
WHERE h.player_id = s.player_id AND h.checksum <> s.checksum;
DROP VIEW pg_temp.fabao_heads;
UPDATE game.player_state_heads SET schema_version = 72 WHERE schema_version = 71;
UPDATE game.player_state_sections SET schema_version = 72 WHERE schema_version = 71;
UPDATE platform.section_flush_queue SET schema_version = 72 WHERE schema_version = 71;
INSERT INTO platform.schema_version(version, applied_at) VALUES (103, now()) ON CONFLICT (version) DO NOTHING;
COMMIT;
