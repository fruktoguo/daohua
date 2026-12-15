-- v91 -> v92：全通用净化/挡伤战斗符丹与金丹七道天劫磨炼重构（TASK-20261215-03）。
-- 1) 新增战斗释放条件枚举值 debuff-count / debuff-stacks，与 BuffEffectChannel 末尾追加 41..43
--    （NextHitDamageBlockRatio / NextHitDamageBlockMaxHpRatio / DelayedFlatHealOnExpire）；
-- 2) 无表结构/权限变更，既有玩家存档 JSON 字节与校验和在 v64 解码器下完全合法，
--    仅重贴三处玩家存档载荷标签（v63 -> v64）并登记库版本 92。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 91 AND actual IS DISTINCT FROM 92 THEN
        RAISE EXCEPTION '0092 需要数据库 v91（或重试时 v92），实际为 %', actual;
    END IF;
END $$;

UPDATE game.player_state_heads SET schema_version = 64 WHERE schema_version = 63;
UPDATE game.player_state_sections SET schema_version = 64 WHERE schema_version = 63;
UPDATE platform.section_flush_queue SET schema_version = 64 WHERE schema_version = 63;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (92, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
