-- v89 -> v90：突破金丹十五道途与九重天劫（TASK-20261213-03）。
-- 新增可缺省解码字段：progression.jindanActivePathId/jindanPathGrades、presets.config.jindanPathId、
-- CombatantSnapshot.phaseIndex/phaseRotationCursor/phaseActionSpeedBonusPoints、
-- CombatExpeditionState.tribulationPathId/tribulationStartWave/tribulationRealmLevel 及 BuffEffectChannel 34..40。
-- 仅重贴三处玩家存档载荷标签（v61 -> v62），不重写 JSON、编码或校验和；无 DDL 变更。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 89 AND actual IS DISTINCT FROM 90 THEN
        RAISE EXCEPTION '0090 需要数据库 v89（或重试时 v90），实际为 %', actual;
    END IF;
END $$;

UPDATE game.player_state_heads SET schema_version = 62 WHERE schema_version = 61;
UPDATE game.player_state_sections SET schema_version = 62 WHERE schema_version = 61;
UPDATE platform.section_flush_queue SET schema_version = 62 WHERE schema_version = 61;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (90, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
