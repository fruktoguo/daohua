-- v77 -> v78：读指定技能与停普攻条件。仅重贴玩家载荷标签，不重写 JSON、编码或校验和。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 77 AND actual IS DISTINCT FROM 78 THEN
        RAISE EXCEPTION '0078 需要数据库 v77（或重试时 v78），实际为 %', actual;
    END IF;
END $$;

UPDATE game.player_state_heads SET schema_version = 56 WHERE schema_version = 55;
UPDATE game.player_state_sections SET schema_version = 56 WHERE schema_version = 55;
UPDATE platform.section_flush_queue SET schema_version = 56 WHERE schema_version = 55;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (78, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
