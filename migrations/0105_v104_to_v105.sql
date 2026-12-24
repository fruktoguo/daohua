-- 双境与元神；新增字段均可缺省，不改写历史载荷。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.player_state_heads, game.player_state_sections,
    platform.section_flush_queue IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual = 105 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 104 THEN
        RAISE EXCEPTION '0105 需要数据库 v104，实际为 %', actual;
    END IF;
    IF EXISTS (SELECT 1 FROM game.player_state_heads WHERE schema_version <> 73)
       OR EXISTS (SELECT 1 FROM game.player_state_sections WHERE schema_version <> 73)
       OR EXISTS (SELECT 1 FROM platform.section_flush_queue WHERE schema_version <> 73) THEN
        RAISE EXCEPTION '0105 需要玩家状态头、分段与刷写队列标签均为 v73';
    END IF;

    ALTER TABLE social.party_members ADD COLUMN bring_yuanshen boolean NOT NULL DEFAULT false;
    UPDATE game.player_state_heads SET schema_version = 74 WHERE schema_version = 73;
    UPDATE game.player_state_sections SET schema_version = 74 WHERE schema_version = 73;
    UPDATE platform.section_flush_queue SET schema_version = 74 WHERE schema_version = 73;
    INSERT INTO platform.schema_version(version, applied_at) VALUES (105, now());
END $$;
COMMIT;
