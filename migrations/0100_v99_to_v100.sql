-- 金丹开劫标记与失败层数可缺省。停写并备份后仅推进标签，不改写载荷或校验和。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.player_state_heads, game.player_state_sections,
    platform.section_flush_queue IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual = 100 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 99 THEN
        RAISE EXCEPTION '0100 需要数据库 v99，实际为 %', actual;
    END IF;
    IF EXISTS (SELECT 1 FROM game.player_state_heads WHERE schema_version <> 68)
       OR EXISTS (SELECT 1 FROM game.player_state_sections WHERE schema_version <> 68)
       OR EXISTS (SELECT 1 FROM platform.section_flush_queue WHERE schema_version <> 68) THEN
        RAISE EXCEPTION '0100 需要玩家状态头、分段与刷写队列标签均为 v68';
    END IF;

    UPDATE game.player_state_heads SET schema_version = 69 WHERE schema_version = 68;
    UPDATE game.player_state_sections SET schema_version = 69 WHERE schema_version = 68;
    UPDATE platform.section_flush_queue SET schema_version = 69 WHERE schema_version = 68;
    INSERT INTO platform.schema_version(version, applied_at) VALUES (100, now());
END $$;
COMMIT;
