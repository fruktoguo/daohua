-- v92 -> v93：金丹择道二段式凝丹与渡劫置顶插队优化（TASK-20261215-04）。
-- 1) progression 分段新增可缺省解码字段 jindanSelectedPathId（string?，缺省 null）
--    与 jindanPendingWaves（Dictionary<string, int>?，缺省 null）；
-- 2) 无表结构/权限变更，既有玩家存档 JSON 字节与校验和在 v65 解码器下完全合法，
--    仅重贴三处玩家存档载荷标签（v64 -> v65）并登记库版本 93。
BEGIN;

DO $$
DECLARE
    actual integer := (SELECT max(version) FROM platform.schema_version);
BEGIN
    IF actual IS DISTINCT FROM 92 AND actual IS DISTINCT FROM 93 THEN
        RAISE EXCEPTION '0093 需要数据库 v92（或重试时 v93），实际为 %', actual;
    END IF;
END $$;

UPDATE game.player_state_heads SET schema_version = 65 WHERE schema_version = 64;
UPDATE game.player_state_sections SET schema_version = 65 WHERE schema_version = 64;
UPDATE platform.section_flush_queue SET schema_version = 65 WHERE schema_version = 64;

INSERT INTO platform.schema_version(version, applied_at)
VALUES (93, now()) ON CONFLICT (version) DO NOTHING;

COMMIT;
