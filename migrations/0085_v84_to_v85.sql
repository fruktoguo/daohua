-- 0085_v84_to_v85.sql
-- v84 -> v85：
--   技艺特质与生产路线（TASK-20261205-02）：
--     - actionQueue 分段 QueuedActionState 新增可选可缺省字段 lockedTechniqueTraits（默认 null），
--       用于单轮开跑定格技艺特质与等级快照，防轮中换装套利并保证在线/离线/冷补算逐位一致；
--     - 推进三处玩家存档载荷标签 v58 -> v59（无 DDL 变更，不改写存量载荷字节与校验和）。
BEGIN;

DO $$
BEGIN
    IF (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 84
       AND (SELECT max(version) FROM platform.schema_version) IS DISTINCT FROM 85 THEN
        RAISE EXCEPTION '0085 requires database schema v84 (or v85 on retry), found %',
            (SELECT max(version) FROM platform.schema_version);
    END IF;
END $$;

UPDATE game.player_state_heads
   SET schema_version = 59
 WHERE schema_version = 58;

UPDATE game.player_state_sections
   SET schema_version = 59
 WHERE schema_version = 58;

UPDATE platform.section_flush_queue
   SET schema_version = 59
 WHERE schema_version = 58;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (85, now())
ON CONFLICT (version) DO NOTHING;

COMMIT;
