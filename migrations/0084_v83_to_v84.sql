-- 0084_v83_to_v84.sql
-- v83 -> v84：
--   命石道具与多槽位兼容传送点系统（TASK-20261207-06）：
--     - world 分段 PlayerWorldStateDocument 新增可选可缺省字段 teleportAnchors（默认 null）与
--       mingshiTeleportCooldownUntilUnixSeconds（默认 0）；
--     - 推进三处玩家存档载荷标签 v57 -> v58（无 DDL 变更，不改写存量载荷字节与校验和）。
BEGIN;

DO $$
BEGIN
    IF (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 83
       AND (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 84 THEN
        RAISE EXCEPTION '0084 requires database schema v83 (or v84 on retry), found %',
            (SELECT max(version) FROM platform.schema_version);
    END IF;
END $$;

UPDATE game.player_state_heads
   SET schema_version = 58
 WHERE schema_version = 57;

UPDATE game.player_state_sections
   SET schema_version = 58
 WHERE schema_version = 57;

UPDATE platform.section_flush_queue
   SET schema_version = 58
 WHERE schema_version = 57;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (84, now())
ON CONFLICT (version) DO NOTHING;

COMMIT;
