-- 批量强化：未指定件数按单件处理，已完成件数缺省为零；不改写载荷和校验和。
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE platform.schema_version, game.player_state_heads, game.player_state_sections,
    platform.section_flush_queue IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual = 114 THEN RETURN; END IF;
    IF actual IS DISTINCT FROM 113 THEN RAISE EXCEPTION '0114 需要数据库 v113，实际为 %', actual; END IF;
    IF EXISTS (SELECT FROM game.player_state_heads WHERE schema_version <> 77)
       OR EXISTS (SELECT FROM game.player_state_sections WHERE schema_version <> 77)
       OR EXISTS (SELECT FROM platform.section_flush_queue WHERE schema_version <> 77) THEN
        RAISE EXCEPTION '0114 玩家载荷标签必须为 v77';
    END IF;
    UPDATE game.player_state_heads SET schema_version = 78 WHERE schema_version = 77;
    UPDATE game.player_state_sections SET schema_version = 78 WHERE schema_version = 77;
    UPDATE platform.section_flush_queue SET schema_version = 78 WHERE schema_version = 77;
    INSERT INTO platform.schema_version(version, applied_at) VALUES (114, now());
END $$;
COMMIT;
