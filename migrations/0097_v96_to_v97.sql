-- v96 -> v97：战斗冻结数据与讨伐分场配装可缺省，不重写玩家或组队载荷及校验和。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 96 AND actual IS DISTINCT FROM 97 THEN
        RAISE EXCEPTION '0097 需要数据库 v96（或重试时 v97），实际为 %', actual;
    END IF;
END $$;

UPDATE game.player_state_heads SET schema_version = 67 WHERE schema_version = 66;
UPDATE game.player_state_sections SET schema_version = 67 WHERE schema_version = 66;
UPDATE platform.section_flush_queue SET schema_version = 67 WHERE schema_version = 66;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (97, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
