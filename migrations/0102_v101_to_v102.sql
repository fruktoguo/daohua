-- 停写备份后补齐组队检查点的成员储灵。玩家分段字段可缺省，只推进标签。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.player_state_heads, game.player_state_sections,
    platform.section_flush_queue, social.party_sessions, social.party_session_inbox IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual = 102 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 101 THEN
        RAISE EXCEPTION '0102 需要数据库 v101，实际为 %', actual;
    END IF;
    IF EXISTS (SELECT 1 FROM game.player_state_heads WHERE schema_version <> 70)
       OR EXISTS (SELECT 1 FROM game.player_state_sections WHERE schema_version <> 70)
       OR EXISTS (SELECT 1 FROM platform.section_flush_queue WHERE schema_version <> 70) THEN
        RAISE EXCEPTION '0102 需要玩家状态头、分段与刷写队列标签均为 v70';
    END IF;

    -- 终局结算未消费时，成员上线仍会从同一检查点投影战斗状态。
    IF EXISTS (SELECT FROM social.party_sessions s WHERE runtime_state IS NOT NULL
        AND (s.ended_at IS NULL OR EXISTS (SELECT FROM social.party_session_inbox i
            WHERE i.session_id = s.session_id AND i.consumed_at IS NULL))
        AND (jsonb_typeof(runtime_state #> '{spec,members}') IS DISTINCT FROM 'array'
            OR runtime_state #> '{spec,members}' = '[]'::jsonb OR runtime_state ? 'memberMana')) THEN
        RAISE EXCEPTION '0102 进行中或待结算组队检查点缺少冻结成员或已存在储灵，请先核查';
    END IF;
    UPDATE social.party_sessions s SET runtime_state = jsonb_set(runtime_state, '{memberMana}', (
        SELECT jsonb_agg(jsonb_build_object('jindanMana', 0, 'fabaoMana', 0) ORDER BY n)
        FROM jsonb_array_elements(runtime_state #> '{spec,members}') WITH ORDINALITY AS member(m,n)
    )) WHERE runtime_state IS NOT NULL
        AND (s.ended_at IS NULL OR EXISTS (SELECT FROM social.party_session_inbox i
            WHERE i.session_id = s.session_id AND i.consumed_at IS NULL));

    UPDATE game.player_state_heads SET schema_version = 71 WHERE schema_version = 70;
    UPDATE game.player_state_sections SET schema_version = 71 WHERE schema_version = 70;
    UPDATE platform.section_flush_queue SET schema_version = 71 WHERE schema_version = 70;
    INSERT INTO platform.schema_version(version, applied_at) VALUES (102, now());
END $$;
COMMIT;
