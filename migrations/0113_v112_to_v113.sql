-- 命名配装可选炼化顺位覆盖；旧预设跟随当前，不改写 JSON 或校验和。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.player_state_heads, game.player_state_sections,
    platform.section_flush_queue IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual = 113 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 112 THEN RAISE EXCEPTION '0113 需要数据库 v112，实际为 %', actual; END IF;
    IF EXISTS (SELECT FROM game.player_state_heads WHERE schema_version <> 76)
       OR EXISTS (SELECT FROM game.player_state_sections WHERE schema_version <> 76)
       OR EXISTS (SELECT FROM platform.section_flush_queue WHERE schema_version <> 76) THEN
        RAISE EXCEPTION '0113 玩家载荷标签必须为 v76';
    END IF;
    UPDATE game.player_state_heads SET schema_version = 77 WHERE schema_version = 76;
    UPDATE game.player_state_sections SET schema_version = 77 WHERE schema_version = 76;
    UPDATE platform.section_flush_queue SET schema_version = 77 WHERE schema_version = 76;
    INSERT INTO platform.schema_version(version, applied_at) VALUES (113, now());
END $$;
COMMIT;
