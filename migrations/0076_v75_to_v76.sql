-- 0076_v75_to_v76.sql
-- v75 -> v76：
--   筑基期 30 级消耗品与符阵体系拓展（TASK-20261203-01）：
--     - actionQueue 战斗单位快照 CombatantSnapshot 新增可选可缺省字段 lastZhenyueTriggerAtSeconds（缺省 null）；
--     - 推进三处玩家存档载荷标签 v53 -> v54（无 DDL 变更，不改写存量载荷字节与校验和）。
BEGIN;

DO $$
BEGIN
    IF (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 75
       AND (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 76 THEN
        RAISE EXCEPTION '0076 requires database schema v75 (or v76 on retry), found %',
            (SELECT max(version) FROM platform.schema_version);
    END IF;
END $$;

UPDATE game.player_state_heads
   SET schema_version = 54
 WHERE schema_version = 53;

UPDATE game.player_state_sections
   SET schema_version = 54
 WHERE schema_version = 53;

UPDATE platform.section_flush_queue
   SET schema_version = 54
 WHERE schema_version = 53;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (76, now())
ON CONFLICT (version) DO NOTHING;

COMMIT;
