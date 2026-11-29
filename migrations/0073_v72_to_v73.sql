-- 0073_v72_to_v73.sql
-- v72 -> v73：
--   追忆副本专属核心装备品阶调整与四大机制特效（恶雷 / 坚决·参天决意 / 星陨 / 青冥剑意）：
--     - actionQueue 战斗单位快照 CombatantSnapshot 新增 lastEleiTriggerAtSeconds / starfallTriggered（缺省 null / false）；
--     - Duel 镜像 CombatantStats 新增 equipmentPassives（缺省 0）；
--     - 推进三处玩家存档载荷标签 v51 -> v52（无 DDL 变更，不改写存量载荷字节与校验和）。
BEGIN;

DO $$
BEGIN
    IF (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 72
       AND (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 73 THEN
        RAISE EXCEPTION '0073 requires database schema v72 (or v73 on retry), found %',
            (SELECT max(version) FROM platform.schema_version);
    END IF;
END $$;

UPDATE game.player_state_heads
   SET schema_version = 52
 WHERE schema_version = 51;

UPDATE game.player_state_sections
   SET schema_version = 52
 WHERE schema_version = 51;

UPDATE platform.section_flush_queue
   SET schema_version = 52
 WHERE schema_version = 51;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (73, now())
ON CONFLICT (version) DO NOTHING;

COMMIT;
