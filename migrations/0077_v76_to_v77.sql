-- 0077_v76_to_v77.sql
-- v76 -> v77：
--   战斗统计来源细分（输出侧伤害按技能/装备/阵盘/特质/符箓/反伤/普攻来源拆分、非自动回复治疗按来源拆分）：
--     - duel 分段行动账本 CombatUnitStatDocument 新增可选可缺省字段 damageSources/healingSources（缺省 null，旧行无来源明细）；
--     - 推进三处玩家存档载荷标签 v54 -> v55（无 DDL 变更，不改写存量载荷字节与校验和）。
BEGIN;

DO $$
BEGIN
    IF (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 76
       AND (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 77 THEN
        RAISE EXCEPTION '0077 requires database schema v76 (or v77 on retry), found %',
            (SELECT max(version) FROM platform.schema_version);
    END IF;
END $$;

UPDATE game.player_state_heads
   SET schema_version = 55
 WHERE schema_version = 54;

UPDATE game.player_state_sections
   SET schema_version = 55
 WHERE schema_version = 54;

UPDATE platform.section_flush_queue
   SET schema_version = 55
 WHERE schema_version = 54;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (77, now())
ON CONFLICT (version) DO NOTHING;

COMMIT;
