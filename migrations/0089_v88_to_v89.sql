-- v88 -> v89：战斗释放条件新增剩余读条时间（casting-remaining-seconds）与且/或逻辑连接符（logic）。
-- 仅重贴三处玩家存档载荷标签（v60 -> v61），不重写 JSON、编码或校验和；无 DDL 变更。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 88 AND actual IS DISTINCT FROM 89 THEN
        RAISE EXCEPTION '0089 需要数据库 v88（或重试时 v89），实际为 %', actual;
    END IF;
END $$;

UPDATE game.player_state_heads SET schema_version = 61 WHERE schema_version = 60;
UPDATE game.player_state_sections SET schema_version = 61 WHERE schema_version = 60;
UPDATE platform.section_flush_queue SET schema_version = 61 WHERE schema_version = 60;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (89, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
